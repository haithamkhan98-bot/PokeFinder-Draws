import { prepareForSlot } from './image.js';
import { uploadAsset, autofillFromDesign, exportDesign, downloadExport } from './canva-api.js';
import { storeImage, setRunImage, setRunDesign } from './db.js';
import { imageUrl } from './server.js';
import { buildPremiumShowcase, MAX_SHOWN } from './showcase-premium.js';
import { fitBytes } from './showcase.js';
import { recordRunGraphics, templateName, categoryOf } from './graphics.js';
import { drawListName, shortTypes } from './copy.js';

/**
 * One template per item count.
 *
 * Canva autofill fills named slots; it cannot add or hide them. A draw with
 * three items therefore needs a design that has exactly three, so the layouts
 * are built ahead of time and picked by count. They are overridable by env so
 * a template can be swapped without a deploy.
 */
export const TEMPLATES = {
  1: process.env.CANVA_TEMPLATE_1 || 'DAHZKEBysrY',
  2: process.env.CANVA_TEMPLATE_2 || 'DAHZKB5JPtc',
  3: process.env.CANVA_TEMPLATE_3 || 'DAHZKM53Was',
  4: process.env.CANVA_TEMPLATE_4 || 'DAHZKA2dl10',
  5: process.env.CANVA_TEMPLATE_5 || 'DAHZKOrqov0',
  6: process.env.CANVA_TEMPLATE_6 || 'DAHZNtjYbtw',
  7: process.env.CANVA_TEMPLATE_7 || 'DAHZNq9g46c',
  8: process.env.CANVA_TEMPLATE_8 || 'DAHZNpWUsPY',
};

/**
 * The shape of each template's product frame.
 *
 * Autofill scales an image to cover its frame and crops the overflow, so a
 * photo is padded to the frame's exact ratio first and nothing is lost. The
 * single item layout uses a tall frame; every multi item layout uses squares.
 */
export const SLOT_ASPECT = { 1: 395.6 / 470, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 1, 8: 1 };

export const MAX_ITEMS = Math.max(...Object.keys(TEMPLATES).map(Number));

const ORDINAL = (n) => {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] ?? 'th'}`;
};

const clockTime = (dt) => {
  const h = dt.hour % 12 === 0 ? 12 : dt.hour % 12;
  const suffix = dt.hour < 12 ? 'AM' : 'PM';
  return dt.minute === 0 ? `${h}${suffix}` : `${h}:${dt.toFormat('mm')}${suffix}`;
};

/**
 * The image header, e.g. "Drawing Starts October 26th\n5PM EST / 2PM PST".
 *
 * The zone labels are written EST and PST year round because that is how every
 * PokeFinder post is worded; the times themselves are converted properly, so
 * they stay correct across the daylight saving change either way.
 */
export function headingFor(startsAt) {
  const et = startsAt.setZone('America/New_York');
  const pt = startsAt.setZone('America/Los_Angeles');
  return `Drawing Starts ${et.toFormat('LLLL')} ${ORDINAL(et.day)}\n${clockTime(et)} EST / ${clockTime(pt)} PST`;
}

export const templateFor = (count) => TEMPLATES[count] ?? null;

/**
 * Which picture a Walmart draw gets. `canva` is the template autofill it has
 * always had and stays the default. `premium` is the second showcase design
 * (src/showcase-premium.js), drawn here with no Canva call. It is only ever on
 * because WALMART_GRAPHIC_STYLE says so; unsetting it goes back.
 */
export const walmartGraphicStyle = (env = process.env) => (
  String(env.WALMART_GRAPHIC_STYLE ?? '').trim().toLowerCase() === 'premium' ? 'premium' : 'canva'
);

/**
 * The premium graphic for a Walmart draw, as bytes. Nothing is stored or sent.
 * The day and the opening time are the draw's own, and each product carries
 * its price, as the Canva layouts do.
 */
export async function premiumDrawGraphic({ items, startsAt, format = 'wide' }) {
  const et = startsAt.setZone('America/New_York');
  const pt = startsAt.setZone('America/Los_Angeles');
  const missing = items.find((item) => !item.buffer);
  if (missing) throw new Error(`${missing.pid} has no product photo, so the image cannot be built`);
  return buildPremiumShowcase(
    items.map((item) => ({ buffer: item.buffer, caption: item.priceDisplay || '' })),
    {
      retailer: 'Walmart',
      dayLabel: et.toFormat('LLL d'),
      subline: `Opens ${clockTime(et)} EST / ${clockTime(pt)} PST`,
      format,
    },
  );
}

/**
 * Build the draw image for a fired run and host it on this service.
 *
 * `items` carry the trimmed product photo as `buffer`. Each is padded to the
 * template's frame shape, uploaded, and autofilled into the layout; the export
 * is then pulled down and stored here, so the URL handed to Buffer later
 * belongs to this service and cannot expire.
 */
export async function buildDrawImage({ runId, drawDate, items: allItems, startsAt }) {
  if (walmartGraphicStyle() === 'premium') {
    // Drawn here: no template, no Canva design to record. Stored the same way,
    // so the address handed to Buffer later is this service's and cannot expire.
    const drawn = await premiumDrawGraphic({ items: allItems, startsAt });
    const sized = await fitBytes(drawn.buffer);
    const id = await storeImage(sized.buffer, { runId, kind: 'draw', mime: 'image/png' });
    const url = imageUrl(id);
    if (runId && url) await setRunImage(runId, url);
    // The same design in its other two frames, for the record of the run
    // (src/graphics.js). A frame that will not draw is left out.
    const frames = [{ format: 'wide', imageId: id, width: sized.width, height: sized.height }];
    for (const format of ['square', 'portrait']) {
      try {
        const frame = await fitBytes((await premiumDrawGraphic({ items: allItems, startsAt, format })).buffer);
        frames.push({
          format, width: frame.width, height: frame.height,
          imageId: await storeImage(frame.buffer, { runId, kind: 'draw', mime: 'image/png' }),
        });
      } catch (err) {
        console.warn(`walmart ${format} frame not drawn: ${err.message}`);
      }
    }
    await recordWalmartGraphics(runId, { frames, template: drawn.template, items: allItems });
    return {
      designId: null, imageId: id, url, bytes: sized.buffer.byteLength, editUrl: null, frames,
      // Past twelve the picture says how many more there are; every one is in the posts.
      omitted: allItems.slice(MAX_SHOWN), template: drawn.template,
    };
  }

  // More items than the largest template means the picture cannot show them
  // all. The posts still list every product; only the image drops the overflow,
  // and it drops from the end, which is the lowest priority category.
  const omitted = allItems.slice(MAX_ITEMS);
  const items = omitted.length ? allItems.slice(0, MAX_ITEMS) : allItems;

  const count = items.length;
  const designId = templateFor(count);
  if (!designId) {
    throw new Error(`no draw template for ${count} items (templates exist for 1 to ${MAX_ITEMS})`);
  }

  const aspect = SLOT_ASPECT[count] ?? 1;
  const data = { heading: { type: 'text', text: headingFor(startsAt) } };

  for (const [i, item] of items.entries()) {
    const slot = i + 1;
    if (!item.buffer) throw new Error(`${item.pid} has no product photo, so the image cannot be built`);
    const { buffer } = await prepareForSlot(item.buffer, aspect);
    const assetId = await uploadAsset(buffer, item.productName || item.rawTitle || `draw item ${slot}`);
    data[`product_${slot}_image`] = { type: 'image', asset_id: assetId };
    data[`price_${slot}`] = { type: 'text', text: item.priceDisplay };
  }

  const design = await autofillFromDesign({
    designId,
    title: `Upcoming Walmart Draws ${drawDate}`,
    data,
  });

  const urls = await exportDesign(design.id);
  if (!urls.length) throw new Error('Canva returned no export URL');

  const png = await downloadExport(urls[0]);
  const id = await storeImage(png, { runId, kind: 'draw', mime: 'image/png' });
  const url = imageUrl(id);

  // runId is null for a self test, which builds a real image through the real
  // path but has no run to attach it to.
  if (runId) {
    await setRunDesign(runId, design.id);
    if (url) await setRunImage(runId, url);
  }

  await recordWalmartGraphics(runId, { frames: [{ format: 'wide', imageId: id }], template: templateName('canva'), items });

  return {
    designId: design.id, imageId: id, url, bytes: png.byteLength,
    editUrl: design.urls?.edit_url, omitted,
  };
}

/** Every way a run's posts and the store name one item. */
export function postedNames(item) {
  const names = [];
  if (item?.postName) {
    const listed = drawListName(item.postName);
    names.push(listed, shortTypes(listed), shortTypes(String(item.postName)));
  }
  if (item?.productName) names.push(String(item.productName));
  if (item?.rawTitle) names.push(String(item.rawTitle));
  return names.filter(Boolean);
}

/** Records a Walmart run's pictures against the run. Never throws; a self test has no run. */
async function recordWalmartGraphics(runId, { frames, template, items }) {
  if (!runId) return 0;
  const shown = items.slice(0, MAX_SHOWN);
  return recordRunGraphics({
    source: 'walmart', runId, template, frames,
    lineup: shown.map((item) => String(item.postName ?? item.productName ?? item.name ?? item.pid)),
    lineupCount: items.length,
    items: items.map((item, index) => ({
      id: item.pid ?? null,
      name: String(item.postName ?? item.productName ?? item.name ?? item.pid),
      shown: index < MAX_SHOWN,
      // The same item as the posts word it ("10 Destined Rivals ETB") and as
      // Walmart titled it. The app's server only has the post's words, and
      // dropped this picture on 18 December 2026 because they differed.
      aliases: postedNames(item),
      // Walmart's own page and picture for the item, its price in this draw
      // and the kind of thing it is (see graphics.js).
      url: /^\d{5,15}$/.test(String(item.pid ?? '')) ? `https://www.walmart.com/ip/${item.pid}` : null,
      image: item.imageUrl ?? item.image ?? null,
      price: item.priceDisplay ?? null,
      category: categoryOf(item.classification),
    })),
  });
}
