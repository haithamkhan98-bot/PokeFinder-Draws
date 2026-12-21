import { DateTime } from 'luxon';
import { nameItems } from './naming.js';
import { orderedItems } from './copy.js';
import { buildRafflePosts, raffleHeadline, raffleItemLines, targetDiscordPosts, shortName } from './target-copy.js';
import { targetRedditPosts } from './reddit-copy.js';
import { queueRedditSet } from './reddit-run.js';
import { createPost, editPost, DRAW_CHANNELS } from './buffer.js';
import {
  recordTargetPost, markTargetRunAnnounced, targetRunItems, storeImage,
  scheduleTargetDiscordPost, targetRunPosts, updatePendingTargetDiscordPost, setTargetRunImage,
} from './db.js';
import { buildGrid } from './grid.js';
import { buildShowcase, fitBytes } from './showcase.js';
import { buildPremiumShowcase } from './showcase-premium.js';
import { fetchAndTrim } from './image.js';
import { imageUrl as storedImageUrl } from './server.js';
import { recordRunGraphics, templateName, categoryOf, detailsOf } from './graphics.js';
import { targetUrl } from './target.js';

/**
 * The product grid for a Target raffle post.
 *
 * Composited locally through the same path the queue uses rather than through
 * Canva: the picture is product photos on a background with no text, so a
 * template adds nothing and the canvas has to scale with the item count.
 *
 * Rebuilt rather than reused whenever membership changes. A grid still showing
 * a product Target has pulled is worse than no grid, because the picture is
 * what most people read before the text.
 */
/**
 * Which picture a draw gets. `grid` is the cream contact sheet the bot has
 * always made. `showcase` is the dark 16:9 graphic with the store, the day
 * and a headline (src/showcase.js). The grid stays the default until HK has
 * seen the showcase on a real draw and switches DRAW_GRAPHIC_STYLE; unsetting
 * it goes back.
 */
export const graphicStyle = (env = process.env) => {
  const style = String(env.DRAW_GRAPHIC_STYLE ?? '').trim().toLowerCase();
  // `premium` is the second showcase design (src/showcase-premium.js): the
  // store's logo, products cut out of their backgrounds. Like `showcase` it
  // is only ever on because this variable says so.
  return style === 'showcase' || style === 'premium' ? style : 'grid';
};

export async function buildTargetGrid(items, { openedAt = null, style = graphicStyle(), retailer = 'Target', store = storeImage, allFrames = false } = {}) {
  // An item with no photo, or one whose photo will not load, is left out of
  // the picture rather than costing the whole picture. The text still lists
  // it, and a grid of two out of three beats no grid at all.
  const withPhotos = [];
  const omitted = [];
  for (const it of items) {
    const src = it.image ?? it.imageUrl ?? null;
    const name = it.postName ?? it.productName ?? it.tcin ?? it.pid;
    if (!src) { omitted.push(`${name}: no photo`); continue; }
    try {
      const { buffer } = await fetchAndTrim(src);
      withPhotos.push({ ...it, buffer, source: it });
    } catch (err) {
      omitted.push(`${name}: ${err.message}`);
    }
  }
  if (!withPhotos.length) throw new Error(`no item has a usable photo (${omitted.join('; ')})`);
  // The day the draw opened, in the store's zone: what tells this round from
  // yesterday's. Never a countdown or a status.
  const dayLabel = openedAt?.isValid ? openedAt.setZone('America/New_York').toFormat('LLL d') : '';
  const drawn = style === 'premium'
    ? await buildPremiumShowcase(withPhotos, { retailer, dayLabel })
    : style === 'showcase'
      ? await buildShowcase(withPhotos, { retailer, dayLabel })
      : await buildGrid(withPhotos);
  const layout = style === 'grid' ? drawn.counts.join('+') : drawn.layout;
  if (drawn.more) omitted.push(`${drawn.more} more than the picture shows; every one is in the post`);
  const pictured = new Set(withPhotos.slice(0, withPhotos.length - (Number(drawn.more) || 0)).map((it) => it.source));
  // Kept under the size the app's news mirror accepts. A nine product grid at
  // full size was over it, so Target draws had no picture in the app.
  const sized = await fitBytes(drawn.buffer);
  // Stored under a hash of its own bytes: the same products, store and day
  // draw the same picture and land on the same address.
  const id = await store(sized.buffer, {
    kind: 'target', mime: 'image/png', width: sized.width, height: sized.height,
  });
  // Every frame drawn, for the record of the run (src/graphics.js). The
  // premium design is one design in three frames, so the other two are drawn
  // from the same photos; a frame that will not draw is left out and costs
  // nothing else. The older styles have the one picture.
  const frames = [{ format: 'wide', imageId: id, width: sized.width, height: sized.height }];
  if (style === 'premium' && allFrames) {
    for (const format of ['square', 'portrait']) {
      try {
        const frame = await fitBytes((await buildPremiumShowcase(withPhotos, { retailer, dayLabel, format })).buffer);
        frames.push({
          format, width: frame.width, height: frame.height,
          imageId: await store(frame.buffer, { kind: 'target', mime: 'image/png', width: frame.width, height: frame.height }),
        });
      } catch (err) {
        omitted.push(`${format} frame: ${err.message}`);
      }
    }
  }
  return {
    url: storedImageUrl(id), width: sized.width, height: sized.height,
    bytes: sized.buffer.length, layout, omitted, style, scaled: sized.scaled,
    frames, template: templateName(style, drawn.template),
    lineup: withPhotos.map((it) => String(it.postName ?? it.productName ?? it.tcin ?? it.pid)),
    lineupCount: items.length,
    // Every item of the run, with the store's own id for it and whether the
    // picture shows it. An item with no usable photo, or past what the design
    // holds, is in the run and not in the picture.
    items: items.map((it) => {
      const name = String(it.postName ?? it.productName ?? it.tcin ?? it.pid);
      // As the posts word it and as Target titled it (see draw-image.js).
      const aliases = [...new Set([safeShort(it), it.productName, it.rawTitle].filter(Boolean).map(String))].filter((alias) => alias !== name);
      return {
        id: it.tcin ?? it.pid ?? null, name, shown: pictured.has(it), ...(aliases.length ? { aliases } : {}),
        // Target's own page and picture for the item, and what kind of thing
        // it is (see graphics.js). The page is Target's plain address for the
        // TCIN, never the affiliate link the posts carry.
        ...detailsOf({
          url: /^\d{6,12}$/.test(String(it.tcin ?? '')) ? targetUrl(it.tcin) : null, image: it.image ?? null,
          price: it.priceDisplay ?? null, category: categoryOf(it.classification),
        }),
      };
    }),
  };
}

function safeShort(it) {
  try { return shortName(it); } catch { return null; }
}

/** Records what `buildTargetGrid` drew against its run. Never throws. */
export async function recordTargetGraphics(runId, image, { record = recordRunGraphics } = {}) {
  if (!runId || !image?.frames?.length) return 0;
  return record({
    source: 'target', runId, template: image.template, lineup: image.lineup, lineupCount: image.lineupCount, items: image.items, frames: image.frames,
  });
}

/**
 * The showcase graphic for a run, built and hosted, and nothing else: no post
 * is written, edited or sent, and the run keeps the picture it has. For
 * looking at the new style on a real draw before switching to it.
 */
export async function previewShowcase({ runId, openedAt, style = 'showcase', listItems = targetRunItems, build = buildTargetGrid }) {
  const items = itemsOfRun(await listItems(runId), openedAt);
  if (!items.length) throw new Error('the run has no live items');
  return build(items, { openedAt, style: style === 'premium' ? 'premium' : 'showcase' });
}

/**
 * Turn an open Target run into posts.
 *
 * Reads the run's current membership from the database rather than taking the
 * items that triggered it. That is the whole point of the Target shape: by the
 * time a reminder fires, Target may have added or pulled listings, and the post
 * has to say what is enterable now rather than what was enterable on Monday.
 */
/**
 * Released within a week before the draw opened, or later (Target lists a
 * draw's newest product with that day's date, sometimes the day after the
 * draw opens). Older products and ones with no date are restocks.
 */
export const NEW_RELEASE_DAYS = 7;
export function isNewRelease(streetDate, openedAt) {
  if (!streetDate || !openedAt) return false;
  const from = openedAt.setZone('America/New_York').minus({ days: NEW_RELEASE_DAYS }).toISODate();
  return String(streetDate).slice(0, 10) >= from;
}

/** The run's stored rows as the items the copy works from. */
const itemsOfRun = (rows, openedAt) => rows.map((r) => ({
  pid: r.tcin, tcin: r.tcin, rawTitle: r.raw_title,
  productName: r.product_name ?? r.raw_title, postName: r.product_name ?? r.raw_title,
  set: r.set_name ?? null, link: r.link, affiliate: r.affiliate,
  image: r.image_url, classification: r.classification, priceDisplay: null,
  releaseDate: r.street_date ?? null,
  newRelease: isNewRelease(r.street_date, openedAt),
}));

export async function runTargetRaffle({
  runId, now = DateTime.now(), closesAt = null,
  // When the draw was announced. The reminders are timed from it, and the
  // ticker builds them long after, so `now` is the wrong clock for them.
  openedAt = now,
  imageUrl = null, asDraft = true, publishLive = false,
  slots = null, prenamed = null,
  // A draw HK started by hand keeps the names he gave or the sheet gave. The
  // naming step works from Target's raw titles and would overwrite them.
  keepNames = false,
  // The member Discord channel and role ping. Left unset the Discord posts
  // are skipped rather than queued to nowhere, which is what happens on a
  // deploy with no DISCORD_MEMBER_CHANNEL_ID.
  discordChannelId = null, discordRole = '@PokeFinder+',
  // Off unless the caller says otherwise, matching every other posting path
  // here: a run should not start producing Reddit posts because the code
  // shipped, only because the flag is on.
  reddit = false,
}) {
  const items = itemsOfRun(await targetRunItems(runId), openedAt);

  const report = {
    runId, items: items.length, headline: null, posts: [], discord: [], reddit: [], errors: [],
    affiliate: { total: items.length, covered: items.filter((i) => i.affiliate).length },
  };
  if (!items.length) {
    report.errors.push('the run has no live items');
    return report;
  }

  const naming = prenamed ?? (keepNames ? { items: items.map((i) => ({ ...i })) } : await nameItems(items));
  const named = orderedItems(
    naming.items.map((i, idx) => ({ ...items[idx], ...i, link: items[idx].link })),
  );
  report.headline = raffleHeadline(named);
  report.list = raffleItemLines(named);

  // A missing grid is not a reason to skip the post. The text carries every
  // link and the close time, so a picture that failed costs reach, not the
  // announcement itself.
  let picture = imageUrl;
  if (!picture) {
    try {
      report.image = await buildTargetGrid(named, { openedAt, allFrames: true });
      picture = report.image.url;
      await recordTargetGraphics(runId, report.image);
    } catch (err) {
      report.imageError = err.message;
    }
  }

  const wanted = buildRafflePosts({ items: named, now, closesAt, openedAt })
    .filter((p) => !slots || slots.has(p.slot));

  // Slot by slot rather than channel by channel, so the announcement lands on
  // both accounts before any reminder is created on either.
  for (const post of wanted) {
    for (const channelId of DRAW_CHANNELS) {
      try {
        // The live announcement publishes; the reminders are scheduled. Both
        // stay drafts until TARGET_LIVE, so the first real draw can be read
        // in Buffer before anything reaches an audience.
        const created = await createPost({
          channelId,
          text: post.text,
          imageUrl: picture ?? undefined,
          altText: picture ? `${report.headline} Target draws` : undefined,
          dueAt: post.dueAt ? post.dueAt.toISO() : undefined,
          publishNow: publishLive && post.slot === 'live',
          saveToDraft: asDraft,
        });
        await recordTargetPost({ runId, slot: post.slot, channelId, bufferPostId: created.id });
        report.posts.push({
          slot: post.slot, channelId, id: created.id,
          when: post.dueAt ? post.dueAt.setZone('America/New_York').toFormat('ccc LLL d, h:mma') : 'immediately',
          discord: post.discord,
        });
      } catch (err) {
        report.errors.push(`${post.slot} on ${channelId}: ${err.message}`);
      }
    }
  }

  // The member Discord posts go through the durable queue in Postgres rather
  // than a timer, so a redeploy cannot lose one. Queued only for the slots
  // this call is building, so a reminder pass does not re-queue the
  // announcement.
  if (discordChannelId) {
    const wantedSlots = new Set(wanted.map((p) => p.slot));
    for (const dp of targetDiscordPosts({ items: named, now, closesAt, role: discordRole })) {
      if (!wantedSlots.has(dp.slot)) continue;
      try {
        await scheduleTargetDiscordPost({
          runId, slot: dp.slot, channelId: discordChannelId,
          dueAt: dp.dueAt.toJSDate(), body: dp.text, imageUrl: picture,
        });
        report.discord.push({ slot: dp.slot, when: dp.dueAt.setZone('America/New_York').toFormat('ccc LLL d, h:mma') });
      } catch (err) {
        report.errors.push(`discord ${dp.slot}: ${err.message}`);
      }
    }
  }

  // Reddit, queued for the same slots this call is building so a reminder
  // pass does not re-queue the announcement. Last, and caught, so a Reddit
  // problem can never cost the tweets or the Discord posts.
  if (reddit) {
    try {
      const wantedSlots = new Set(wanted.map((p) => p.slot));
      report.reddit = await queueRedditSet({
        source: 'target',
        runId,
        posts: targetRedditPosts({ items: named, now, closesAt, imageUrl: picture })
          .filter((p) => wantedSlots.has(p.slot)),
      });
    } catch (err) {
      report.errors.push(`reddit: ${err.message}`);
    }
  }

  if (wanted.some((p) => p.slot === 'live')) {
    await markTargetRunAnnounced(runId, { headline: report.headline, imageUrl: picture });
  }
  return report;
}

/**
 * Rewrite a run's posts that have not gone out yet, from the run as it is now.
 *
 * Target adds listings to a draw after it opens. When the embeds carry the
 * close time, all three tweets and the closing member post are written the
 * moment the draw is announced, so a listing that arrives ten minutes later
 * was in none of them. This puts it in: every reminder still to come is
 * rewritten in place, on Buffer and in the member Discord queue, with a grid
 * rebuilt for the draw's current products.
 *
 * In place, so nothing is posted twice and nothing changes time: a Buffer
 * post keeps its id, its schedule and whether it is a draft, and a member
 * post keeps its due time. A post that has already gone out is left alone.
 * The announcement is rewritten only while it is still a draft
 * (`includeLive`), since a sent tweet cannot be changed.
 *
 * A reminder that does not exist yet needs nothing: the ticker builds it
 * from the run when it is due, new listings included.
 */
export async function refreshTargetPosts({
  runId, now = DateTime.now(), closesAt = null, openedAt = now,
  includeLive = false, discordRole = '@PokeFinder+', reddit = false, keepNames = false,
  // The run's picture so far, for a post that has to restate its picture
  // when the grid will not rebuild.
  imageUrl = null,
  // Injected so this can be tested without a database, Buffer or Target.
  deps = {},
}) {
  const {
    listItems = targetRunItems, listPosts = targetRunPosts, edit = editPost,
    updateDiscord = updatePendingTargetDiscordPost, grid = buildTargetGrid,
    name = nameItems, saveImage = setTargetRunImage, queueReddit = queueRedditSet,
    recordGraphics = recordTargetGraphics,
  } = deps;
  const report = {
    runId, items: 0, edited: [], discord: [], reddit: [], errors: [], image: null, imageError: null,
  };

  const items = itemsOfRun(await listItems(runId), openedAt);
  report.items = items.length;
  if (!items.length) {
    report.errors.push('the run has no live items');
    return report;
  }
  const naming = keepNames ? { items: items.map((i) => ({ ...i })) } : await name(items);
  const named = orderedItems(
    naming.items.map((i, idx) => ({ ...items[idx], ...i, link: items[idx].link })),
  );
  const headline = raffleHeadline(named);

  // A grid that will not build keeps the old picture on every post rather
  // than costing the rewrite: the text is what carries the new listing.
  let picture = null;
  try {
    report.image = await grid(named, { openedAt, allFrames: true });
    picture = report.image.url;
    await saveImage(runId, picture);
    // The lineup changed, so the record of what was drawn is replaced with it.
    await recordGraphics(runId, report.image);
  } catch (err) {
    report.imageError = err.message;
  }

  const built = new Map(buildRafflePosts({ items: named, now, closesAt, openedAt }).map((p) => [p.slot, p]));
  for (const row of await listPosts(runId)) {
    const post = built.get(row.slot);
    if (!post) continue;
    if (row.slot === 'live' && !includeLive) continue;
    if (post.dueAt && post.dueAt <= now) continue;     // already went out
    try {
      await edit({
        postId: row.buffer_post_id, text: post.text,
        imageUrl: picture ?? undefined,
        altText: picture ? `${headline} Target draws` : undefined,
      });
      report.edited.push({ slot: row.slot, channelId: row.channel_id });
    } catch (err) {
      report.errors.push(`${row.slot} on ${row.channel_id}: ${err.message}`);
    }
  }

  // Only rows not yet sent are touched, so the announcement members already
  // have is left as it was.
  for (const dp of targetDiscordPosts({ items: named, now, closesAt, role: discordRole })) {
    try {
      const row = await updateDiscord({ runId, slot: dp.slot, body: dp.text, imageUrl: picture });
      if (row) report.discord.push({ slot: row.slot });
    } catch (err) {
      report.errors.push(`discord ${dp.slot}: ${err.message}`);
    }
  }

  if (reddit) {
    try {
      report.reddit = await queueReddit({
        source: 'target',
        runId,
        posts: targetRedditPosts({ items: named, now, closesAt, imageUrl: picture ?? imageUrl })
          .filter((p) => p.dueAt && p.dueAt > now),
      });
    } catch (err) {
      report.errors.push(`reddit: ${err.message}`);
    }
  }
  return report;
}

/** What a refresh changed, as lines for the alert channel. */
export function summariseRefresh(report) {
  const lines = [];
  const bySlot = new Map();
  for (const e of report.edited) bySlot.set(e.slot, (bySlot.get(e.slot) ?? 0) + 1);
  const label = { live: 'announcement', night: 'night reminder', closing: '1 hour left' };
  for (const [slot, n] of bySlot) lines.push(`  tweet      ${(label[slot] ?? slot).padEnd(16)} ${n} channel(s)`);
  for (const d of report.discord) lines.push(`  discord    ${label[d.slot] ?? d.slot}`);
  for (const r of report.reddit ?? []) lines.push(`  reddit     ${(label[r.slot] ?? r.slot).padEnd(16)} r/${r.sub}`);
  if (!lines.length) lines.push('  no post was waiting to go out, so there was nothing to rewrite');
  if (report.image) lines.push(`  grid       rebuilt, ${report.image.layout}, ${report.items} product(s)`);
  if (report.image?.omitted?.length) lines.push(`  grid       left out: ${report.image.omitted.join('; ')}`);
  if (report.imageError) lines.push(`  grid       not rebuilt, the posts keep the old picture. ${report.imageError}`);
  if (report.errors.length) lines.push(`  errors: ${report.errors.join('; ')}`);
  return lines.join('\n');
}

/** The run report as a block for the alert channel. */
export function summariseTarget(report) {
  if (!report.posts.length) return `no posts created. ${report.errors.join('; ') || 'unknown reason'}`;
  const bySlot = new Map();
  for (const p of report.posts) {
    if (!bySlot.has(p.slot)) bySlot.set(p.slot, { when: p.when, n: 0, discord: p.discord });
    bySlot.get(p.slot).n += 1;
  }
  const lines = [...bySlot.entries()].map(
    ([slot, v]) => `  ${slot.padEnd(10)} ${v.when.padEnd(22)} ${v.n} channel(s)${v.discord ? ' + Discord' : ''}`,
  );
  for (const d of report.discord) lines.push(`  discord    ${d.slot.padEnd(10)} ${d.when}`);
  for (const r of report.reddit ?? []) {
    lines.push(`  reddit     ${r.slot.padEnd(10)} r/${r.sub}`);
  }
  if (report.image) lines.push(`  grid       ${report.image.layout}, ${report.image.width}x${report.image.height}`);
  if (report.image?.omitted?.length) lines.push(`  grid       left out: ${report.image.omitted.join('; ')}`);
  if (report.imageError) lines.push(`  grid       not built. ${report.imageError}`);
  if (report.errors.length) lines.push(`  errors: ${report.errors.join('; ')}`);
  return lines.join('\n');
}
