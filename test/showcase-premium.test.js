import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import { DateTime } from 'luxon';
import {
  buildPremiumShowcase, cutout, layoutProducts, selection, themeFor, FORMATS, MAX_SHOWN, TEMPLATE_VERSION,
} from '../src/showcase-premium.js';
import { buildTargetGrid, graphicStyle, previewShowcase } from '../src/target-run.js';

// Stand ins for product photos, the way store photos arrive: packaging on white.
async function boxed(width, height, color = '#1e3a8a', margin = 60) {
  const box = await sharp({ create: { width, height, channels: 3, background: color } }).png().toBuffer();
  return sharp({ create: { width: width + margin * 2, height: height + margin * 2, channels: 3, background: '#ffffff' } })
    .composite([{ input: box, left: margin, top: margin }]).png().toBuffer();
}
// A dark box with a white panel in the middle of it: white that is packaging.
async function whitePanel() {
  const panel = await sharp({ create: { width: 200, height: 120, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const box = await sharp({ create: { width: 500, height: 360, channels: 3, background: '#7a1020' } })
    .composite([{ input: panel, left: 150, top: 120 }]).png().toBuffer();
  return sharp({ create: { width: 620, height: 480, channels: 3, background: '#ffffff' } })
    .composite([{ input: box, left: 60, top: 60 }]).png().toBuffer();
}
// White packaging on a white background, told apart only by a faint pattern:
// nothing for a cut to follow.
async function whiteOnWhite() {
  const dots = Array.from({ length: 220 }, (_, i) => `<circle cx="${20 + (i * 37) % 260}" cy="${20 + (i * 53) % 460}" r="3" fill="#e2e2e2"/>`).join('');
  const body = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="500"><rect width="300" height="500" fill="#fbfbfb"/>${dots}<rect x="40" y="200" width="220" height="120" fill="#d42020"/></svg>`);
  return sharp({ create: { width: 420, height: 620, channels: 3, background: '#ffffff' } })
    .composite([{ input: await sharp(body).png().toBuffer(), left: 60, top: 60 }]).png().toBuffer();
}
const SHAPES = [[600, 420], [520, 520], [380, 560], [640, 360], [500, 500], [420, 600], [900, 300], [300, 800]];
const COLORS = ['#1e3a8a', '#7a1020', '#14532d', '#92400e', '#4c1d95', '#0f766e', '#9d174d', '#3f3f46'];
const items = (n) => Promise.all(Array.from({ length: n }, async (_, i) => ({ pid: `p${i}`, buffer: await boxed(...SHAPES[i % SHAPES.length], COLORS[i % COLORS.length]) })));
const pixel = async (buffer, left, top) => {
  const { data } = await sharp(buffer).ensureAlpha().extract({ left, top, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
  return [data[0], data[1], data[2], data[3]];
};
const stage = { x: 84, y: 300, width: 1752, height: 620 };

test('a product is lifted off its white background and keeps the white that is part of it', async () => {
  const cut = await cutout(await boxed(600, 420));
  assert.equal(cut.cut, true);
  // Trimmed to the box, give or take the soft edge.
  assert.ok(Math.abs(cut.width - 600) <= 4 && Math.abs(cut.height - 420) <= 4, `${cut.width}x${cut.height}`);
  assert.equal((await pixel(cut.buffer, 0, 0))[3] < 40, true, 'the outside is clear');
  assert.deepEqual(await pixel(cut.buffer, 300, 210), [30, 58, 138, 255], 'the product is untouched');

  // White inside the packaging is not connected to the outside, so it stays white and solid.
  const panel = await cutout(await whitePanel());
  assert.equal(panel.cut, true);
  assert.deepEqual(await pixel(panel.buffer, Math.round(panel.width / 2), Math.round(panel.height / 2)), [255, 255, 255, 255]);
});

test('white packaging on a white background is closed over, never eaten into', async () => {
  const pale = await cutout(await whiteOnWhite());
  assert.deepEqual([pale.cut, pale.sure, pale.reason], [true, false, 'white_packaging']);
  // Nothing in the photo marks where the white body ends, so the shape is
  // drawn round everything that can be seen of it: solid from side to side,
  // and never larger than the package.
  assert.ok(pale.width >= 255 && pale.width <= 304 && pale.height >= 455 && pale.height <= 504, `${pale.width}x${pale.height}`);
  for (const [x, y] of [[0.5, 0.08], [0.12, 0.5], [0.88, 0.5], [0.5, 0.92], [0.5, 0.5]]) {
    const at = await pixel(pale.buffer, Math.round(pale.width * x), Math.round(pale.height * y));
    assert.equal(at[3], 255, `transparent at ${x}, ${y}`);
  }

  // A photo that is not on white at all is left alone too.
  const dark = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#202428' } }).png().toBuffer();
  assert.deepEqual([(await cutout(dark)).cut, (await cutout(dark)).reason], [false, 'no_white_background']);
  // It is still drawn, whole, with the outline every product gets.
  assert.equal((await buildPremiumShowcase([{ buffer: dark }], { retailer: 'Target', dayLabel: 'Dec 10' })).whole, 1);
  // One that already has a transparent background is used as it is.
  const clear = await sharp({ create: { width: 400, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await sharp({ create: { width: 200, height: 150, channels: 3, background: '#14532d' } }).png().toBuffer(), left: 100, top: 75 }]).png().toBuffer();
  const already = await cutout(clear);
  assert.deepEqual([already.cut, already.reason, already.width, already.height], [true, 'already_transparent', 200, 150]);
});

test('a shallow bite out of a white edge is put back; a real gap between two products is not', async () => {
  // A box whose top band is white, on white: the flood has nothing to stop it there.
  const top = await sharp({ create: { width: 220, height: 24, channels: 3, background: '#ffffff' } }).png().toBuffer();
  const box = await sharp({ create: { width: 600, height: 400, channels: 3, background: '#1e3a8a' } })
    .composite([{ input: top, left: 190, top: 0 }]).png().toBuffer();
  const photo = await sharp({ create: { width: 720, height: 520, channels: 3, background: '#ffffff' } }).composite([{ input: box, left: 60, top: 60 }]).png().toBuffer();
  const mended = await cutout(photo);
  assert.equal(mended.cut, true);
  assert.deepEqual(await pixel(mended.buffer, 300, 10), [255, 255, 255, 255], 'the white band is part of the box again');

  // Two boxes side by side: the white between them runs the whole height and stays clear.
  const one = await sharp({ create: { width: 240, height: 400, channels: 3, background: '#7a1020' } }).png().toBuffer();
  const pair = await sharp({ create: { width: 720, height: 520, channels: 3, background: '#ffffff' } })
    .composite([{ input: one, left: 60, top: 60 }, { input: one, left: 340, top: 60 }]).png().toBuffer();
  const two = await cutout(pair);
  assert.equal(two.cut, true);
  assert.equal((await pixel(two.buffer, Math.round(two.width / 2), Math.round(two.height / 2)))[3] < 40, true);
  // Far apart, more of the photo is background than a cut along the flood should be
  // trusted with: the pair is kept as one closed shape, nothing of either removed.
  const apart = await sharp({ create: { width: 900, height: 520, channels: 3, background: '#ffffff' } })
    .composite([{ input: one, left: 60, top: 60 }, { input: one, left: 600, top: 60 }]).png().toBuffer();
  const kept = await cutout(apart);
  assert.deepEqual([kept.cut, kept.sure], [true, false]);
  assert.equal((await pixel(kept.buffer, Math.round(kept.width / 2), Math.round(kept.height / 2)))[3], 255);
});

test('products keep their proportions, share the stage evenly and stay inside it', () => {
  const aspects = [1.43, 1.0, 0.68, 1.78, 1.0, 0.7, 3.0, 0.375, 1.2];
  for (let n = 1; n <= MAX_SHOWN; n += 1) {
    const list = Array.from({ length: n }, (_, i) => aspects[i % aspects.length]);
    const { rows, boxes } = layoutProducts(list, stage, { gap: 40 });
    assert.equal(rows.reduce((a, b) => a + b, 0), n);
    assert.equal(boxes.length, n);
    boxes.forEach((box, i) => {
      assert.ok(box.x >= stage.x - 1 && box.x + box.width <= stage.x + stage.width + 1, `${n}/${i} runs off the side`);
      assert.ok(box.y >= stage.y - 1 && box.y + box.height <= stage.y + stage.height + 1, `${n}/${i} runs off the stage`);
      assert.ok(Math.abs(box.width / box.height - list[i]) < 0.04, `${n}/${i} was stretched`);
    });
    // No two products overlap.
    for (let a = 0; a < n; a += 1) for (let b = a + 1; b < n; b += 1) {
      const A = boxes[a]; const B = boxes[b];
      assert.ok(A.x + A.width <= B.x || B.x + B.width <= A.x || A.y + A.height <= B.y || B.y + B.height <= A.y, `${n}: ${a} and ${b} overlap`);
    }
    // Rows are about as long as each other, and nothing is thumbnail sized.
    assert.ok(Math.max(...rows) - Math.min(...rows) <= 2, `${n}: ${rows}`);
    assert.ok(Math.min(...boxes.map((box) => Math.max(box.width, box.height))) >= 170, `${n}: a product is too small`);
  }
  // Not equal squares: a wide box is wider than a tall blister is.
  const mixed = layoutProducts([1.6, 0.6, 1.0], stage, { gap: 40 }).boxes;
  assert.ok(mixed[0].width > mixed[1].width * 1.5 && mixed[1].height > mixed[0].height * 1.2);
  // Room kept under each row for a line of words comes off the products, not the frame.
  const plain = layoutProducts([1, 1, 1, 1, 1, 1], stage, { gap: 40 });
  const withWords = layoutProducts([1, 1, 1, 1, 1, 1], stage, { gap: 40, below: 60 });
  assert.ok(withWords.scale < plain.scale);
  assert.ok(withWords.boxes.every((box) => box.floor + 60 <= stage.y + stage.height + 1));
  assert.throws(() => layoutProducts([], stage));
});

test('a large drawing shows twelve and says how many more there are', async () => {
  const list = Array.from({ length: 15 }, (_, i) => ({ pid: i }));
  assert.deepEqual([selection(list).shown.length, selection(list).more], [12, 3]);
  assert.deepEqual(selection(list).shown.map((it) => it.pid), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 'in the order given');
  assert.deepEqual([selection(list.slice(0, 12)).shown.length, selection(list.slice(0, 12)).more], [12, 0]);
  const drawn = await buildPremiumShowcase(await items(15), { retailer: 'Target', dayLabel: 'Dec 10' });
  assert.deepEqual([drawn.shown, drawn.more], [12, 3]);
});

test('one design in three frames, with the store\'s own logo outlined like the products and no plate behind it', async () => {
  const list = await items(9);
  for (const [format, size] of Object.entries(FORMATS)) {
    const drawn = await buildPremiumShowcase(list, { retailer: 'Target', dayLabel: 'Dec 10', format });
    const meta = await sharp(drawn.buffer).metadata();
    assert.deepEqual([meta.width, meta.height, drawn.format, drawn.template], [size.width, size.height, format, TEMPLATE_VERSION]);
    assert.equal(drawn.cut, 9);
    // The corner is the dark stage.
    const corner = await pixel(drawn.buffer, 4, size.height - 4);
    assert.ok(corner[0] < 40 && corner[1] < 40 && corner[2] < 40, `${format} corner ${corner}`);
    // Where the logo stands: its own red, white only in its ring, its letters and
    // its outline, and the stage showing round it. A plate would be mostly white.
    const u = size.width / 1920 * (format === 'wide' ? 1 : 1.5);
    const side = Math.round(165 * u);
    const { data } = await sharp(drawn.buffer).extract({ left: Math.round(84 * u), top: Math.round(84 * u), width: side, height: side })
      .removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let red = 0; let white = 0; let stage = 0;
    for (let p = 0; p < data.length; p += 3) {
      const [r, g, b] = [data[p], data[p + 1], data[p + 2]];
      if (r > 170 && g < 60 && b < 60) red += 1;
      else if (r > 235 && g > 235 && b > 235) white += 1;
      else if (r < 90 && g < 60 && b < 60) stage += 1;
    }
    const share = (n) => n / (side * side);
    assert.ok(share(red) > 0.2 && share(white) < 0.3 && share(stage) > 0.2, `${format} red ${share(red).toFixed(2)} white ${share(white).toFixed(2)} stage ${share(stage).toFixed(2)}`);
    const beside = await pixel(drawn.buffer, Math.round(84 * u) + side - 3, Math.round(84 * u) + 3);
    assert.ok(beside[0] < 90 && beside[1] < 60 && beside[2] < 60, `${format} beside the logo ${beside}`);
  }
  // The logo files are the ones supplied, used at their own proportions.
  const target = await sharp(await readFile(new URL('../assets/logos/target.webp', import.meta.url))).metadata();
  const walmart = await sharp(await readFile(new URL('../assets/logos/walmart.png', import.meta.url))).metadata();
  assert.deepEqual([target.width, target.height, walmart.width, walmart.height], [500, 665, 3840, 2160]);
  assert.deepEqual([themeFor('target').logo, themeFor(' Walmart ').logo, themeFor('Costco').logo], ['target.webp', 'walmart.png', null]);
  // A store with no logo file is named in words on the neutral stage, never with a drawn logo.
  const other = await buildPremiumShowcase(list.slice(0, 3), { retailer: 'Costco', dayLabel: 'Dec 10' });
  assert.equal(other.shown, 3);
});

test('every product has the same white outline, and nothing but the draw is written on the picture', async () => {
  // One product, so where it lands is known: a dark blue box in the middle of the stage.
  const one = await buildPremiumShowcase([{ buffer: await boxed(600, 420) }], { retailer: 'Target', dayLabel: 'Dec 10' });
  assert.deepEqual([one.cut, one.closed, one.whole], [1, 0, 0]);
  const { data, info } = await sharp(one.buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x, y) => [data[(y * info.width + x) * 4], data[(y * info.width + x) * 4 + 1], data[(y * info.width + x) * 4 + 2]];
  const isBlue = ([r, g, b]) => r < 60 && b > 110 && b > r + 60;
  // Light enough to be the outline, its soft edges included.
  const isWhite = ([r, g, b]) => r > 200 && g > 200 && b > 200;
  // Walking left along the middle row from the product: blue, then a few pixels of white, then the stage.
  const y = Math.round(info.height * 0.6);
  let x = Math.round(info.width / 2);
  assert.ok(isBlue(at(x, y)), 'the product is in the middle');
  while (x > 0 && !isWhite(at(x, y))) x -= 1;
  let band = 0;
  while (x > 0 && isWhite(at(x, y))) { band += 1; x -= 1; }
  assert.ok(band >= 3 && band <= 10, `outline is ${band}px`);
  assert.ok(!isWhite(at(x - 6, y)) && !isBlue(at(x - 6, y)), 'then the stage');

  // The foot of the picture is empty: no PokeFinder name and no line about the store.
  // (Read from the pixels already in hand: sharp's stats() look at the whole picture, whatever is extracted.)
  let brightest = 0;
  for (let fy = info.height - 60; fy < info.height; fy += 1) {
    for (let fx = 0; fx < info.width; fx += 1) brightest = Math.max(brightest, ...at(fx, fy));
  }
  assert.ok(brightest < 70, `something is drawn at the foot (${brightest})`);

  // Nor is there a product count: beside the title, the top right corner is the stage.
  let corner = 0;
  for (let cy = 0; cy < 170; cy += 1) {
    for (let cx = info.width - 520; cx < info.width; cx += 1) corner = Math.max(corner, ...at(cx, cy));
  }
  assert.ok(corner < 70, `something is drawn in the top right corner (${corner})`);
});

test('the same products, store and day draw the same picture', async () => {
  const list = await items(6);
  const a = await buildPremiumShowcase(list, { retailer: 'Walmart', dayLabel: 'Dec 9', subline: 'Opens 5PM EST / 2PM PST' });
  const b = await buildPremiumShowcase(list, { retailer: 'Walmart', dayLabel: 'Dec 9', subline: 'Opens 5PM EST / 2PM PST' });
  assert.equal(Buffer.compare(a.buffer, b.buffer), 0);
  const other = await buildPremiumShowcase(list, { retailer: 'Walmart', dayLabel: 'Dec 10', subline: 'Opens 5PM EST / 2PM PST' });
  assert.notEqual(Buffer.compare(a.buffer, other.buffer), 0);
  // A price under each product changes the picture and leaves every product in it.
  const priced = await buildPremiumShowcase(list.map((it, i) => ({ ...it, caption: `$${20 + i}.99` })), { retailer: 'Walmart', dayLabel: 'Dec 9' });
  assert.equal(priced.shown, 6);
  assert.notEqual(Buffer.compare(a.buffer, priced.buffer), 0);
  await assert.rejects(() => buildPremiumShowcase([], { retailer: 'Target' }), /at least one product photo/);
});

test('the new design is only ever on because the setting says so', async () => {
  assert.equal(graphicStyle({}), 'grid');
  assert.equal(graphicStyle({ DRAW_GRAPHIC_STYLE: 'showcase' }), 'showcase');
  assert.equal(graphicStyle({ DRAW_GRAPHIC_STYLE: ' Premium ' }), 'premium');
  assert.equal(graphicStyle({ DRAW_GRAPHIC_STYLE: 'fancy' }), 'grid');

  const list = await items(4);
  const stored = [];
  const store = async (buffer, meta) => { stored.push({ buffer, meta }); return `img-${stored.length}`; };
  const openedAt = DateTime.fromISO('2026-12-10T16:55:00Z');
  const photos = new Map(list.map((it) => [`https://img.example/${it.pid}.png`, it.buffer]));
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => ({ ok: true, headers: { get: () => 'image/png' }, arrayBuffer: async () => photos.get(String(url)) });
  try {
    const withLinks = list.map((it) => ({ ...it, image: `https://img.example/${it.pid}.png`, productName: it.pid }));
    const made = await buildTargetGrid(withLinks, { openedAt, style: 'premium', store });
    assert.deepEqual([made.style, made.layout, made.width, made.height], ['premium', '4', 1920, 1080]);
    assert.equal(stored.length, 1);
    assert.ok(made.bytes <= 3_500_000, 'small enough for the app\'s news mirror');
    // The preview draws it for a run and changes nothing else.
    const preview = await previewShowcase({
      runId: 7, openedAt, style: 'premium',
      listItems: async () => withLinks.map((it) => ({ ...it, status: 'live' })),
      build: async (rows, options) => ({ rows: rows.length, style: options.style }),
    });
    assert.equal(preview.style, 'premium');
    assert.equal((await previewShowcase({ runId: 7, openedAt, listItems: async () => withLinks, build: async (rows, options) => ({ style: options.style }) })).style, 'showcase');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('a Walmart draw is drawn here, with its day, opening time and prices, only when its own setting says so', async () => {
  const { premiumDrawGraphic, walmartGraphicStyle } = await import('../src/draw-image.js');
  assert.equal(walmartGraphicStyle({}), 'canva');
  assert.equal(walmartGraphicStyle({ WALMART_GRAPHIC_STYLE: 'Premium' }), 'premium');
  assert.equal(walmartGraphicStyle({ WALMART_GRAPHIC_STYLE: 'showcase' }), 'canva');

  const startsAt = DateTime.fromISO('2026-12-09T22:00:00Z');
  const list = (await items(5)).map((it, i) => ({ ...it, priceDisplay: `$${30 + i}.97` }));
  const drawn = await premiumDrawGraphic({ items: list, startsAt });
  assert.deepEqual([drawn.width, drawn.height, drawn.shown, drawn.more], [1920, 1080, 5, 0]);
  // Another opening time is another picture: the time is on it.
  const later = await premiumDrawGraphic({ items: list, startsAt: startsAt.plus({ hours: 1 }) });
  assert.notEqual(Buffer.compare(drawn.buffer, later.buffer), 0);
  await assert.rejects(() => premiumDrawGraphic({ items: [{ pid: 'w1' }], startsAt }), /w1 has no product photo/);
});
