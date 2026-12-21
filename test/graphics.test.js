import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';

import { recordRunGraphics, manifestForMessage, templateName, FRAMES } from '../src/graphics.js';
import { buildTargetGrid, recordTargetGraphics, refreshTargetPosts } from '../src/target-run.js';
import { TEMPLATE_VERSION } from '../src/showcase-premium.js';

// A stand in for the three database calls, so this runs without Postgres.
function memory() {
  const graphics = new Map();
  const messages = new Map();
  return {
    graphics, messages,
    save: async (source, runId, rows) => { graphics.set(`${source}:${runId}`, rows.map((row) => ({ ...row, created_at: new Date('2026-12-11T17:00:00Z') }))); },
    list: async (source, runId) => (graphics.get(`${source}:${runId}`) || []).map((row) => ({
      format: row.format, image_id: row.imageId, width: row.width, height: row.height, template: row.template,
      lineup: row.lineup, lineup_count: row.lineupCount, created_at: row.created_at,
    })),
    findRun: async (id) => messages.get(id) || null,
  };
}
const urlFor = (id) => `https://draws.example.test/images/${id}.png`;

test('a run records every frame drawn for it, the design and the lineup, and a redraw replaces them together', async () => {
  const db = memory();
  const n = await recordRunGraphics({
    source: 'target', runId: 41, template: 'premium-4', lineup: ['Greninja ex Box', 'Knock Out Collection'], lineupCount: 2,
    frames: [{ format: 'wide', imageId: 'aaa', width: 1920, height: 1080 }, { format: 'square', imageId: 'bbb', width: 1080, height: 1080 }, { format: 'portrait', imageId: 'ccc', width: 1080, height: 1350 }],
  }, { save: db.save });
  assert.equal(n, 3);
  db.messages.set('1580629046260142221', { source: 'target', runId: 41, slot: 'live' });
  const manifest = await manifestForMessage('1580629046260142221', { findRun: db.findRun, list: db.list, urlFor });
  assert.deepEqual(manifest, {
    source: 'target', run: '41', template: 'premium-4', lineup: ['Greninja ex Box', 'Knock Out Collection'], lineupCount: 2,
    generatedAt: '2026-12-11T17:00:00.000Z',
    formats: {
      wide: { url: urlFor('aaa'), width: 1920, height: 1080 },
      square: { url: urlFor('bbb'), width: 1080, height: 1080 },
      portrait: { url: urlFor('ccc'), width: 1080, height: 1350 },
    },
  });
  // The store adds an item and the picture is redrawn in one frame only (an older style):
  // nothing of the old lineup is left beside it.
  await recordRunGraphics({ source: 'target', runId: 41, template: 'grid-1', lineup: ['a', 'b', 'c'], frames: [{ format: 'wide', imageId: 'ddd' }] }, { save: db.save });
  const after = await manifestForMessage('1580629046260142221', { findRun: db.findRun, list: db.list, urlFor });
  assert.deepEqual([Object.keys(after.formats), after.lineupCount, after.template], [['wide'], 3, 'grid-1']);
});

test('nothing is told about a message that is not ours, a run with no picture, or an id that is not an id', async () => {
  const db = memory();
  db.messages.set('1580629046260142221', { source: 'walmart', runId: 7, slot: 'live' });
  const deps = { findRun: db.findRun, list: db.list, urlFor };
  assert.equal(await manifestForMessage('1580629046260142221', deps), null, 'our message, nothing recorded');
  assert.equal(await manifestForMessage('999999999999999999', deps), null);
  for (const bad of ['', 'abc', '12', '1; drop table', null]) assert.equal(await manifestForMessage(bad, deps), null, String(bad));
  // With no public address configured there is no link to give, so nothing is given.
  await recordRunGraphics({ source: 'walmart', runId: 7, template: 'canva-1', frames: [{ format: 'wide', imageId: 'aaa' }] }, { save: db.save });
  assert.equal(await manifestForMessage('1580629046260142221', { ...deps, urlFor: () => null }), null);
});

test('recording never stands in the way of a post: a failure is logged and nothing is thrown', async () => {
  const said = [];
  const n = await recordRunGraphics(
    { source: 'target', runId: 1, template: 'premium-4', frames: [{ format: 'wide', imageId: 'aaa' }] },
    { save: async () => { throw new Error('database is down'); }, log: (line) => said.push(line) },
  );
  assert.equal(n, 0);
  assert.match(said[0], /not recorded for target run 1: database is down/);
  // Nothing to record is not an error either.
  assert.equal(await recordRunGraphics({ source: 'target', runId: 1, template: 'x', frames: [{ format: 'banner', imageId: 'a' }] }, { save: async () => { throw new Error('unreached'); } }), 0);
  assert.equal(await recordTargetGraphics(null, { frames: [{ format: 'wide', imageId: 'a' }] }), 0);
  assert.equal(await recordTargetGraphics(5, { url: 'https://x/y.png' }), 0, 'a picture made by an older path has no frames to record');
});

test('each style is recorded under its own name, and premium under its version', () => {
  assert.deepEqual([templateName('premium', TEMPLATE_VERSION), templateName('showcase'), templateName('grid'), templateName('canva'), templateName('')],
    [TEMPLATE_VERSION, 'showcase-1', 'grid-1', 'canva-1', 'grid-1']);
  assert.deepEqual(FRAMES, ['wide', 'square', 'portrait']);
});

// A product photo on white, as a store serves it.
async function photo(color) {
  const box = await sharp({ create: { width: 500, height: 360, channels: 3, background: color } }).png().toBuffer();
  return sharp({ create: { width: 640, height: 480, channels: 3, background: '#ffffff' } }).composite([{ input: box, left: 70, top: 60 }]).png().toBuffer();
}

test('a premium Target picture is drawn in all three frames from the same photos; the older styles in one', async () => {
  const photos = [await photo('#1e3a8a'), await photo('#9d174d'), await photo('#166534')];
  const items = photos.map((buffer, index) => ({ tcin: `A-${index}`, postName: `Product ${index + 1}`, image: `data:${index}` }));
  const stored = [];
  const store = async (buffer, meta) => { stored.push({ bytes: buffer.length, ...meta }); return `img${stored.length}`; };
  // The photos are handed over as they would be fetched.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const index = Number(String(url).split(':')[1]);
    return new Response(photos[index], { status: 200, headers: { 'content-type': 'image/png' } });
  };
  try {
    const premium = await buildTargetGrid(items, { style: 'premium', store, allFrames: true });
    assert.deepEqual(premium.frames.map((frame) => [frame.format, frame.width, frame.height]), [['wide', 1920, 1080], ['square', 1080, 1080], ['portrait', 1080, 1350]]);
    assert.deepEqual([premium.template, premium.lineup, premium.lineupCount], [TEMPLATE_VERSION, ['Product 1', 'Product 2', 'Product 3'], 3]);
    assert.equal(new Set(premium.frames.map((frame) => frame.imageId)).size, 3);
    // Asked for the post's picture only, as a preview is: one frame.
    assert.equal((await buildTargetGrid(items, { style: 'premium', store })).frames.length, 1);
    const grid = await buildTargetGrid(items, { style: 'grid', store, allFrames: true });
    assert.deepEqual([grid.frames.map((frame) => frame.format), grid.template], [['wide'], 'grid-1']);
    assert.deepEqual(premium.items, [0, 1, 2].map((index) => ({ id: `A-${index}`, name: `Product ${index + 1}`, shown: true })));
    // The cause of a nine product drawing with a seven product picture: an
    // item whose photo is missing or will not load is in the run and not in
    // the picture. The record now says so, item by item.
    const partial = await buildTargetGrid([...items, { tcin: 'A-9', postName: 'No photo yet' }, { tcin: 'A-8', postName: 'Broken photo', image: 'data:7' }], { style: 'premium', store });
    assert.equal(partial.lineupCount, 5);
    assert.deepEqual(partial.lineup, ['Product 1', 'Product 2', 'Product 3']);
    assert.deepEqual(partial.items.map((item) => [item.id, item.shown]), [['A-0', true], ['A-1', true], ['A-2', true], ['A-9', false], ['A-8', false]]);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('when the lineup changes the picture is redrawn and the record is replaced with it', async () => {
  const recorded = [];
  const items = [{ id: 1, tcin: '1', productName: 'One', link: 'https://howl.link/a', live: true }, { id: 2, tcin: '2', productName: 'Two', link: 'https://howl.link/b', live: true }];
  const report = await refreshTargetPosts({
    runId: 77, keepNames: true,
    deps: {
      listItems: async () => items, listPosts: async () => [], edit: async () => {}, updateDiscord: async () => {},
      saveImage: async () => {}, queueReddit: async () => {},
      grid: async (named, options) => ({ url: 'https://draws.example.test/images/new.png', frames: [{ format: 'wide', imageId: 'new' }], template: 'premium-4', lineup: named.map((item) => item.productName), lineupCount: named.length, asked: options.allFrames }),
      recordGraphics: async (runId, image) => { recorded.push([runId, image.lineupCount, image.frames.length, image.asked]); },
    },
  });
  assert.deepEqual(report.errors, []);
  assert.deepEqual(recorded, [[77, items.length, 1, true]], 'recorded once, for this run, after being asked for every frame');
});

// Brief 12B section 29: the record names every item of the run by the store's
// own id and says which of them the picture shows.
test('a record with items carries the whole run, what is shown, and a revision that follows the items', async () => {
  const saved = new Map();
  const save = async (source, runId, rows) => { saved.set(`${source}:${runId}`, rows.map((row) => ({ ...row, image_id: row.imageId, lineup_count: row.lineupCount, created_at: new Date('2026-12-13T12:00:00Z') }))); };
  const deps = { findRun: async () => ({ source: 'target', runId: 77 }), list: async (source, runId) => saved.get(`${source}:${runId}`) || [], urlFor: (id) => `https://draws.example/images/${id}.png` };
  const items = [
    { id: '95230445', name: 'Greninja ex Box', shown: true },
    { id: '95230446', name: 'Booster Bundle', shown: true },
    { id: '95230447', name: 'Mini Tin', shown: false },
  ];
  assert.equal(await recordRunGraphics({ source: 'target', runId: 77, template: 'premium-1', items, lineupCount: 3, frames: [{ format: 'wide', imageId: 'aaa' }] }, { save }), 1);
  const manifest = await manifestForMessage('1580629046260142221', deps);
  assert.deepEqual(manifest.items, items);
  assert.deepEqual(manifest.lineup, ['Greninja ex Box', 'Booster Bundle'], 'older readers still get the names shown');
  assert.equal(manifest.lineupCount, 3);
  assert.match(manifest.revision, /^[a-f0-9]{32}$/);

  const { lineupRevision } = await import('../src/graphics.js');
  const base = lineupRevision('target', items);
  assert.equal(manifest.revision, base);
  assert.equal(lineupRevision('target', [...items].reverse()), base, 'order does not matter');
  assert.equal(lineupRevision('target', items.map((item) => ({ ...item, name: item.name + ' (renamed)', shown: !item.shown }))), base, 'a name or what is pictured is not the lineup');
  assert.notEqual(lineupRevision('target', [items[0], items[1], { ...items[2], id: '95230999' }]), base, 'one item swapped for another');
  assert.notEqual(lineupRevision('target', [...items, { id: '95230448', name: 'Late addition', shown: false }]), base, 'an item added late');
  assert.notEqual(lineupRevision('walmart', items), base);

  // A record made before this has names only, and reads as it always did.
  await recordRunGraphics({ source: 'target', runId: 77, template: 'grid-1', lineup: ['a', 'b'], lineupCount: 3, frames: [{ format: 'wide', imageId: 'bbb' }] }, { save });
  const older = await manifestForMessage('1580629046260142221', deps);
  assert.deepEqual([older.lineup, older.lineupCount, 'items' in older, 'revision' in older], [['a', 'b'], 3, false, false]);
});

test('Brief 23: a record carries the names the posts used, so a reader with only the post can match the item', async () => {
  const { recordRunGraphics, manifestForMessage, lineupRevision } = await import('../src/graphics.js');
  const { postedNames } = await import('../src/draw-image.js');
  const item = { pid: '15718673510', postName: '10 Destined Rivals Elite Trainer Box', productName: 'Pokemon TCG: Scarlet & Violet 10 Destined Rivals ETB' };
  const names = postedNames(item);
  assert.ok(names.includes('10 Destined Rivals ETB'), 'the list line wording');
  let saved;
  await recordRunGraphics({ source: 'walmart', runId: 8, template: 'premium-4', frames: [{ format: 'wide', imageId: 'a'.repeat(32) }],
    items: [{ id: item.pid, name: item.postName, shown: true, aliases: [...names, item.postName, '', 'x'.repeat(400)] }] },
  { save: async (_s, _r, rows) => { saved = rows; } });
  const entry = saved[0].lineup[0];
  assert.ok(entry.aliases.includes('10 Destined Rivals ETB'));
  assert.ok(!entry.aliases.includes(item.postName), 'never the name itself');
  assert.ok(entry.aliases.length <= 6 && entry.aliases.every((a) => a.length <= 200));
  const manifest = await manifestForMessage('1583603103440310282', {
    findRun: async () => ({ source: 'walmart', runId: 8 }),
    list: async () => [{ format: 'wide', image_id: 'a'.repeat(32), template: 'premium-4', lineup: saved[0].lineup, lineup_count: 1, created_at: new Date() }],
    urlFor: (id) => `https://bot.example/images/${id}.png`,
  });
  assert.deepEqual(manifest.items[0].aliases, entry.aliases);
  assert.equal(manifest.revision, lineupRevision('walmart', [{ id: item.pid, name: 'anything' }]), 'wording is not identity');
});
