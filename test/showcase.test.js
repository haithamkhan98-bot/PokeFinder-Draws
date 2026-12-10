import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { randomBytes } from 'node:crypto';
import { DateTime } from 'luxon';
import { buildShowcase, layoutFor, selection, fitBytes, accentFor, WIDTH, HEIGHT, MAX_TILES } from '../src/showcase.js';
import { buildTargetGrid, graphicStyle, previewShowcase } from '../src/target-run.js';

// A stand in for a product photo: a coloured box on white, the way store
// photos arrive. Width and height vary so wide and tall packaging are both here.
async function photo(width, height, color = '#1e3a8a') {
  const box = await sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
  return sharp({ create: { width: width + 80, height: height + 80, channels: 3, background: '#ffffff' } })
    .composite([{ input: box, left: 40, top: 40 }]).png().toBuffer();
}
const SHAPES = [[600, 420], [520, 520], [380, 560], [640, 360], [500, 500], [420, 600], [900, 300], [300, 900]];
const items = (n) => Promise.all(Array.from({ length: n }, async (_, i) => ({ pid: `p${i}`, buffer: await photo(...SHAPES[i % SHAPES.length]) })));
const pixel = async (buffer, left, top) => {
  const { data } = await sharp(buffer).extract({ left, top, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
  return [data[0], data[1], data[2]];
};

test('every count from one to twelve is laid out in rows that fill the stage', () => {
  const rows = (n) => layoutFor(n).counts.join('+');
  assert.deepEqual([1, 2, 3, 4].map(rows), ['1', '2', '3', '4']);
  assert.deepEqual([5, 6, 7, 8].map(rows), ['3+2', '3+3', '4+3', '4+4']);
  assert.deepEqual([9, 10, 11, 12].map(rows), ['5+4', '5+5', '6+5', '6+6']);
  // Rows never differ by more than one, and a tile is never smaller than a thumbnail.
  for (let n = 1; n <= MAX_TILES; n += 1) {
    const { counts, side } = layoutFor(n);
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1, `${n}: ${counts}`);
    assert.equal(counts.reduce((a, b) => a + b, 0), n);
    assert.ok(side >= 260, `${n}: tile ${side}px`);
  }
  assert.throws(() => layoutFor(0));
});

test('a large draw shows the first eleven and says how many more, in the order given', () => {
  const list = Array.from({ length: 15 }, (_, i) => ({ pid: i }));
  const { shown, more } = selection(list);
  assert.deepEqual(shown.map((it) => it.pid), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(more, 4);
  assert.equal(shown.length + more, 15, 'the count is exact');
  assert.deepEqual(selection(list.slice(0, 12)), { shown: list.slice(0, 12), more: 0 });
});

test('the picture is 16:9, dark, and the same bytes for the same inputs', async () => {
  const list = await items(7);
  const a = await buildShowcase(list, { retailer: 'Target', dayLabel: 'Dec 10' });
  const meta = await sharp(a.buffer).metadata();
  assert.deepEqual([meta.width, meta.height, meta.format], [WIDTH, HEIGHT, 'png']);
  assert.deepEqual([a.shown, a.more, a.layout], [7, 0, '4+3']);
  // A corner is the charcoal background; the middle of the first tile is the product.
  const corner = await pixel(a.buffer, 4, 4);
  assert.ok(corner.every((value) => value < 30), `corner ${corner}`);
  const b = await buildShowcase(list, { retailer: 'Target', dayLabel: 'Dec 10' });
  assert.ok(a.buffer.equals(b.buffer), 'the same draw redraws to the same picture');
  // Another day, or another store, is another picture.
  const next = await buildShowcase(list, { retailer: 'Target', dayLabel: 'Dec 11' });
  assert.ok(!a.buffer.equals(next.buffer));
  assert.ok(a.buffer.length < 1_000_000, `${a.buffer.length} bytes`);
});

test('one product, a wide box, a tall box and fifteen products all draw', async () => {
  for (const n of [1, 2, 9, 12, 15]) {
    const out = await buildShowcase(await items(n), { retailer: 'Walmart', dayLabel: 'Dec 9' });
    assert.equal(out.shown + out.more, n);
    assert.equal((await sharp(out.buffer).metadata()).width, WIDTH);
  }
  // A product with no photo is skipped; a draw with none cannot be drawn.
  const mixed = [...await items(2), { pid: 'x', buffer: null }];
  assert.equal((await buildShowcase(mixed, { retailer: 'Target' })).shown, 2);
  await assert.rejects(() => buildShowcase([{ pid: 'x' }], { retailer: 'Target' }), /at least one product photo/);
});

test('a product photo is fitted whole, never cropped', async () => {
  // A very wide box: its left and right edges must both be inside the tile.
  const wide = { pid: 'w', buffer: await photo(900, 300, '#00ff00') };
  const out = await buildShowcase([wide], { retailer: 'Target', dayLabel: 'Dec 10' });
  const { side } = layoutFor(1);
  const left = Math.round((WIDTH - side) / 2);
  const green = (rgb) => rgb[1] > 200 && rgb[0] < 60 && rgb[2] < 60;
  const white = (rgb) => rgb.every((value) => value > 240);
  // Scan the tile's middle row: white margin, then product, then white margin.
  const row = await Promise.all([0.03, 0.5, 0.97].map((at) => pixel(out.buffer, left + Math.round(side * at), 276 + Math.round((HEIGHT - 276 - 84) / 2))));
  assert.ok(white(row[0]) && green(row[1]) && white(row[2]), JSON.stringify(row));
});

test('a store is named in words with its own accent, and an unknown store still draws', async () => {
  assert.equal(accentFor('Target'), '#CC0000');
  assert.equal(accentFor(' walmart '), '#0071DC');
  assert.equal(accentFor('Some Store'), '#FF8059');
  const out = await buildShowcase(await items(3), { retailer: 'A Store With A Very Long Name Indeed', dayLabel: 'Dec 10', headline: 'Drawings' });
  assert.equal((await sharp(out.buffer).metadata()).height, HEIGHT);
});

test('a picture over the size the app accepts is scaled down until it fits', async () => {
  // Noise does not compress, so this is a big file.
  const noisy = await sharp(randomBytes(1400 * 1400 * 3), { raw: { width: 1400, height: 1400, channels: 3 } }).png().toBuffer();
  assert.ok(noisy.length > 1_000_000);
  const fitted = await fitBytes(noisy, { maxBytes: 1_000_000, minWidth: 300 });
  assert.ok(fitted.buffer.length <= 1_000_000, `${fitted.buffer.length}`);
  assert.ok(fitted.width < 1400 && fitted.scaled);
  // One that already fits is returned as it is.
  const small = await photo(200, 200);
  const same = await fitBytes(small);
  assert.ok(same.buffer === small && !same.scaled);
});

test('the grid stays the default, and the showcase is one setting away and back', () => {
  assert.equal(graphicStyle({}), 'grid');
  assert.equal(graphicStyle({ DRAW_GRAPHIC_STYLE: 'showcase' }), 'showcase');
  assert.equal(graphicStyle({ DRAW_GRAPHIC_STYLE: ' Showcase ' }), 'showcase');
  assert.equal(graphicStyle({ DRAW_GRAPHIC_STYLE: 'neon' }), 'grid');
});

test('a preview draws and hosts the showcase and writes to nothing else', async () => {
  const calls = [];
  const opened = DateTime.fromISO('2026-12-10T11:55', { zone: 'America/New_York' });
  const image = await previewShowcase({
    runId: 6, openedAt: opened,
    listItems: async () => [{ tcin: '1', raw_title: 'A', product_name: 'A', image_url: 'https://img/1', link: 'https://l/1' }],
    build: async (list, options) => { calls.push([list.length, options.style, options.openedAt.toISODate()]); return { url: 'https://host/images/x.png' }; },
  });
  assert.equal(image.url, 'https://host/images/x.png');
  assert.deepEqual(calls, [[1, 'showcase', '2026-12-10']]);
  await assert.rejects(() => previewShowcase({ runId: 6, openedAt: opened, listItems: async () => [], build: async () => ({}) }), /no live items/);
});

test('either style is stored under its own bytes and kept within the size limit', async () => {
  const stored = [];
  const store = async (buffer, info) => { stored.push([buffer.length, info.mime, info.width, info.height]); return `id${stored.length}`; };
  const list = (await items(3)).map((it, i) => ({ ...it, tcin: String(i) }));
  // No photo to fetch in a test: hand the builder items that already hold their bytes.
  const fetchless = list.map((it) => ({ ...it, image: `data:image/png;base64,${it.buffer.toString('base64')}` }));
  const opened = DateTime.fromISO('2026-12-10T11:55', { zone: 'America/New_York' });
  const showcase = await buildTargetGrid(fetchless, { openedAt: opened, style: 'showcase', store });
  assert.deepEqual([showcase.style, showcase.width, showcase.height, showcase.layout], ['showcase', WIDTH, HEIGHT, '3']);
  const grid = await buildTargetGrid(fetchless, { openedAt: opened, style: 'grid', store });
  assert.equal(grid.style, 'grid');
  assert.equal(stored.length, 2);
  assert.ok(stored.every(([bytes, mime]) => bytes <= 3_500_000 && mime === 'image/png'));
});
