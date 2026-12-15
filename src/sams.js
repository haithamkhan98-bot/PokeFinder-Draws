// Sam's Club draws.
//
// A Sam's Club draw is already open when the monitor posts it, and the embed
// carries no close time: only a title, a price, the store's product id and
// how many one member may buy. So the monitor's embeds are collected, HK is
// asked for the close time, and `!samsdraw <close>` posts the set:
//
//   X        the announcement now, "30 Minutes Left", and "draw over" at close
//   Discord  the announcement now and "10 Minutes Left"
//   Reddit   one post, formatted to paste
//
// Everything here is pure: what an embed says, when each post is due and what
// it reads. Sending is in index.js.
import { DateTime } from 'luxon';
import { cleanTitle, setFromTitle } from './naming.js';
import { timeLabel, shortDate, joinEnglish, orderedSets } from './copy.js';
import { parseDrawClose } from './target-manual.js';

export const SAMS_AUTHOR = 'Samsclub Draws';
export const SAMS_RETAILER = "Sam's Club";
// One landing page for every draw, on every channel.
export const SAMS_LINK = process.env.SAMS_DRAW_LINK || 'https://mavely.app.link/1wCbz8vgS8b';
export const ET = 'America/New_York';
export const THIRTY_LEFT_MIN = 30;
export const TEN_LEFT_MIN = 10;
export const TWEET_MAX = 280;

const field = (embed, name) => (embed?.fields ?? [])
  .find((f) => String(f?.name ?? '').trim().toLowerCase() === name)?.value?.trim() ?? null;

/** No dashes in a post name, and the monitor's "+" read as a word. */
export function samsName(raw) {
  return cleanTitle(raw).replace(/\s*\+\s*/g, ' and ').replace(/\s*[-–—]\s*/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * One "Samsclub Draws" embed as a draw item. null when the embed is some
 * other monitor's; `{ error }` when it is this monitor's and cannot be used.
 */
export function parseSamsEmbed(embed) {
  if (embed?.author?.name?.trim() !== SAMS_AUTHOR) return null;
  const rawTitle = String(embed?.title ?? '').trim();
  const pid = (field(embed, 'pid') ?? '').replace(/\D/g, '');
  if (!rawTitle || !pid) return { error: `no ${rawTitle ? 'PID' : 'title'} on the embed` };
  const price = (field(embed, 'price') ?? '').match(/\$\s?\d[\d,]*(?:\.\d{2})?/)?.[0]?.replace(/\s/g, '') ?? null;
  const limit = Number((field(embed, 'cart limit') ?? '').match(/\d+/)?.[0]) || null;
  return {
    pid, rawTitle, postName: samsName(rawTitle), set: setFromTitle(rawTitle),
    priceDisplay: price, cartLimit: limit,
    image: embed?.thumbnail?.url ?? embed?.image?.url ?? null,
  };
}

/**
 * The close time HK gives. "10pm" alone is today in Eastern, or tomorrow when
 * that has passed; anything with a date is read the way `!targetdraw` reads it.
 */
export function parseSamsClose(text, { now = DateTime.now() } = {}) {
  const raw = String(text ?? '').replace(/\s+/g, ' ').trim();
  const bare = raw.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*(?:et|est|edt))?$/i);
  if (!bare) return parseDrawClose(raw, { now });
  let hour = Number(bare[1]) % 12;
  if (bare[3].toLowerCase() === 'pm') hour += 12;
  const local = now.setZone(ET);
  let at = local.set({ hour, minute: Number(bare[2] ?? 0), second: 0, millisecond: 0 });
  if (at <= local) at = at.plus({ days: 1 });
  return { ok: true, closesAt: at };
}

/**
 * A manual item line, for a draw the monitor missed:
 * `30th Celebration 4 Mini Tins Bundle $39.98 max 2`.
 */
export function parseSamsLine(line) {
  const text = String(line ?? '').trim();
  if (!text) return null;
  const price = text.match(/\$\s?\d[\d,]*(?:\.\d{2})?/);
  if (!price) return { error: `no price on "${text}"` };
  const limit = text.slice(price.index + price[0].length).match(/(?:max|limit)\s*(\d+)/i);
  const name = samsName(text.slice(0, price.index));
  if (!name) return { error: `no name on "${text}"` };
  return {
    pid: `manual:${name.toLowerCase()}`, rawTitle: name, postName: name, set: setFromTitle(name),
    priceDisplay: price[0].replace(/\s/g, ''), cartLimit: limit ? Number(limit[1]) : null, image: null,
  };
}

/** `!samsdraw` body: the close time on the first line, manual items under it. */
export function parseSamsCommand(body, { now = DateTime.now() } = {}) {
  const lines = String(body ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { ok: false, errors: ['Give me the close time, for example `!samsdraw 10pm`.'] };
  const close = parseSamsClose(lines[0], { now });
  if (!close.ok) return { ok: false, errors: [`Close time: ${close.reason}`] };
  const parsed = lines.slice(1).map(parseSamsLine).filter(Boolean);
  const errors = parsed.filter((p) => p.error).map((p) => p.error);
  if (errors.length) return { ok: false, errors };
  return { ok: true, closesAt: close.closesAt, items: parsed };
}

// "30th Celebration and Ascended Heroes", 30th Celebration first. Empty when
// no item names a set the bot knows.
export const samsSets = (items) => joinEnglish(orderedSets([...new Set(items.map((i) => i.set).filter(Boolean))]));

const drawWord = (items) => (items.length > 1 ? 'Draws' : 'Draw');
const titled = (items) => [SAMS_RETAILER, samsSets(items), drawWord(items)].filter(Boolean).join(' ');

export function samsItemLines(items, { limits = true, bullet = '•' } = {}) {
  return items.map((i) => [bullet, i.postName, i.priceDisplay, limits && i.cartLimit ? `(Max ${i.cartLimit})` : null]
    .filter(Boolean).join(' ')).join('\n');
}

/** "Tonight", "Today" or "on 12/16", by the Eastern day the draw closes. */
export function closeDayWords(closesAt, now) {
  const close = closesAt.setZone(ET);
  if (!close.hasSame(now.setZone(ET), 'day')) return `on ${shortDate(closesAt)}`;
  return close.hour >= 17 ? 'Tonight' : 'Today';
}

// X counts every link as 23 and anything outside the basic plane as 2.
export function tweetLength(text) {
  const withoutLinks = String(text).replace(/https?:\/\/\S+/g, 'x'.repeat(23));
  return [...withoutLinks].reduce((n, ch) => n + (ch.codePointAt(0) > 0xffff ? 2 : 1), 0);
}

const MEMBERS = 'Club and Plus Members Only.';
const join = (...parts) => parts.filter((p) => p != null && p !== '').join('\n\n');

/**
 * The X posts, in the order they go out. A reminder whose moment has already
 * passed, or that would land on top of the announcement, is left out.
 */
export function samsTweets({ items, now, closesAt, link = SAMS_LINK }) {
  const time = timeLabel(closesAt);
  const minutesLeft = closesAt.diff(now, 'minutes').minutes;
  const head = `💫 New ${titled(items)} Now Live! Entries Accepted Until ${time} ${closeDayWords(closesAt, now)}!`;
  // Long lineups lose the members line first, then the limits.
  const live = [
    join(head, `Enter Draw Here: ${link}`, samsItemLines(items), MEMBERS, '#Pokemon #ad'),
    join(head, `Enter Draw Here: ${link}`, samsItemLines(items), '#Pokemon #ad'),
    join(head, `Enter Draw Here: ${link}`, samsItemLines(items, { limits: false }), '#Pokemon #ad'),
  ];
  const posts = [{ slot: 'live', dueAt: null, text: live.find((t) => tweetLength(t) <= TWEET_MAX) ?? live[2] }];
  if (minutesLeft > THIRTY_LEFT_MIN + 5) {
    posts.push({
      slot: 'thirty', dueAt: closesAt.minus({ minutes: THIRTY_LEFT_MIN }),
      text: join(`💫 30 Minutes Left to Enter ${titled(items)}! Entries Close at ${time}!`,
        `Draw Page: ${link}`, samsItemLines(items), '#Pokemon #ad'),
    });
  }
  posts.push({
    slot: 'over', dueAt: closesAt,
    text: join(`Today's ${SAMS_RETAILER} ${drawWord(items)} ${items.length > 1 ? 'are' : 'is'} now over! We will post as soon as wins start going out!`,
      "Follow & Turn Notifications On! We'll post the next draws as soon as they're announced!", '#Pokemon'),
  });
  return posts;
}

const stamp = (at) => { const s = Math.floor(at.toSeconds()); return `<t:${s}:F> (<t:${s}:R>)`; };
const NOTES = [
  '**Who Can Enter:** Club and Plus members who held their membership as of the Membership Cutoff shown on the draw page.',
  "**Before You Enter:** Set a default address and payment on your account. You can't change them after you enter.",
  '**If Selected:** Your order is placed automatically and you have 6 hours to cancel.',
];

/** The member Discord posts: the announcement now and ten minutes before the close. */
export function samsDiscordPosts({ items, now, closesAt, role = '@PokeFinder+', link = SAMS_LINK }) {
  const time = timeLabel(closesAt);
  const when = `${shortDate(closesAt)} at ${time}`;
  const list = samsItemLines(items, { bullet: '-' });
  const linkLine = `# Draw Link: [${SAMS_RETAILER} Draw](${link})`;
  const posts = [{
    slot: 'live', dueAt: now,
    text: join(`# New ${SAMS_RETAILER} ${drawWord(items)} Live Until ${when}`,
      `**${[samsSets(items), drawWord(items)].filter(Boolean).join(' ')} ${items.length > 1 ? 'Close' : 'Closes'} ${when}: ${stamp(closesAt)}** ${role}`,
      `**${items.length > 1 ? 'Items in These Draws' : 'Item in This Draw'}:**\n${list}`, ...NOTES, linkLine),
  }];
  if (closesAt.diff(now, 'minutes').minutes > TEN_LEFT_MIN + 2) {
    posts.push({
      slot: 'ten', dueAt: closesAt.minus({ minutes: TEN_LEFT_MIN }),
      text: join(`# 10 Minutes Left to Enter the ${titled(items)}`,
        `**Entries Close at ${time}: ${stamp(closesAt)}** ${role}`, list, linkLine),
    });
  }
  return posts;
}

/** One Reddit post, its items as links, for both subreddits. */
export function samsRedditPost({ items, now, closesAt, link = SAMS_LINK }) {
  const day = closesAt.setZone(ET).hasSame(now.setZone(ET), 'day') ? '' : ` on ${shortDate(closesAt)}`;
  return {
    title: `New ${titled(items)} Now Live! Entries Accepted Until ${timeLabel(closesAt)}${day}`.slice(0, 300),
    body: join(`**Enter Draw Here:** [${SAMS_RETAILER} Draw](${link})`,
      `**${items.length > 1 ? 'Items in These Draws' : 'Item in This Draw'}:**`,
      items.map((i) => `* [${i.postName}](${link})${i.priceDisplay ? ` ${i.priceDisplay}` : ''}${i.cartLimit ? ` (Max ${i.cartLimit})` : ''}`).join('\n'),
      ...NOTES),
  };
}

export const altText = (items) => `${SAMS_RETAILER} draw: ${items.map((i) => i.postName).join(', ')}`.slice(0, 900);

export const SAMS_USAGE = [
  'Usage, the close time (Eastern unless you name a zone):',
  '```',
  '!samsdraw 10pm',
  '!samsdraw Dec 16 10pm',
  '```',
  'The items come from the "Samsclub Draws" monitor. For a draw it missed, put one item per line under the time:',
  '```',
  '!samsdraw 10pm',
  '30th Celebration 4 Mini Tins Bundle $39.98 max 2',
  '```',
  '`!samsdrawpreview` takes the same text and sends nothing.',
].join('\n');
