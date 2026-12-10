import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { readStreetDate } from '../src/target.js';
import { isNewRelease } from '../src/target-run.js';
import { orderedItems } from '../src/copy.js';
import { raffleNames } from '../src/target-copy.js';
import { recheckTargetRun } from '../src/target-recheck.js';

test('the release date is read from the page whether or not its JSON is escaped', () => {
  assert.equal(readStreetDate('..."street_date":"2026-12-04"...'), '2026-12-04');
  assert.equal(readStreetDate('...\\"street_date\\":\\"2026-12-04\\"...'), '2026-12-04');
  assert.equal(readStreetDate('<html>no date</html>'), null);
});

test('released within a week of the draw counts as new; older or undated is a restock', () => {
  const opened = DateTime.fromISO('2026-12-03T10:59', { zone: 'America/New_York' });
  assert.equal(isNewRelease('2026-12-04', opened), true, 'the day after the draw opened');
  assert.equal(isNewRelease('2026-11-26', opened), true);
  assert.equal(isNewRelease('2026-11-20', opened), false);
  assert.equal(isNewRelease(null, opened), false);
});

// The Dec 3 draw with the dates Target listed on Dec 4.
const m = (postName, { set = null, classification = 'pokemon', newRelease = false } = {}) => ({ postName, set, classification, newRelease, link: 'x' });
const dec3 = [
  m('30th Celebration Binder Collection', { set: '30th Celebration', newRelease: true }),
  m("Cynthia's Garchomp ex Premium Collection"),
  m("Iono's Bellibolt ex Premium Collection"),
  m('Mega Forces Tin - Darkrai ex', { newRelease: true }),
  m('30th Celebration Mew Figure Collection', { set: '30th Celebration' }),
  m('Mega Forces Tin - Zeraora ex', { newRelease: true }),
  m('Mega Forces Tin - Dragonite ex', { newRelease: true }),
  m('One Piece Heroines Gift Collection', { classification: 'onepiece' }),
  m('Unova Heavy Hitters Premium Collection', { newRelease: true }),
];

test('new releases lead, tins last among them, then the restocks', () => {
  assert.deepEqual(orderedItems(dec3).map((i) => i.postName), [
    '30th Celebration Binder Collection',
    'Unova Heavy Hitters Premium Collection',
    'Mega Forces Tin - Darkrai ex',
    'Mega Forces Tin - Zeraora ex',
    'Mega Forces Tin - Dragonite ex',
    '30th Celebration Mew Figure Collection',
    "Cynthia's Garchomp ex Premium Collection",
    "Iono's Bellibolt ex Premium Collection",
    'One Piece Heroines Gift Collection',
  ]);
  // The title names the set once, then the new release that has no set. The
  // new tins are in the list, not the title.
  assert.equal(raffleNames(dec3), '30th Celebration, Unova Heavy Hitters Premium Collection and One Piece TCG');
});

test('without release dates the order is what it was', () => {
  const plain = dec3.map((i) => ({ ...i, newRelease: false }));
  assert.deepEqual(orderedItems(plain).map((i) => i.postName).slice(0, 3), [
    '30th Celebration Binder Collection', '30th Celebration Mew Figure Collection', 'Unova Heavy Hitters Premium Collection',
  ]);
});

test('the re-check fills in a release date it did not have', async () => {
  const saved = [];
  const r = await recheckTargetRun(1, {
    pauseMs: 0,
    probe: async (tcin) => ({ queueGated: true, streetDate: tcin === 'a' ? '2026-12-04' : null }),
    saveDates: async (id, d) => saved.push([id, d]),
    rows: [{ tcin: 'a', street_date: null }, { tcin: 'b', street_date: null }],
  });
  assert.equal(r.checked, 2);
  assert.deepEqual(saved, [[1, { a: '2026-12-04' }]]);
});

test('a blocked Target never holds the announcement up', async () => {
  const { readReleaseDates } = await import('../src/target.js');
  let calls = 0;
  const walled = await readReleaseDates(['a', 'b', 'c', 'd'], {
    pauseMs: 0, probe: async () => { calls += 1; return { ok: true, walled: true }; },
  });
  assert.equal(calls, 2, 'stops after two blocked reads in a row');
  assert.deepEqual(walled.dates, {});
  assert.match(walled.stopped, /not serving/);

  const thrown = await readReleaseDates(['a', 'b'], { pauseMs: 0, probe: async () => { throw new Error('socket hang up'); } });
  assert.deepEqual(thrown.dates, {}, 'a probe that throws is a miss, not a crash');

  let t = 0;
  const slow = await readReleaseDates(['a', 'b', 'c'], {
    pauseMs: 0, budgetMs: 10, clock: () => t,
    probe: async (tcin) => { t += 6; return { ok: true, streetDate: '2026-12-04' }; },
  });
  assert.deepEqual(Object.keys(slow.dates), ['a', 'b'], 'keeps what it read before running out of time');
  assert.match(slow.stopped, /out of time/);

  const fine = await readReleaseDates(['a', 'b'], { pauseMs: 0, probe: async (tcin) => ({ ok: true, streetDate: tcin === 'a' ? '2026-12-04' : null }) });
  assert.deepEqual(fine, { dates: { a: '2026-12-04' }, stopped: null });
});
