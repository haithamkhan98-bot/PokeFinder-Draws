import { MessageFlags } from 'discord.js';
import { claimDueDiscordPosts, beginDiscordSend, settleDiscord, uncertainDiscordPosts, resolveDiscordPost } from './db.js';

/** The post that announces a draw. Everything after it is a reminder. */
const OPENING_SLOTS = new Set(['live', 'announcement']);

/** How many links a post's text carries. */
export function linkCount(text) {
  return (String(text ?? '').match(/https?:\/\/[^\s)>\]]+/g) ?? []).length;
}

/**
 * Whether a post goes out with Discord's link previews turned off.
 *
 * Discord draws one preview card under a message for every link in it. A
 * Target raffle reminder links each item to its own page, so seven items meant
 * seven cards under a post whose whole job is to say "an hour left", and the
 * channel scrolled away under them.
 *
 * Only reminders with more than one link. The opening post is left alone, and
 * a post with a single link (every Walmart post: one draw page) keeps its one
 * card. The links themselves still work, and an attached picture is not a
 * link preview, so it still shows.
 */
export function hidesLinkPreviews(post) {
  return !OPENING_SLOTS.has(post?.slot) && linkCount(post?.body) > 1;
}

/**
 * Fetches the draw graphic before anything is said to Discord.
 *
 * discord.js would fetch a URL attachment itself, inside the send. A picture
 * host that is down then fails the send before any request reaches Discord,
 * and from the outside that looks the same as a request that was lost on the
 * way: no status, no answer. Fetched here first, the two cannot be confused.
 * A picture that cannot be had means the post goes out as text, which is what
 * this bot has always preferred to no post at all.
 */
export async function fetchPostImage(url, { fetchImpl = fetch, timeoutMs = 8000, maxBytes = 8 * 1024 * 1024 } = {}) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
  if (!response.ok) throw new Error(`picture host answered ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > maxBytes) throw new Error('picture is empty or too large');
  const type = String(response.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[type] || 'png';
  return { attachment: bytes, name: `draw.${extension}` };
}

/** Discord's own "no", which proves no message was created. */
const REFUSED = new Set([400, 401, 403, 404, 429]);

/**
 * Sends one claimed post and records what happened.
 *
 * Returns `posted`, `stale` (the row changed or was taken by another bot
 * before the send began), `failed` (Discord refused, or nothing was sent:
 * the row is released for another try) or `unknown` (the request went out and
 * no answer came back). An unknown send is never sent again from here, even
 * if writing down a successful answer is what failed: the row stays held
 * until `reconcileDiscordPosts` has looked in the channel.
 */
export async function deliverDiscordPost(client, post, { begin = beginDiscordSend, settle = settleDiscord, loadImage = fetchPostImage, onError } = {}) {
  let attempted = false;
  let sent;
  let lostImage = null;
  try {
    const channel = await client.channels.fetch(post.channel_id);
    if (!channel?.isTextBased?.()) throw new Error('channel is not a text channel the bot can post in');
    const body = {
      content: post.body.slice(0, 1990),
      // Without this the role mention renders but does not ping.
      allowedMentions: { parse: ['roles'] },
      ...(hidesLinkPreviews(post) ? { flags: MessageFlags.SuppressEmbeds } : {}),
    };
    // The draw graphic, the same one the tweets carry, from the Railway image
    // host. Fetched before the fence: nothing below this line can fail
    // without Discord having been asked.
    let file = null;
    if (post.image_url) {
      try { file = await loadImage(post.image_url); }
      catch (err) { lostImage = err.message; }
    }
    if (!await begin(post)) return 'stale';
    attempted = true;
    try {
      sent = await channel.send(file ? { ...body, files: [file] } : body);
    } catch (err) {
      // A send with an attachment needs Attach Files on top of Send Messages,
      // and Discord reports the lack of it as the same "Missing Permissions"
      // as not being able to post at all. That answer proves no message was
      // created, so the text goes out without the picture. Any other failure
      // of a send with a picture is not proof of anything and is not retried.
      if (!file || err.status !== 403 || err.code !== 50013) throw err;
      lostImage = err.message || 'Missing Permissions';
      sent = await channel.send(body);
    }
    if (!sent?.id) throw new Error('missing message id');
  } catch (err) {
    const retry = !attempted || REFUSED.has(err.status);
    const error = retry
      ? `not sent: ${String(err.message || 'refused').slice(0, 300)}`
      : 'unknown outcome: the channel is checked before any retry';
    await settle(post, { retry, error });
    onError?.(retry
      // Five attempts, then it stops retrying and stays visible in the table.
      ? `Discord post "${post.slot}" for ${post.source} run ${post.run_id} failed (attempt ${(post.attempts || 0) + 1} of 5): ${err.message}`
      : `Discord post "${post.slot}" for ${post.source} run ${post.run_id} got no answer from Discord. `
        + 'It is held, the channel will be checked, and it is sent again only if it is not there.');
    return retry ? 'failed' : 'unknown';
  }
  // Keep settlement outside the send catch. A write failure leaves the attempt held.
  if (!await settle(post, { messageId: sent.id })) throw new Error('lost settlement ownership');
  console.log(`posted discord ${post.source} ${post.slot} for run ${post.run_id}` + (lostImage ? ' WITHOUT its image' : ''));
  if (lostImage) {
    onError?.(
      `Discord post "${post.slot}" for ${post.source} run ${post.run_id} went out `
      + `WITHOUT the grid image: ${lostImage}\n`
      + 'This is usually the Attach Files permission missing in that channel, or the picture host not answering.',
    );
  }
  return 'posted';
}

/**
 * Settles sends nobody got an answer for, by looking in the channel.
 *
 * A message this bot sent with this exact text, after the attempt began, is
 * the post: it is recorded as posted and never sent again. If the channel
 * can be read and no such message is there, the request never became a
 * message, and the row is released for the scheduler to send. If the channel
 * cannot be read, nothing is concluded and the row stays held.
 */
export async function reconcileDiscordPosts(client, { list = uncertainDiscordPosts, resolve = resolveDiscordPost, onError } = {}) {
  const out = [];
  for (const post of await list()) {
    try {
      const channel = await client.channels.fetch(post.channel_id);
      const recent = await channel.messages.fetch({ limit: 50 });
      const text = post.body.slice(0, 1990).trim();
      const since = new Date(post.attempted_at).getTime() - 5000;
      const messages = [...recent.values()];
      const found = messages.find((message) => message.author?.id === client.user?.id
        && String(message.content || '').trim() === text && message.createdTimestamp >= since);
      // Fifty messages that are all newer than the attempt: the channel has
      // moved on too far to say the post is not there.
      if (!found && messages.length >= 50 && messages.every((message) => message.createdTimestamp >= since)) {
        out.push({ id: post.id, source: post.source, outcome: 'held' });
        continue;
      }
      const resolved = found ? await resolve(post, { messageId: found.id }) : await resolve(post, { retry: true });
      out.push({ id: post.id, source: post.source, outcome: !resolved ? 'unchanged' : found ? 'posted' : 'released' });
      if (resolved) {
        onError?.(found
          ? `Discord post "${post.slot}" for ${post.source} run ${post.run_id} was found in the channel and is recorded as posted.`
          : `Discord post "${post.slot}" for ${post.source} run ${post.run_id} was not in the channel. It is being sent again.`);
      }
    } catch (err) {
      out.push({ id: post.id, source: post.source, outcome: 'held' });
      console.error(`could not check the channel for discord ${post.source} ${post.slot} run ${post.run_id}:`, err.message);
    }
  }
  return out;
}

/**
 * Sends the member facing Discord posts when they fall due.
 *
 * Serves both queues, Walmart draws and Target raffles. Each claimed row says
 * which one it came from, so one scheduler and one retry policy cover both
 * rather than a second poll loop drifting out of step with this one.
 *
 * The schedule lives in Postgres rather than in timers, so a redeploy or a
 * crash cannot lose a post. A row is claimed for 90 seconds by one bot, and
 * the send itself is fenced on that claim, so two bots running at once (a
 * rolling deploy) cannot both send it.
 *
 * The poll interval is the worst case lateness: a post due at 5:00:00 goes out
 * between 5:00:00 and 5:00:10. Ten seconds costs one indexed query every ten
 * seconds and buys a go live post that reads as on the hour.
 */
export function startDiscordScheduler(client, { intervalMs = 10_000, onError } = {}) {
  let running = false;
  const tick = async () => {
    if (running || !client.isReady()) return;
    running = true;
    try {
      // Before new claims, so a released post is picked up in this same pass.
      await reconcileDiscordPosts(client, { onError }).catch((err) => console.error('discord reconcile failed:', err.message));
      for (const post of await claimDueDiscordPosts()) {
        try {
          await deliverDiscordPost(client, post, { onError });
        } catch (err) {
          onError?.(`Discord post "${post.slot}" for ${post.source} run ${post.run_id} was sent but could not be recorded: ${err.message}. `
            + 'It is held and will be matched to the message in the channel.');
        }
      }
    } catch (err) {
      console.error('discord scheduler tick failed:', err.message);
    } finally { running = false; }
  };
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();
  tick();
  return () => clearInterval(timer);
}

// Editing a confirmed post must never trigger a replacement send.
export async function editDeliveredPost(client, row, text, record) {
  const channel = await client.channels.fetch(row.channel_id);
  const message = await channel.messages.fetch(row.message_id);
  await message.edit({ content: text.slice(0, 1990), allowedMentions: { parse: [] } });
  await record(row.id, text);
}
