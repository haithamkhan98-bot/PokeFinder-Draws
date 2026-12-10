import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { refreshTargetPosts, summariseRefresh } from '../src/target-run.js';

// The draw of December 10. It was announced with seven listings; Target added
// the Feraligatr box a minute later and the Ditto collection ten minutes after
// that, and the reminders written at the announcement carried neither.
const row = (tcin, raw_title, classification = 'pokemon', set_name = null) => ({
  tcin, raw_title, product_name: raw_title, set_name, classification,
  link: `https://l/${tcin}`, affiliate: true, image_url: `https://img/${tcin}`, street_date: null,
});
const ROWS = [
  row('1', '30th Celebration Greninja ex Box', 'pokemon', '30th Celebration'),
  row('2', 'Charizard X ex Ultra-Premium Collection'),
  row('3', 'One Piece Card Game: Vinsmoke Sanji/Charlotte Pudding - Illustration Box IB-09', 'onepiece'),
  row('4', 'Ascended Heroes Mega Feraligatr ex Box', 'pokemon', 'Ascended Heroes'),
  row('5', '30th Celebration Ditto Premium Collection', 'pokemon', '30th Celebration'),
];
const opened = DateTime.fromISO('2026-12-10T11:55', { zone: 'America/New_York' });
const closesAt = DateTime.fromISO('2026-12-11T11:00', { zone: 'America/New_York' });
const POSTS = ['live', 'night', 'closing'].flatMap((slot) => ['pf', 'cf'].map(
  (channel_id) => ({ slot, channel_id, buffer_post_id: `${slot}-${channel_id}` }),
));

function harness({ gridFails = false, pending = ['closing'] } = {}) {
  const calls = { edits: [], discord: [], reddit: [], images: [] };
  const deps = {
    listItems: async () => ROWS,
    listPosts: async () => POSTS,
    // Names as the run already stores them, so the test does not reach the model.
    name: async (items) => ({ items: items.map((i) => ({ pid: i.pid, set: i.set, postName: i.postName })), source: 'test' }),
    grid: async (items) => {
      if (gridFails) throw new Error('no item has a usable photo');
      return { url: 'https://grid/new.png', layout: '3+2', width: 1, height: 1, omitted: [], count: items.length };
    },
    saveImage: async (runId, url) => { calls.images.push(url); },
    edit: async (e) => { calls.edits.push(e); return { id: e.postId }; },
    updateDiscord: async (d) => {
      calls.discord.push(d);
      return pending.includes(d.slot) ? { slot: d.slot, due_at: new Date() } : null;
    },
    queueReddit: async ({ posts }) => { calls.reddit.push(...posts); return posts.flatMap((p) => p.subs.map((sub) => ({ slot: p.slot, sub }))); },
  };
  return { calls, deps };
}

test('a listing added after the announcement is written into every post still to go out', async () => {
  const { calls, deps } = harness();
  const now = opened.plus({ minutes: 12 });
  const report = await refreshTargetPosts({ runId: 6, now, closesAt, openedAt: opened, includeLive: true, reddit: true, deps });

  // All six Buffer posts, in place: same ids, text and picture only.
  assert.deepEqual(calls.edits.map((e) => e.postId), POSTS.map((p) => p.buffer_post_id));
  for (const e of calls.edits) {
    assert.match(e.text, /Ascended Heroes Mega Feraligatr ex Box https:\/\/l\/4/);
    assert.match(e.text, /30th Celebration Ditto Premium Collection https:\/\/l\/5/);
    assert.equal(e.imageUrl, 'https://grid/new.png');
    assert.deepEqual(Object.keys(e).sort(), ['altText', 'imageUrl', 'postId', 'text'], 'no schedule or draft field is sent');
  }
  assert.equal(calls.edits[2].text.split('\n')[0],
    '💫 Reminder: Target 30th Celebration, Ascended Heroes, Charizard X ex UPC and One Piece TCG Draws Close Tomorrow at 11AM EST / 8AM PST!');

  // The member post that has not gone out is rewritten; the one already sent
  // is not counted, because the store only touches unsent rows.
  assert.deepEqual(report.discord, [{ slot: 'closing' }]);
  const closing = calls.discord.find((d) => d.slot === 'closing');
  assert.match(closing.body, /- \[Ascended Heroes Mega Feraligatr ex Box\]\(https:\/\/l\/4\)/);
  assert.match(closing.body, /- \[30th Celebration Ditto Premium Collection\]\(https:\/\/l\/5\)/);
  assert.equal(closing.imageUrl, 'https://grid/new.png');

  // Reddit: the closing post only. The announcement is already in the subs.
  assert.deepEqual(calls.reddit.map((p) => p.slot), ['closing']);
  assert.match(calls.reddit[0].body, /Ditto Premium Collection/);

  assert.deepEqual(calls.images, ['https://grid/new.png'], 'the run remembers the new grid');
  assert.equal(report.items, 5);
  assert.match(summariseRefresh(report), /tweet\s+night reminder\s+2 channel\(s\)/);
  assert.match(summariseRefresh(report), /discord\s+1 hour left/);
});

test('a sent announcement and a reminder already out are left alone', async () => {
  const { calls, deps } = harness();
  // TARGET_LIVE: the announcement was published. And it is past 10PM, so the
  // night reminder has gone too.
  const now = DateTime.fromISO('2026-12-10T22:30', { zone: 'America/New_York' });
  await refreshTargetPosts({ runId: 6, now, closesAt, openedAt: opened, includeLive: false, deps });
  assert.deepEqual(calls.edits.map((e) => e.postId), ['closing-pf', 'closing-cf']);
  assert.equal(calls.reddit.length, 0, 'Reddit is off unless asked for');
});

test('a grid that will not rebuild does not cost the rewrite, and keeps the old picture', async () => {
  const { calls, deps } = harness({ gridFails: true });
  const now = opened.plus({ minutes: 12 });
  const report = await refreshTargetPosts({
    runId: 6, now, closesAt, openedAt: opened, includeLive: true, reddit: true, imageUrl: 'https://grid/old.png', deps,
  });
  assert.equal(calls.edits.length, 6);
  for (const e of calls.edits) assert.equal(e.imageUrl, undefined, 'Buffer keeps the picture the post has');
  assert.equal(calls.discord.find((d) => d.slot === 'closing').imageUrl, null, 'the store keeps the picture the row has');
  assert.equal(calls.reddit[0].imageUrl, 'https://grid/old.png');
  assert.deepEqual(calls.images, []);
  assert.match(summariseRefresh(report), /not rebuilt, the posts keep the old picture/);
});

test('one Buffer post refusing its edit does not stop the others', async () => {
  const { calls, deps } = harness();
  deps.edit = async (e) => {
    if (e.postId === 'live-pf') throw new Error('Buffer rejected the edit: post already sent');
    calls.edits.push(e);
    return { id: e.postId };
  };
  const report = await refreshTargetPosts({ runId: 6, now: opened.plus({ minutes: 12 }), closesAt, openedAt: opened, includeLive: true, deps });
  assert.equal(calls.edits.length, 5);
  assert.match(report.errors.join(' '), /live on pf: Buffer rejected the edit/);
});
