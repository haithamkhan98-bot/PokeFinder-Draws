import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { linkCount, hidesLinkPreviews } from '../src/discord-schedule.js';
import { targetDiscordPosts } from '../src/target-copy.js';

const items = [
  { name: 'Pokemon TCG: 30th Celebration Greninja ex Box', link: 'https://www.target.com/p/-/A-1' },
  { name: 'Pokemon TCG: 30th Celebration Knock Out Collection', link: 'https://www.target.com/p/-/A-2' },
  { name: 'Pokemon TCG: Charizard ex Special Collection', link: 'https://www.target.com/p/-/A-3' },
];

test('links are counted wherever they sit in a post', () => {
  assert.equal(linkCount(''), 0);
  assert.equal(linkCount(null), 0);
  assert.equal(linkCount('Closes <t:1797000000:R> for <@&123>'), 0);
  assert.equal(linkCount('# Draw Link: [Walmart Collectibles Draw](https://www.walmart.com/draw)'), 1);
  assert.equal(linkCount('- [A](https://a.example/1)\n- [B](https://b.example/2)\nhttps://c.example/3'), 3);
});

test('a Target reminder goes out without a preview card per item, and the opening post is left alone', () => {
  const now = DateTime.fromISO('2026-12-10T16:30:00Z');
  const posts = targetDiscordPosts({ items, now, closesAt: now.plus({ days: 1 }), role: '<@&1>' });
  const bySlot = Object.fromEntries(posts.map((p) => [p.slot, { slot: p.slot, body: p.text }]));
  assert.equal(linkCount(bySlot.closing.body), 3, 'every item still carries its link');
  assert.equal(hidesLinkPreviews(bySlot.closing), true);
  assert.equal(hidesLinkPreviews(bySlot.live), false);
});

test('a post with one link keeps its one card, and one with none is untouched', () => {
  const walmart = '# 10 Minutes Left to Enter the Walmart Draws\n# Draw Link: [Walmart Collectibles Draw](https://www.walmart.com/draw)';
  assert.equal(hidesLinkPreviews({ slot: 'ten_left', body: walmart }), false);
  assert.equal(hidesLinkPreviews({ slot: 'one_hour', body: 'Opens <t:1797000000:R>' }), false);
  assert.equal(hidesLinkPreviews({ slot: 'announcement', body: 'https://a.example https://b.example' }), false);
  // A single item Target raffle: one link, one card, as before.
  assert.equal(hidesLinkPreviews({ slot: 'closing', body: '- [A](https://www.target.com/p/-/A-1)' }), false);
  assert.equal(hidesLinkPreviews(null), false);
});
