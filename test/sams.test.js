// Sam's Club draws: what the monitor's embed says, when each post is due and
// what it reads. The embed is the one the "Samsclub Draws" monitor posted on
// 2026-12-15 (twice, sixteen minutes apart).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import {
  parseSamsEmbed, parseSamsClose, parseSamsCommand, parseSamsLine, samsName, samsSets, samsTweets, samsDiscordPosts,
  samsRedditPost, tweetLength, closeDayWords, SAMS_LINK, TWEET_MAX,
} from '../src/sams.js';

const ET = 'America/New_York';
const at = (iso) => DateTime.fromISO(iso, { zone: ET });
const embed = (over = {}) => ({
  author: { name: 'Samsclub Draws' },
  title: '30th Celebration 4 Mini Tins + Promo Cards',
  thumbnail: { url: 'https://i5.samsclubimages.com/dfw/tins.webp' },
  fields: [
    { name: 'Price', value: '$34.98' }, { name: 'Type', value: 'New Product' }, { name: 'PID', value: '21304661703' },
    { name: 'Cart Limit', value: '2' }, { name: 'Links', value: '[Ebay](https://e) | [Ebay Sales](https://s)' },
  ],
  ...over,
});
const item = parseSamsEmbed(embed());
const now = at('2026-12-15T18:27:00');
const close = at('2026-12-15T22:00:00');

test('the monitor embed is read as one draw item', () => {
  assert.deepEqual(item, {
    pid: '21304661703', rawTitle: '30th Celebration 4 Mini Tins + Promo Cards', postName: '30th Celebration 4 Mini Tins and Promo Cards',
    set: '30th Celebration', priceDisplay: '$34.98', cartLimit: 2, image: 'https://i5.samsclubimages.com/dfw/tins.webp',
  });
  // Another monitor's embed is not ours; ours without a PID or a title is said to be unusable.
  assert.equal(parseSamsEmbed(embed({ author: { name: 'Walmart Draws' } })), null);
  assert.equal(parseSamsEmbed({ title: 'x' }), null);
  assert.match(parseSamsEmbed(embed({ fields: [] })).error, /PID/);
  assert.match(parseSamsEmbed(embed({ title: '' })).error, /title/);
  // No price or limit on the embed is not a reason to drop the item.
  const bare = parseSamsEmbed(embed({ fields: [{ name: 'PID', value: '5' }] }));
  assert.equal(bare.priceDisplay, null);
  assert.equal(bare.cartLimit, null);
});

test('names carry no dashes', () => {
  assert.equal(samsName('Pokémon TCG: Prismatic Evolutions - Super-Premium Collection'), samsName('Pokémon TCG: Prismatic Evolutions - Super-Premium Collection').replace(/[-–—]/g, ''));
  assert.doesNotMatch(samsName('30th Celebration 4 Mini Tins + Promo Cards'), /[+-]/);
});

test('a bare time is today in Eastern, or tomorrow once it has passed', () => {
  assert.equal(parseSamsClose('10pm', { now }).closesAt.toISO(), close.toISO());
  assert.equal(parseSamsClose('10:30 PM ET', { now }).closesAt.toISO(), at('2026-12-15T22:30:00').toISO());
  assert.equal(parseSamsClose('9am', { now }).closesAt.toISO(), at('2026-12-16T09:00:00').toISO());
  assert.equal(parseSamsClose('Dec 16 10pm', { now }).closesAt.toISO(), at('2026-12-16T22:00:00').toISO());
  assert.equal(parseSamsClose('whenever', { now }).ok, false);
  assert.equal(parseSamsClose('12/14 10pm 2026', { now }).ok, false);
});

test('the command takes a close time and, for a missed draw, the items', () => {
  assert.equal(parseSamsCommand('', { now }).ok, false);
  const plain = parseSamsCommand(' 10pm ', { now });
  assert.deepEqual([plain.ok, plain.items.length], [true, 0]);
  const typed = parseSamsCommand('10pm\n30th Celebration 4 Mini Tins Bundle $39.98 max 2\nAscended Heroes ETB $59.98', { now });
  assert.deepEqual(typed.items.map((i) => [i.postName, i.priceDisplay, i.cartLimit, i.set]),
    [['30th Celebration 4 Mini Tins Bundle', '$39.98', 2, '30th Celebration'], ['Ascended Heroes ETB', '$59.98', null, 'Ascended Heroes']]);
  assert.match(parseSamsCommand('10pm\nA tin with no price', { now }).errors[0], /no price/);
  assert.equal(parseSamsLine('  '), null);
});

test('the tweets: now, thirty minutes left, and over at the close', () => {
  const posts = samsTweets({ items: [item], now, closesAt: close });
  assert.deepEqual(posts.map((p) => [p.slot, p.dueAt?.toISO() ?? null]),
    [['live', null], ['thirty', at('2026-12-15T21:30:00').toISO()], ['over', close.toISO()]]);
  assert.equal(posts[0].text, [
    "💫 New Sam's Club 30th Celebration Draw Now Live! Entries Accepted Until 10PM EST / 7PM PST Tonight!",
    `Enter Draw Here: ${SAMS_LINK}`,
    '• 30th Celebration 4 Mini Tins and Promo Cards $34.98 (Max 2)',
    'Club and Plus Members Only.',
    '#Pokemon #ad',
  ].join('\n\n'));
  assert.match(posts[1].text, /^💫 30 Minutes Left to Enter Sam's Club 30th Celebration Draw! Entries Close at 10PM EST \/ 7PM PST!/);
  assert.match(posts[1].text, /Draw Page: https:\/\/mavely/);
  assert.match(posts[2].text, /^Today's Sam's Club Draw is now over!/);
  // The closing post carries no link, so it is not an ad.
  assert.ok(posts[2].text.endsWith('#Pokemon'));
  assert.doesNotMatch(posts[2].text, /http/);
  for (const p of posts) {
    assert.ok(tweetLength(p.text) <= TWEET_MAX, `${p.slot} is ${tweetLength(p.text)}`);
    assert.doesNotMatch(p.text.replace(/https?:\/\/\S+/g, ''), /[–—]| - /);
  }
});

test('a draw closing soon skips the reminder that has no room', () => {
  const slots = (minutes) => samsTweets({ items: [item], now: close.minus({ minutes }), closesAt: close }).map((p) => p.slot);
  assert.deepEqual(slots(36), ['live', 'thirty', 'over']);
  assert.deepEqual(slots(30), ['live', 'over']);
  const discord = (minutes) => samsDiscordPosts({ items: [item], now: close.minus({ minutes }), closesAt: close }).map((p) => p.slot);
  assert.deepEqual(discord(13), ['live', 'ten']);
  assert.deepEqual(discord(10), ['live']);
});

test('a long lineup still fits a tweet, and a draw on another day says the day', () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ ...item, pid: String(i), postName: `30th Celebration Premium Collection Number ${i + 1}` }));
  const posts = samsTweets({ items: many, now, closesAt: at('2026-12-16T22:00:00') });
  assert.match(posts[0].text, /Draws Now Live! Entries Accepted Until 10PM EST \/ 7PM PST on 12\/16!/);
  assert.doesNotMatch(posts[0].text, /Members Only/);
  assert.match(posts[2].text, /Draws are now over/);
  assert.equal(closeDayWords(at('2026-12-15T14:00:00'), now.set({ hour: 9 })), 'Today');
  // No set the bot knows: the headline simply names the store.
  assert.equal(samsSets([{ set: null }]), '');
  assert.match(samsTweets({ items: [{ ...item, set: null }], now, closesAt: close })[0].text, /^💫 New Sam's Club Draw Now Live!/);
});

test('the Discord posts ping the role, count down to the close and link the draw', () => {
  const posts = samsDiscordPosts({ items: [item], now, closesAt: close, role: '<@&1>' });
  assert.deepEqual(posts.map((p) => [p.slot, p.dueAt.toISO()]), [['live', now.toISO()], ['ten', at('2026-12-15T21:50:00').toISO()]]);
  const stamp = Math.floor(close.toSeconds());
  assert.equal(stamp, 1797390000);
  assert.ok(posts[0].text.startsWith("# New Sam's Club Draw Live Until 12/15 at 10PM EST / 7PM PST\n\n"));
  assert.ok(posts[0].text.includes(`**30th Celebration Draw Closes 12/15 at 10PM EST / 7PM PST: <t:${stamp}:F> (<t:${stamp}:R>)** <@&1>`));
  assert.ok(posts[0].text.includes('- 30th Celebration 4 Mini Tins and Promo Cards $34.98 (Max 2)'));
  assert.ok(posts[0].text.endsWith(`# Draw Link: [Sam's Club Draw](${SAMS_LINK})`));
  assert.ok(posts[1].text.startsWith("# 10 Minutes Left to Enter the Sam's Club 30th Celebration Draw"));
  assert.ok(posts[1].text.includes(' <@&1>'), 'a space before the mention, so it tags');
  for (const p of posts) assert.ok(p.text.length < 2000);
});

test('the Reddit post links its items', () => {
  const post = samsRedditPost({ items: [item], now, closesAt: close });
  assert.equal(post.title, "New Sam's Club 30th Celebration Draw Now Live! Entries Accepted Until 10PM EST / 7PM PST");
  assert.ok(post.body.includes(`* [30th Celebration 4 Mini Tins and Promo Cards](${SAMS_LINK}) $34.98 (Max 2)`));
  assert.ok(post.body.startsWith(`**Enter Draw Here:** [Sam's Club Draw](${SAMS_LINK})`));
  assert.match(samsRedditPost({ items: [item], now, closesAt: at('2026-12-16T22:00:00') }).title, /on 12\/16$/);
});
