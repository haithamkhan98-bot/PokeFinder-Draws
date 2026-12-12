import sharp from 'sharp';
import { createRequire } from 'node:module';
import { trimToContent } from './image.js';

/**
 * The drawing graphic: the products in a draw on a dark stage, with the
 * store, the day and a headline, in a 16:9 frame.
 *
 * It is drawn by the same library the Target grid has always used (sharp), so
 * it needs no template, no Canva call and no network once the product photos
 * are in hand, and it takes a fraction of a second. Everything is decided by
 * the inputs: the same products, store and day give the same bytes, which is
 * what lets a caller skip a rebuild when nothing changed (see fingerprint).
 *
 * Nothing that changes by the minute is drawn here. No countdown, no "open
 * now": the app and Discord say those, and the picture stays the same picture
 * from the day the drawing opens to the day winners are told.
 *
 * The store is named in words. No store logo is drawn or fetched.
 */

export const WIDTH = 1920;
export const HEIGHT = 1080;
/** Past this many products the last tile says how many more there are. */
export const MAX_TILES = 12;

const MARGIN = 88;
const HEADER = 276;
const FOOTER = 84;
const GAP = 28;
const STAGE = { x: MARGIN, y: HEADER, width: WIDTH - MARGIN * 2, height: HEIGHT - HEADER - FOOTER };

const INK = '#F4F4F2';
const MUTED = '#9CA3AF';
const BRAND = '#FF8059';
const BACKGROUND = { r: 17, g: 17, b: 19, alpha: 1 };
const TILE = '#FFFFFF';
const TILE_DARK = '#232326';

// A thin rule in the store's colour. A colour, not a logo.
const ACCENTS = new Map([['target', '#CC0000'], ['walmart', '#0071DC'], ['costco', '#E31837'], ['best buy', '#FFE000']]);
export const accentFor = (retailer) => ACCENTS.get(String(retailer ?? '').trim().toLowerCase()) ?? BRAND;

// The font travels with the code, so the words look the same on Railway as
// on a laptop and never depend on what the host has installed.
const require = createRequire(import.meta.url);
let fontPath = null;
function fontFile() {
  if (!fontPath) {
    fontPath = require.resolve('@expo-google-fonts/archivo-black/400Regular/ArchivoBlack_400Regular.ttf');
  }
  return fontPath;
}

const escape = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** One line of text as an image, no wider than `maxWidth`. */
export async function line(text, { size, color, maxWidth, spacing = 0 }) {
  const markup = `<span foreground="${color}"${spacing ? ` letter_spacing="${Math.round(spacing * 1024)}"` : ''}>${escape(text)}</span>`;
  const render = (points) => sharp({
    text: { text: markup, font: `Archivo Black ${points}`, fontfile: fontFile(), rgba: true, dpi: 72 },
  }).png().toBuffer({ resolveWithObject: true });
  let out = await render(size);
  // A long store or headline is set smaller rather than cut.
  for (let points = size; out.info.width > maxWidth && points > 18; points = Math.floor(points * 0.9)) {
    out = await render(Math.floor(points * 0.9));
  }
  return { buffer: out.data, width: out.info.width, height: out.info.height };
}

/**
 * Rows for `count` tiles in the stage: the arrangement with the largest square
 * tile. Items are spread evenly, so ten is 5 and 5, never 6 and 4, and a short
 * last row is centred.
 */
export function layoutFor(count, stage = STAGE) {
  if (count < 1) throw new Error('a showcase needs at least one item');
  let best = null;
  for (let rows = 1; rows <= Math.min(count, 3); rows += 1) {
    const cols = Math.ceil(count / rows);
    const side = Math.floor(Math.min(
      (stage.width - GAP * (cols - 1)) / cols,
      (stage.height - GAP * (rows - 1)) / rows,
    ));
    if (!best || side > best.side) {
      const base = Math.floor(count / rows);
      const extra = count % rows;
      best = { rows, cols, side, counts: Array.from({ length: rows }, (_, r) => base + (r < extra ? 1 : 0)) };
    }
  }
  return best;
}

/** Which products are shown and how many are left for "+N more". */
export function selection(items, max = MAX_TILES) {
  if (items.length <= max) return { shown: items, more: 0 };
  // In the order given: the caller's order is the staff's or the store's, and
  // nothing here claims one product matters more than another.
  return { shown: items.slice(0, max - 1), more: items.length - (max - 1) };
}

async function tile(side, { buffer, more }) {
  const radius = Math.round(side * 0.07);
  const plate = Buffer.from(
    `<svg width="${side}" height="${side}"><rect width="${side}" height="${side}" rx="${radius}" ry="${radius}" fill="${more ? TILE_DARK : TILE}"/></svg>`,
  );
  const layers = [];
  if (more) {
    const label = await line(`+${more}`, { size: Math.round(side * 0.3), color: INK, maxWidth: side * 0.8 });
    const word = await line('MORE', { size: Math.round(side * 0.11), color: MUTED, maxWidth: side * 0.8, spacing: 3 });
    const top = Math.round((side - label.height - word.height - 8) / 2);
    layers.push({ input: label.buffer, left: Math.round((side - label.width) / 2), top });
    layers.push({ input: word.buffer, left: Math.round((side - word.width) / 2), top: top + label.height + 8 });
  } else {
    // The photo keeps its own proportions and all of its packaging: it is
    // fitted inside the tile, never cropped and never cut out of its
    // background. White product photos sit on a white tile, so no edge shows.
    const inner = Math.round(side * 0.84);
    const { buffer: trimmed } = await trimToContent(buffer);
    const photo = await sharp(trimmed).resize({ width: inner, height: inner, fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
    layers.push({
      input: photo.data,
      left: Math.round((side - photo.info.width) / 2),
      top: Math.round((side - photo.info.height) / 2),
    });
  }
  return sharp(plate).composite(layers).png().toBuffer();
}

/**
 * Draw it.
 *
 * items: [{ buffer }] product photos, in the order to show them.
 * retailer: "Target". dayLabel: "Dec 10". headline: "Drawings" by default.
 */
export async function buildShowcase(items, { retailer = '', dayLabel = '', headline = 'Drawings' } = {}) {
  const usable = items.filter((it) => it?.buffer);
  if (!usable.length) throw new Error('a showcase needs at least one product photo');
  const { shown, more } = selection(usable);
  const count = shown.length + (more ? 1 : 0);
  const { side, counts, rows } = layoutFor(count);

  const composites = [];
  const store = String(retailer).trim().toUpperCase();
  let top = 70;
  if (store) {
    const label = await line(store, { size: 38, color: MUTED, maxWidth: WIDTH - MARGIN * 2, spacing: 6 });
    composites.push({ input: label.buffer, left: MARGIN, top });
    top += label.height + 10;
  }
  const title = await line([dayLabel, headline].filter(Boolean).join(' '), { size: 104, color: INK, maxWidth: WIDTH - MARGIN * 2 - 360 });
  composites.push({ input: title.buffer, left: MARGIN, top });
  const rule = Buffer.from(`<svg width="132" height="8"><rect width="132" height="8" rx="4" fill="${accentFor(retailer)}"/></svg>`);
  composites.push({ input: rule, left: MARGIN, top: top + title.height + 18 });

  const total = usable.length;
  const tally = await line(`${total} ${total === 1 ? 'PRODUCT' : 'PRODUCTS'}`, { size: 34, color: MUTED, maxWidth: 340, spacing: 4 });
  composites.push({ input: tally.buffer, left: WIDTH - MARGIN - tally.width, top: top + title.height - tally.height - 6 });

  const blockHeight = rows * side + (rows - 1) * GAP;
  let index = 0;
  for (let r = 0; r < rows; r += 1) {
    const inRow = counts[r];
    const rowWidth = inRow * side + (inRow - 1) * GAP;
    const left = STAGE.x + Math.round((STAGE.width - rowWidth) / 2);
    const y = STAGE.y + Math.round((STAGE.height - blockHeight) / 2) + r * (side + GAP);
    for (let c = 0; c < inRow; c += 1, index += 1) {
      const last = more && index === count - 1;
      composites.push({
        input: await tile(side, last ? { more } : { buffer: shown[index].buffer }),
        left: left + c * (side + GAP),
        top: y,
      });
    }
  }

  const brand = await line('PokeFinder', { size: 34, color: BRAND, maxWidth: 400 });
  composites.push({ input: brand.buffer, left: WIDTH - MARGIN - brand.width, top: HEIGHT - 30 - brand.height });

  const png = await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 4, background: BACKGROUND } })
    .composite(composites)
    .png({ compressionLevel: 9 })
    .toBuffer();
  return { buffer: png, width: WIDTH, height: HEIGHT, shown: shown.length, more, layout: counts.join('+') };
}

/**
 * A PNG no larger than `maxBytes`, scaled down a step at a time if it has to
 * be. The app's news mirror takes pictures up to 4 MB; a nine product grid at
 * full size is over that and was being refused, which left Target drawings
 * with no picture in the app.
 */
export async function fitBytes(buffer, { maxBytes = 3_500_000, minWidth = 900 } = {}) {
  let out = buffer;
  let meta = await sharp(out).metadata();
  let width = meta.width;
  let height = meta.height;
  while (out.length > maxBytes && width * 0.85 >= minWidth) {
    width = Math.round(width * 0.85);
    out = await sharp(buffer).resize({ width }).png({ compressionLevel: 9 }).toBuffer();
    meta = await sharp(out).metadata();
    height = meta.height;
  }
  return { buffer: out, width, height, scaled: out !== buffer };
}
