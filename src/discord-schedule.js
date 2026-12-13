import { MessageFlags } from 'discord.js';
import { claimDueDiscordPosts, beginDiscordSend, settleDiscord } from './db.js';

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

// Only a structured refusal proves no message was created. Never replay an
// ambiguous send, even if recording a successful response failed.
export async function deliverDiscordPost(client, post, { begin = beginDiscordSend, settle = settleDiscord, onError } = {}) {
  let attempted = false;
  let sent;
  let fallback = false;
  try {
    const channel = await client.channels.fetch(post.channel_id);
    if (!channel?.isTextBased?.()) throw Error('not a text channel');
    const body = {
      content: post.body.slice(0, 1990),
      allowedMentions: { parse: ['roles'] },
      ...(hidesLinkPreviews(post) ? { flags: MessageFlags.SuppressEmbeds } : {}),
    };
    if (!await begin(post)) return 'stale';
    attempted = true;
    try {
      sent = await channel.send(post.image_url ? { ...body, files: [post.image_url] } : body);
    } catch (err) {
      if (!post.image_url || err.status !== 403 || err.code !== 50013) throw err;
      fallback = true;
      sent = await channel.send(body);
    }
    if (!sent?.id) throw Error('missing message id');
  } catch (err) {
    const retry = !attempted || [400,401,403,404,429].includes(err.status);
    const error = retry ? 'failed before acceptance' : 'unknown outcome: reconcile before retry';
    await settle(post, { retry, error });
    onError?.(`Discord ${post.source} ${post.run_id}/${post.slot}: ${error}`);
    return retry ? 'failed' : 'unknown';
  }
  // Keep settlement outside the send catch. A write failure leaves the attempt held.
  if (!await settle(post, { messageId: sent.id })) throw Error('lost settlement ownership');
  if (fallback) onError?.(`Discord ${post.source} ${post.run_id}/${post.slot} posted without artwork`);
  return 'posted';
}

export function startDiscordScheduler(client, { intervalMs = 10_000, onError } = {}) {
  let running = false;
  const tick = async () => {
    if (running || !client.isReady()) return;
    running = true;
    try {
      for (const post of await claimDueDiscordPosts()) {
        try {
          await deliverDiscordPost(client, post, { onError });
        } catch {
          onError?.(`Check Discord settlement for ${post.source} ${post.run_id}/${post.slot} before retrying`);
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
