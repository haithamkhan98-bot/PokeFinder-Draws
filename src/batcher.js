/**
 * Collects draw items into one run per draw date.
 *
 * One embed is one item, but one draw is one post set, so detections have to be
 * grouped before anything fires. The first item opens a run and starts a quiet
 * timer; each further item for the same draw date joins the run and restarts
 * that timer. The run fires once nothing new has arrived for QUIET_PERIOD, or
 * when CEILING has elapsed since the first item, whichever comes first.
 *
 * The ceiling exists so a slow trickle cannot hold a run open indefinitely.
 */
export class Batcher {
  constructor({
    quietMs = 300_000,
    ceilingMs = 1_200_000,
    lateWindowMs = 21_600_000, // 6h: how long after firing a repost is still recognised
    onFire,
    onLate,
    clock = Date.now,
    // Draw items are grouped by their draw date; queue items by the drop they
    // are queueing for. Everything else about the batching is identical.
    keyOf = (item) => item.drawDate,
    // When true, an item arriving for a key that already fired starts a fresh
    // run for that key instead of going to onLate. The Target path wants this:
    // a draw stays open for a day, so listings that trail the announcement are
    // gathered the same way (quiet period, ceiling) and added to the draw in
    // one go rather than one alert per listing.
    rebatchLate = false,
  } = {}) {
    // Guarded because a batcher with no callback is silent, not broken: the
    // quiet timer elapses, the run is marked fired, and nothing happens. The
    // Target batcher shipped with `onFlush` instead of `onFire` and collected
    // three live raffle listings into a run that produced no posts and no log
    // line. A typo in an option name should not cost a draw.
    if (typeof onFire !== 'function') {
      throw new Error('Batcher needs an onFire callback; without one every run fires into nothing');
    }
    this.quietMs = quietMs;
    this.ceilingMs = ceilingMs;
    this.lateWindowMs = lateWindowMs;
    this.onFire = onFire;
    this.onLate = onLate;
    this.clock = clock;
    this.keyOf = keyOf;
    this.rebatchLate = rebatchLate;
    this.runs = new Map();   // drawDate -> { items: Map<pid,item>, firstSeen, quietTimer, ceilingTimer }
    this.fired = new Map();  // drawDate -> { firedAt, pids: Set }
  }

  add(item) {
    const key = this.keyOf(item);
    this.#prune();

    // A draw date that has already fired must never silently open a second run.
    // A repost of an item that run already held is noise and is dropped. A
    // genuinely new item is late, which is the amend case: the image and the
    // scheduled posts are now wrong and a human has to be told.
    const done = this.rebatchLate ? null : this.fired.get(key);
    if (done) {
      if (done.pids.has(item.pid)) return { joined: false, repeatAfterFire: true, size: done.pids.size };
      done.pids.add(item.pid);
      this.onLate?.({ drawDate: key, item });
      return { joined: false, late: true, size: done.pids.size };
    }

    let run = this.runs.get(key);

    if (!run) {
      run = { drawDate: key, items: new Map(), firstSeen: this.clock(), quietTimer: null, ceilingTimer: null };
      this.runs.set(key, run);
      run.ceilingTimer = setTimeout(() => this.#fire(key, 'ceiling'), this.ceilingMs);
      run.ceilingTimer.unref?.();
    }

    const known = run.items.get(item.pid);
    // The arrival time is kept because the real drop arrives as one burst and
    // the clear-out pings follow a minute or two later. The quiet period
    // swallows both into one run, so without this the only signal separating
    // them is thrown away. A repeat keeps its FIRST seen time: the monitor
    // reposting an item does not make it newer.
    run.items.set(item.pid, { ...item, seenAt: known?.seenAt ?? this.clock() });

    // A repeat of an item we already hold is the monitor reposting or the bot
    // restarting. It joins the run but must not extend the quiet period,
    // otherwise a chatty monitor could defer the run past its own draw.
    if (!known) this.#resetQuiet(key);
    return { joined: !known, size: run.items.size };
  }

  #resetQuiet(key) {
    const run = this.runs.get(key);
    if (!run) return;
    if (run.quietTimer) clearTimeout(run.quietTimer);
    run.quietTimer = setTimeout(() => this.#fire(key, 'quiet'), this.quietMs);
    run.quietTimer.unref?.();
  }

  #fire(key, reason) {
    const run = this.runs.get(key);
    if (!run) return;
    this.runs.delete(key);
    if (run.quietTimer) clearTimeout(run.quietTimer);
    if (run.ceilingTimer) clearTimeout(run.ceilingTimer);
    const items = [...run.items.values()];
    this.fired.set(key, { firedAt: this.clock(), pids: new Set(items.map((i) => i.pid)) });
    this.onFire?.({ drawDate: run.drawDate, items, reason, firstSeen: run.firstSeen });
  }

  #prune() {
    const cutoff = this.clock() - this.lateWindowMs;
    for (const [key, rec] of this.fired) if (rec.firedAt < cutoff) this.fired.delete(key);
  }

  /** Fire everything now. Used on shutdown so nothing in flight is lost. */
  flush() {
    for (const key of [...this.runs.keys()]) this.#fire(key, 'flush');
  }

  pending() {
    return [...this.runs.values()].map((r) => ({ drawDate: r.drawDate, size: r.items.size }));
  }
}
