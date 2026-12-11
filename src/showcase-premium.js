import sharp from 'sharp';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { line } from './showcase.js';

/**
 * The drawing graphic, second design ("premium"): the products of a drawing
 * cut out of their white photo backgrounds and stood on a dark stage in the
 * store's colours, under the store's own logo, the day the drawing opened and
 * a headline.
 *
 * Like the first showcase (src/showcase.js) it is drawn here with sharp: no
 * template, no Canva call, no network once the product photos are in hand,
 * and the same inputs give the same bytes.
 *
 * What is on it, and nothing else: the store's logo, the day, the headline,
 * how many products, and the products. Walmart adds its opening time and a
 * price under each product. No PokeFinder name and no line about the store
 * (owner, 2026-12-11).
 *
 *   - The store's logo is the file the owner supplied (assets/logos), placed
 *     whole and unaltered on a white plate. It is never redrawn, recoloured
 *     or stretched.
 *   - A product is lifted off its white background, and every product is
 *     given the same thin white outline. Only background that reaches the
 *     edge of the photo is removed, so white on the packaging itself stays.
 *     Where white packaging runs into the white background the shape is
 *     closed over, never eaten into; the outline is what makes that edge
 *     read cleanly. No product sits on a white tile.
 *   - Products are not forced into equal squares. Each keeps its proportions
 *     and about the same share of the stage, in rows that fit the frame.
 *   - One design in three frames: 16:9, 1:1 and 4:5.
 *
 * Nothing that changes by the minute is drawn. No countdown, no status.
 * Nothing here is switched on by itself: see graphicStyle in target-run.js.
 */

export const TEMPLATE_VERSION = 'premium-2';

export const FORMATS = Object.freeze({
  wide: Object.freeze({ width: 1920, height: 1080 }),
  square: Object.freeze({ width: 1080, height: 1080 }),
  portrait: Object.freeze({ width: 1080, height: 1350 }),
});

/** Past this many products the picture says how many more there are. */
export const MAX_SHOWN = 12;

const INK = '#F5F5F3';
const MUTED = '#A3A8B3';
const PLATE = '#FFFFFF';

// The stage for each store. The colours are the store's own; the logo is the
// file in assets/logos. A store with no entry gets the neutral stage and its
// name in words, as the first showcase does.
const THEMES = Object.freeze({
  target: Object.freeze({ name: 'Target', background: '#0E0E10', glow: '#CC0000', accent: '#CC0000', logo: 'target.webp' }),
  walmart: Object.freeze({ name: 'Walmart', background: '#06142E', glow: '#0053E2', accent: '#FFC220', logo: 'walmart.png' }),
});
const NEUTRAL = Object.freeze({ name: '', background: '#101012', glow: '#FF8059', accent: '#FF8059', logo: null });

/** How every product is set off from the stage. `outline` is the design; `plate` is each on a small white card. */
export const TREATMENTS = Object.freeze(['outline', 'plate']);

export function themeFor(retailer) {
  const key = String(retailer ?? '').trim().toLowerCase();
  return THEMES[key] ?? { ...NEUTRAL, name: String(retailer ?? '').trim() };
}

const logoCache = new Map();
/** The store's logo file, trimmed of the empty space around it. Never altered otherwise. */
async function logoFor(theme) {
  if (!theme.logo) return null;
  if (!logoCache.has(theme.logo)) {
    const path = fileURLToPath(new URL(`../assets/logos/${theme.logo}`, import.meta.url));
    const trimmed = await sharp(await readFile(path)).ensureAlpha().trim().png().toBuffer({ resolveWithObject: true });
    logoCache.set(theme.logo, { buffer: trimmed.data, width: trimmed.info.width, height: trimmed.info.height });
  }
  return logoCache.get(theme.logo);
}

// ---------------------------------------------------------------------------
// Cutouts

/** A one channel image as raw bytes, one byte a pixel, whatever sharp would rather give back. */
async function oneChannel(pipeline) {
  const out = await pipeline.toColourspace('b-w').raw().toBuffer({ resolveWithObject: true });
  if (out.info.channels === 1) return { data: out.data, width: out.info.width, height: out.info.height };
  const data = Buffer.alloc(out.info.width * out.info.height);
  for (let p = 0; p < data.length; p += 1) data[p] = out.data[p * out.info.channels];
  return { data, width: out.info.width, height: out.info.height };
}

/**
 * Fills shallow dips in a product's outline, one side at a time (see cutout).
 * `outside` is changed in place.
 */
function restoreBites(outside, width, box) {
  const sides = [
    // [length along the side, depth across it, pixel at (along, across)]
    { length: box.x1 - box.x0 + 1, across: box.y1 - box.y0 + 1, at: (i, d) => (box.y0 + d) * width + box.x0 + i },
    { length: box.x1 - box.x0 + 1, across: box.y1 - box.y0 + 1, at: (i, d) => (box.y1 - d) * width + box.x0 + i },
    { length: box.y1 - box.y0 + 1, across: box.x1 - box.x0 + 1, at: (i, d) => (box.y0 + i) * width + box.x0 + d },
    { length: box.y1 - box.y0 + 1, across: box.x1 - box.x0 + 1, at: (i, d) => (box.y0 + i) * width + box.x1 - d },
  ];
  const fills = [];
  for (const side of sides) {
    const { length, across, at } = side;
    const depth = new Int32Array(length);
    for (let i = 0; i < length; i += 1) {
      let d = 0;
      while (d < across && outside[at(i, d)]) d += 1;
      depth[i] = d;
    }
    // An opening: the lowest depth in each window, then the highest of those.
    // It flattens any rise narrower than the window to the level beside it.
    const half = Math.max(2, Math.round(length * 0.24));
    // Worked out past both ends as well, as if the outline carried on rising
    // there, so the natural slope into a corner is never read as a dip.
    const low = new Int32Array(length + half * 2);
    for (let j = 0; j < low.length; j += 1) {
      const i = j - half;
      let m = across;
      for (let k = Math.max(0, i - half); k <= Math.min(length - 1, i + half); k += 1) if (depth[k] < m) m = depth[k];
      low[j] = m;
    }
    const limit = Math.max(2, Math.round(across * 0.15));
    for (let i = 0; i < length; i += 1) {
      let m = 0;
      for (let j = i; j <= i + half * 2; j += 1) if (low[j] > m) m = low[j];
      const dip = depth[i] - m;
      if (dip <= 0 || dip > limit) continue;
      // Everything the flood took within the dip's reach, past any speck of
      // print it left standing on the way in.
      for (let d = m; d < Math.min(across, m + limit); d += 1) if (outside[at(i, d)]) fills.push(at(i, d));
    }
  }
  let restored = 0;
  for (const p of fills) if (outside[p]) { outside[p] = 0; restored += 1; }
  return restored;
}

/**
 * A mask blurred and then cut hard at `level`: under 128 grows the shape,
 * over it shrinks it, at it only smooths. Done in two steps because sharp
 * runs its own threshold before its blur, whatever order they are asked in.
 */
async function blurThenCut(mask, width, height, sigma, level) {
  const soft = await oneChannel(sharp(mask, { raw: { width, height, channels: 1 } }).blur(sigma));
  const out = Buffer.alloc(width * height);
  for (let p = 0; p < out.length; p += 1) out[p] = soft.data[p] >= level ? 255 : 0;
  return out;
}

// A background pixel is near white and has no colour of its own.
const WHITE_FLOOR = 243;
const WHITE_SPREAD = 14;
const MAX_SIDE = 1400;
// An edge pixel this light counts as "nearly white", and this share of such
// pixels along the outline means the product has no clear edge to cut along.
const PALE_FLOOR = 228;
const PALE_EDGE_LIMIT = 0.35;
// More of the product's box than this put back by restoreBites: not cut.
const RESTORED_LIMIT = 0.03;

/**
 * Lifts a product off the white background of its photo.
 *
 * Only white that can be reached from the edge of the photo is removed, so a
 * white panel on the packaging stays: it is not connected to the outside.
 *
 * Where white packaging runs into the white background with no edge between
 * them, there is no outline to find, and following the flood would eat into
 * the product. Such a photo (`sure` false) is given a closed shape instead:
 * everything between the product's own pixels along each row and column is
 * kept, and the ragged edge is smoothed. That can keep a sliver of the
 * photo's white background; it can never remove packaging.
 *
 * Returns { buffer, width, height, cut, sure }. `cut` false is a photo with
 * no white background at all, which is used whole.
 */
export async function cutout(input) {
  const base = sharp(input, { failOn: 'none' }).rotate().ensureAlpha();
  const meta = await base.metadata();
  const scale = Math.min(1, MAX_SIDE / Math.max(meta.width, meta.height));
  const { data, info } = await base
    .resize({ width: Math.round(meta.width * scale), height: Math.round(meta.height * scale), fit: 'fill' })
    .raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const total = width * height;

  // A photo that already has a transparent background is already cut.
  let clear = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 8) clear += 1;
  if (clear / total > 0.02) {
    const trimmed = await sharp(data, { raw: { width, height, channels: 4 } }).trim().png().toBuffer({ resolveWithObject: true });
    return { buffer: trimmed.data, width: trimmed.info.width, height: trimmed.info.height, cut: true, sure: true, reason: 'already_transparent' };
  }

  const isWhite = (p) => {
    const i = p * 4;
    const r = data[i]; const g = data[i + 1]; const b = data[i + 2];
    const low = Math.min(r, g, b);
    return low >= WHITE_FLOOR && Math.max(r, g, b) - low <= WHITE_SPREAD;
  };
  // Flood from every edge pixel that is background.
  const outside = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0; let tail = 0;
  const push = (p) => { if (!outside[p] && isWhite(p)) { outside[p] = 1; queue[tail] = p; tail += 1; } };
  for (let x = 0; x < width; x += 1) { push(x); push((height - 1) * width + x); }
  for (let y = 0; y < height; y += 1) { push(y * width); push(y * width + width - 1); }
  while (head < tail) {
    const p = queue[head]; head += 1;
    const x = p % width;
    if (x > 0) push(p - 1);
    if (x < width - 1) push(p + 1);
    if (p >= width) push(p - width);
    if (p < total - width) push(p + width);
  }

  // The product's box.
  let x0 = width; let y0 = height; let x1 = -1; let y1 = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (outside[y * width + x]) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  // Bites out of the outline are put back. Where a white edge of the
  // packaging met the white background there was nothing to stop the flood,
  // and it ate a shallow strip out of that edge. Seen from each side of the
  // box, such a bite is a dip in an otherwise even outline: narrower than
  // half the side and only a few percent deep. Those dips are filled, with
  // the photo's own pixels. A gap that is meant to be there (between two
  // tins, under a hang tab) is deeper than that and is left alone.
  const restored = x1 >= 0 ? restoreBites(outside, width, { x0, y0, x1, y1 }) / ((x1 - x0 + 1) * (y1 - y0 + 1)) : 0;

  const whole = async (reason, measures = {}) => {
    const trimmed = await sharp(data, { raw: { width, height, channels: 4 } }).trim({ background: '#ffffff', threshold: 12 }).png()
      .toBuffer({ resolveWithObject: true }).catch(() => null);
    const out = trimmed ?? await sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer({ resolveWithObject: true });
    return { buffer: out.data, width: out.info.width, height: out.info.height, cut: false, sure: false, reason, ...measures };
  };
  if (x1 < 0) return whole('blank');
  // Hardly any background reached from the edge: not a photo on white.
  if (tail / total < 0.03) return whole('no_white_background');

  // How much of the space inside the product's outline the flood got into,
  // scanning rows and columns. A box, a tin, a blister: next to none. White
  // packaging the flood leaked into: a lot.
  let span = 0; let eaten = 0;
  for (let y = y0; y <= y1; y += 1) {
    let first = -1; let last = -1;
    for (let x = x0; x <= x1; x += 1) if (!outside[y * width + x]) { if (first < 0) first = x; last = x; }
    if (first < 0) continue;
    for (let x = first; x <= last; x += 1) { span += 1; if (outside[y * width + x]) eaten += 1; }
  }
  let spanDown = 0; let eatenDown = 0;
  for (let x = x0; x <= x1; x += 1) {
    let first = -1; let last = -1;
    for (let y = y0; y <= y1; y += 1) if (!outside[y * width + x]) { if (first < 0) first = y; last = y; }
    if (first < 0) continue;
    for (let y = first; y <= last; y += 1) { spanDown += 1; if (outside[y * width + x]) eatenDown += 1; }
  }
  const leak = Math.max(span ? eaten / span : 0, spanDown ? eatenDown / spanDown : 0);
  let inside = 0;
  for (let p = 0; p < total; p += 1) if (!outside[p]) inside += 1;
  const kept = inside / ((x1 - x0 + 1) * (y1 - y0 + 1));
  // How much of the product's edge is itself nearly white. A box has a
  // printed or shaded edge. Packaging that is white where it meets the white
  // background has no edge there to stop at, and its outline comes out ragged.
  // Measured a few pixels in from the outline, past the soft blend every
  // photo has at an edge.
  const depth = new Uint8Array(total);
  let ring = [];
  for (let p = 0; p < total; p += 1) {
    if (outside[p]) continue;
    const x = p % width;
    if ((x > 0 && outside[p - 1]) || (x < width - 1 && outside[p + 1])
      || (p >= width && outside[p - width]) || (p < total - width && outside[p + width])) { depth[p] = 1; ring.push(p); }
  }
  const inward = Math.max(3, Math.round(Math.min(x1 - x0, y1 - y0) / 90));
  for (let level = 2; level <= inward && ring.length; level += 1) {
    const next = [];
    for (const p of ring) {
      const x = p % width;
      for (const q of [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width]) {
        if (q < 0 || q >= total || outside[q] || depth[q]) continue;
        depth[q] = level; next.push(q);
      }
    }
    ring = next;
  }
  let rim = 0; let pale = 0;
  for (const p of ring) {
    rim += 1;
    const i = p * 4;
    if (Math.min(data[i], data[i + 1], data[i + 2]) >= PALE_FLOOR) pale += 1;
  }
  const paleEdge = rim ? pale / rim : 0;
  // A lot put back, a pale edge, or much of the inside taken: the outline was
  // guessed, not found.
  const whiteEdge = paleEdge > PALE_EDGE_LIMIT || restored > RESTORED_LIMIT;
  const sure = !(whiteEdge || leak > 0.14 || kept < 0.34);
  const reason = sure ? 'cut' : (whiteEdge ? 'white_packaging' : (leak > 0.14 ? 'leaked' : 'sparse'));

  const alpha = Buffer.alloc(total);
  let soft;
  if (sure) {
    // One pixel in from the edge, so no white fringe comes with the product.
    for (let p = 0; p < total; p += 1) {
      if (outside[p]) continue;
      const x = p % width;
      const edge = (x > 0 && outside[p - 1]) || (x < width - 1 && outside[p + 1])
        || (p >= width && outside[p - width]) || (p < total - width && outside[p + width]);
      alpha[p] = edge ? 0 : 255;
    }
    soft = await oneChannel(sharp(alpha, { raw: { width, height, channels: 1 } }).blur(0.7));
  } else {
    // The closed shape: the product's own pixels, and everything between
    // the first and last of them along each row and each column.
    for (let p = 0; p < total; p += 1) if (!outside[p]) alpha[p] = 255;
    for (let y = y0; y <= y1; y += 1) {
      let first = -1; let last = -1;
      for (let x = x0; x <= x1; x += 1) if (!outside[y * width + x]) { if (first < 0) first = x; last = x; }
      for (let x = first; first >= 0 && x <= last; x += 1) alpha[y * width + x] = 255;
    }
    for (let x = x0; x <= x1; x += 1) {
      let first = -1; let last = -1;
      for (let y = y0; y <= y1; y += 1) if (!outside[y * width + x]) { if (first < 0) first = y; last = y; }
      for (let y = first; first >= 0 && y <= last; y += 1) alpha[y * width + x] = 255;
    }
    // Specks and a ragged edge are smoothed away, then the edge is softened.
    const reach = Math.max(1.5, Math.min(x1 - x0, y1 - y0) / 70);
    const even = await blurThenCut(alpha, width, height, reach, 128);
    soft = await oneChannel(sharp(even, { raw: { width, height, channels: 1 } }).blur(0.7));
  }
  const rgba = Buffer.from(data);
  for (let p = 0; p < total; p += 1) rgba[p * 4 + 3] = soft.data[p];
  const left = Math.max(0, x0 - 1); const top = Math.max(0, y0 - 1);
  const cropWidth = Math.min(width - left, x1 - x0 + 3); const cropHeight = Math.min(height - top, y1 - y0 + 3);
  const out = await sharp(rgba, { raw: { width, height, channels: 4 } })
    .extract({ left, top, width: cropWidth, height: cropHeight }).png().toBuffer();
  return { buffer: out, width: cropWidth, height: cropHeight, cut: true, sure, reason, leak, kept, paleEdge, restored };
}

// ---------------------------------------------------------------------------
// Layout

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/**
 * Where each product goes in the stage.
 *
 * Products keep their own proportions. Each is given the same share of the
 * stage by area, so a tall blister and a wide box read as the same size, and
 * the rows are whichever split of the list (in the order given, up to four
 * rows) lets that share be largest. A short row is centred.
 *
 * aspects: width / height of each product, in order.
 * Returns { rows: [count], scale, boxes: [{ x, y, width, height }] }.
 */
export function layoutProducts(aspects, stage, { gap = 36, maxRows = 4, below = 0 } = {}) {
  const count = aspects.length;
  if (count < 1) throw new Error('a showcase needs at least one item');
  // For sizing, an extreme shape is treated as a moderate one, so one very
  // wide box does not shrink everything else.
  const shape = aspects.map((a) => clamp(Number(a) || 1, 0.55, 1.9));
  // With unit area: width sqrt(a), height 1 / sqrt(a).
  const unitW = shape.map((a) => Math.sqrt(a));
  const unitH = shape.map((a) => 1 / Math.sqrt(a));

  const splits = [];
  const walk = (start, rowsLeft, acc) => {
    if (rowsLeft === 1) { splits.push([...acc, count - start]); return; }
    for (let take = 1; take <= count - start - (rowsLeft - 1); take += 1) walk(start + take, rowsLeft - 1, [...acc, take]);
  };
  for (let rows = 1; rows <= Math.min(maxRows, count); rows += 1) walk(0, rows, []);

  let best = null;
  for (const rows of splits) {
    // The largest side `s` (square root of the shared area) the rows allow.
    let index = 0;
    let widthLimit = Infinity;
    let heights = 0;
    for (const inRow of rows) {
      let w = 0; let h = 0;
      for (let k = 0; k < inRow; k += 1, index += 1) { w += unitW[index]; h = Math.max(h, unitH[index]); }
      widthLimit = Math.min(widthLimit, (stage.width - gap * (inRow - 1)) / w);
      heights += h;
    }
    // `below` is room kept under each row, for a line of words per product.
    const s = Math.min(widthLimit, (stage.height - gap * (rows.length - 1) - below * rows.length) / heights);
    // Rows of about the same length look composed; 6 and 1 does not.
    const uneven = Math.max(...rows) - Math.min(...rows);
    const score = s * (1 - 0.045 * uneven);
    if (!best || score > best.score + 1e-9) best = { rows, s, score };
  }

  const { rows, s } = best;
  const rowHeights = [];
  let index = 0;
  for (const inRow of rows) {
    let h = 0;
    for (let k = 0; k < inRow; k += 1, index += 1) h = Math.max(h, unitH[index] * s);
    rowHeights.push(h);
  }
  const blockHeight = rowHeights.reduce((a, b) => a + b, 0) + gap * (rows.length - 1) + below * rows.length;
  const boxes = [];
  let y = stage.y + (stage.height - blockHeight) / 2;
  index = 0;
  rows.forEach((inRow, r) => {
    let rowWidth = gap * (inRow - 1);
    for (let k = 0; k < inRow; k += 1) rowWidth += unitW[index + k] * s;
    let x = stage.x + (stage.width - rowWidth) / 2;
    for (let k = 0; k < inRow; k += 1, index += 1) {
      const cellW = unitW[index] * s; const cellH = unitH[index] * s;
      // The product at its true proportions, inside the cell its clamped shape was given.
      const a = Number(aspects[index]) || 1;
      let width = cellW; let height = width / a;
      if (height > cellH) { height = cellH; width = height * a; }
      boxes.push({
        x: Math.round(x + (cellW - width) / 2),
        // Stood on the row's floor, so the bottoms line up.
        y: Math.round(y + rowHeights[r] - height),
        width: Math.round(width), height: Math.round(height),
        // Where a line of words under this product is centred, and its top.
        centre: Math.round(x + cellW / 2), floor: Math.round(y + rowHeights[r]),
      });
      x += cellW + gap;
    }
    y += rowHeights[r] + gap + below;
  });
  return { rows, scale: s, boxes };
}

/** Which products are shown and how many the picture leaves to the post. */
export function selection(items, max = MAX_SHOWN) {
  if (items.length <= max) return { shown: items, more: 0 };
  // In the order given: nothing here claims one product matters more.
  return { shown: items.slice(0, max), more: items.length - max };
}

// ---------------------------------------------------------------------------
// Drawing

const svg = (width, height, body) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${body}</svg>`);

/** The stage: the store's dark ground with one soft light in its own colour. */
function background(width, height, theme) {
  return svg(width, height, `
    <defs>
      <radialGradient id="g" cx="18%" cy="0%" r="95%">
        <stop offset="0%" stop-color="${theme.glow}" stop-opacity="0.30"/>
        <stop offset="45%" stop-color="${theme.glow}" stop-opacity="0.07"/>
        <stop offset="100%" stop-color="${theme.glow}" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="f" cx="50%" cy="62%" r="62%">
        <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.075"/>
        <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="${width}" height="${height}" fill="${theme.background}"/>
    <rect width="${width}" height="${height}" fill="url(#g)"/>
    <rect width="${width}" height="${height}" fill="url(#f)"/>`);
}

/**
 * One product, sized for its box, with its white outline and the shadow it
 * stands on. Every product gets the same outline, cut cleanly or not, so the
 * picture reads as one set.
 *
 *   outline  the product's own shape, with `edge` pixels of white round it
 *   plate    the product on a small white card of its own
 */
async function productLayers(item, box, { treatment = 'outline', edge = 5 } = {}) {
  const layers = [];
  const pad = 48;
  const fit = (buffer, width, height) => sharp(buffer)
    .resize({ width: Math.max(8, width), height: Math.max(8, height), fit: 'inside', kernel: 'lanczos3' })
    .png().toBuffer({ resolveWithObject: true });
  let art;
  if (treatment === 'plate') {
    const inset = Math.max(edge * 2, Math.round(Math.min(box.width, box.height) * 0.06));
    const photo = await fit(item.buffer, box.width - inset * 2, box.height - inset * 2);
    const w = photo.info.width + inset * 2; const h = photo.info.height + inset * 2;
    const radius = Math.round(Math.min(w, h) * 0.06);
    art = await sharp(svg(w, h, `<rect width="${w}" height="${h}" rx="${radius}" fill="${PLATE}"/>`))
      .composite([{ input: photo.data, left: inset, top: inset }]).png().toBuffer({ resolveWithObject: true });
  } else if (item.cut) {
    art = await fit(item.buffer, box.width - edge * 2, box.height - edge * 2);
  } else {
    // A photo with no white background to lift it off: used whole, with its
    // corners rounded, and outlined like the rest.
    const photo = await fit(item.buffer, box.width - edge * 2, box.height - edge * 2);
    const { width: w, height: h } = photo.info;
    const radius = Math.round(Math.min(w, h) * 0.05);
    art = await sharp(photo.data).ensureAlpha()
      .composite([{ input: svg(w, h, `<rect width="${w}" height="${h}" rx="${radius}" fill="#fff"/>`), blend: 'dest-in' }])
      .png().toBuffer({ resolveWithObject: true });
  }
  const { width, height } = art.info;
  const left = box.x + Math.round((box.width - width) / 2);
  const top = box.y + (box.height - height) - (treatment === 'plate' ? 0 : edge);

  // The shape of the product, with room round it for the outline and the shadow.
  const solid = await oneChannel(sharp(art.data).ensureAlpha().extractChannel('alpha'));
  const shape = { width: solid.width + pad * 2, height: solid.height + pad * 2 };
  shape.data = Buffer.alloc(shape.width * shape.height);
  for (let y = 0; y < solid.height; y += 1) {
    solid.data.copy(shape.data, (y + pad) * shape.width + pad, y * solid.width, (y + 1) * solid.width);
  }
  const raw = { raw: { width: shape.width, height: shape.height, channels: 1 } };
  const filled = async (mask, colour) => sharp({ create: { width: shape.width, height: shape.height, channels: 3, background: colour } })
    .joinChannel(mask, raw).png().toBuffer();
  let outer = shape.data;
  if (treatment !== 'plate') {
    // The shape grown by `edge` pixels: blurred, cut hard a little way out,
    // then softened by under a pixel so the outline's own edge is smooth.
    const grown = await blurThenCut(shape.data, shape.width, shape.height, Math.max(0.6, edge / 1.28), 26);
    outer = (await oneChannel(sharp(grown, raw).blur(0.6))).data;
  }
  const shadow = await oneChannel(sharp(outer, raw).blur(16).linear(0.55, 0));
  layers.push({ input: await filled(shadow.data, '#000000'), left: left - pad, top: top - pad + 16 });
  if (treatment !== 'plate') layers.push({ input: await filled(outer, '#FFFFFF'), left: left - pad, top: top - pad });
  layers.push({ input: art.data, left, top });
  return layers;
}

/**
 * Draw it.
 *
 * items: [{ buffer, caption? }] product photos, in the order to show them.
 * A caption ("$54.99") is drawn under its product; with none, nothing is.
 * retailer: "Target". dayLabel: "Dec 10" (the day the drawing opened, never
 * the day of an update). headline: "Drawings" by default. subline: one short
 * line beside the rule ("Opens 5PM EST / 2PM PST"). format: wide, square or
 * portrait. treatment: `outline` (every product in a thin white outline) or
 * `plate` (every product on a small white card).
 */
export async function buildPremiumShowcase(items, { retailer = '', dayLabel = '', headline = 'Drawings', subline = '', format = 'wide', treatment = 'outline' } = {}) {
  const framing = TREATMENTS.includes(treatment) ? treatment : 'outline';
  const frame = FORMATS[format] ?? FORMATS.wide;
  const { width: W, height: H } = frame;
  const usable = items.filter((it) => it?.buffer);
  if (!usable.length) throw new Error('a showcase needs at least one product photo');
  const { shown, more } = selection(usable);
  const theme = themeFor(retailer);
  const stacked = format !== 'wide';
  // Everything is sized from the frame's width, so the three frames are one design.
  const u = W / 1920 * (stacked ? 1.5 : 1);
  const margin = Math.round(84 * u);

  const composites = [{ input: background(W, H, theme), left: 0, top: 0 }];

  // The store's logo, whole, on a white plate. In words where there is no file.
  const logo = await logoFor(theme);
  const plateH = Math.round(132 * u);
  let headerBottom = margin;
  let titleLeft = margin;
  let titleTop = margin;
  if (logo) {
    const padY = Math.round(plateH * 0.17);
    const fit = await sharp(logo.buffer).resize({ height: plateH - padY * 2, width: Math.round(330 * u), fit: 'inside' }).png().toBuffer({ resolveWithObject: true });
    const padX = Math.round(plateH * (fit.info.width > fit.info.height * 1.6 ? 0.24 : 0.2));
    const plateW = Math.max(plateH, fit.info.width + padX * 2);
    const radius = Math.round(plateH * 0.2);
    composites.push({ input: svg(plateW, plateH, `<rect width="${plateW}" height="${plateH}" rx="${radius}" fill="${PLATE}"/>`), left: margin, top: margin });
    composites.push({ input: fit.data, left: margin + Math.round((plateW - fit.info.width) / 2), top: margin + Math.round((plateH - fit.info.height) / 2) });
    if (stacked) { titleTop = margin + plateH + Math.round(26 * u); } else { titleLeft = margin + plateW + Math.round(36 * u); }
    headerBottom = margin + plateH;
  } else if (theme.name) {
    const word = await line(theme.name.toUpperCase(), { size: Math.round(38 * u), color: MUTED, maxWidth: W - margin * 2, spacing: 6 });
    composites.push({ input: word.buffer, left: margin, top: margin });
    titleTop = margin + word.height + Math.round(10 * u);
    headerBottom = titleTop;
  }

  const total = usable.length;
  const tally = await line(`${total} ${total === 1 ? 'PRODUCT' : 'PRODUCTS'}`, { size: Math.round(30 * u), color: MUTED, maxWidth: Math.round(420 * u), spacing: 4 });
  const titleMax = W - titleLeft - margin - (stacked ? 0 : tally.width + Math.round(40 * u));
  const title = await line([dayLabel, headline].filter(Boolean).join(' '), { size: Math.round(92 * u), color: INK, maxWidth: titleMax });
  const titleY = logo && !stacked ? margin + Math.round((plateH - title.height) / 2) - Math.round(8 * u) : titleTop;
  composites.push({ input: title.buffer, left: titleLeft, top: titleY });
  const ruleW = Math.round(120 * u); const ruleH = Math.max(6, Math.round(7 * u));
  composites.push({
    input: svg(ruleW, ruleH, `<rect width="${ruleW}" height="${ruleH}" rx="${ruleH / 2}" fill="${theme.accent}"/>`),
    left: titleLeft, top: titleY + title.height + Math.round(16 * u),
  });
  if (String(subline).trim()) {
    const words = await line(String(subline).trim().toUpperCase(), { size: Math.round(26 * u), color: MUTED, maxWidth: W - titleLeft - margin - ruleW - Math.round(24 * u), spacing: 3 });
    composites.push({ input: words.buffer, left: titleLeft + ruleW + Math.round(20 * u), top: titleY + title.height + Math.round(16 * u) + Math.round((ruleH - words.height) / 2) });
    headerBottom = Math.max(headerBottom, titleY + title.height + Math.round(16 * u) + Math.max(ruleH, words.height));
  }
  headerBottom = Math.max(headerBottom, titleY + title.height + Math.round(16 * u) + ruleH);
  if (stacked) {
    composites.push({ input: tally.buffer, left: W - margin - tally.width, top: margin + Math.round((plateH - tally.height) / 2) });
  } else {
    composites.push({ input: tally.buffer, left: W - margin - tally.width, top: margin + Math.round((plateH - tally.height) / 2) });
  }

  // Nothing at the foot: no name of ours and no line about the store. The
  // stage runs to the bottom margin.
  let stageBottom = H - Math.round(margin * 0.8);
  if (more) {
    // Said in the picture, so nobody reads twelve as the whole drawing.
    const extra = await line(`+${more} MORE IN THIS DRAWING`, { size: Math.round(26 * u), color: INK, maxWidth: W - margin * 2, spacing: 3 });
    const pillW = extra.width + Math.round(56 * u); const pillH = extra.height + Math.round(26 * u);
    const pillTop = stageBottom - pillH;
    composites.push({ input: svg(pillW, pillH, `<rect width="${pillW}" height="${pillH}" rx="${pillH / 2}" fill="#FFFFFF" fill-opacity="0.10" stroke="#FFFFFF" stroke-opacity="0.22" stroke-width="2"/>`), left: Math.round((W - pillW) / 2), top: pillTop });
    composites.push({ input: extra.buffer, left: Math.round((W - extra.width) / 2), top: pillTop + Math.round((pillH - extra.height) / 2) });
    stageBottom = pillTop - Math.round(24 * u);
  }

  const stage = { x: margin, y: headerBottom + Math.round(44 * u), width: W - margin * 2, height: 0 };
  stage.height = stageBottom - stage.y;

  const cut = [];
  for (const item of shown) cut.push(item.cut === undefined ? { ...(await cutout(item.buffer)), caption: item.caption } : item);
  const captioned = cut.some((item) => String(item.caption ?? '').trim());
  const captionSize = Math.round(30 * u);
  const below = captioned ? captionSize + Math.round(26 * u) : 0;
  const layout = layoutProducts(cut.map((item) => item.width / item.height), stage, { gap: Math.round(40 * u), below });
  for (let i = 0; i < cut.length; i += 1) {
    composites.push(...await productLayers(cut[i], layout.boxes[i], { treatment: framing, edge: Math.max(3, Math.round(5 * u)) }));
    const words = String(cut[i].caption ?? '').trim();
    if (!words) continue;
    const label = await line(words, { size: captionSize, color: INK, maxWidth: Math.max(80, layout.boxes[i].width + Math.round(40 * u)) });
    composites.push({ input: label.buffer, left: Math.round(layout.boxes[i].centre - label.width / 2), top: layout.boxes[i].floor + Math.round(14 * u) });
  }

  const png = await sharp({ create: { width: W, height: H, channels: 4, background: theme.background } })
    .composite(composites)
    .png({ compressionLevel: 9 })
    .toBuffer();
  return {
    buffer: png, width: W, height: H, format: FORMATS[format] ? format : 'wide', template: TEMPLATE_VERSION,
    shown: shown.length, more, layout: layout.rows.join('+'), treatment: framing,
    // Cut along a found edge; given a closed shape (white packaging on white); used whole.
    cut: cut.filter((item) => item.cut && item.sure !== false).length,
    closed: cut.filter((item) => item.cut && item.sure === false).length,
    whole: cut.filter((item) => !item.cut).length,
  };
}
