import { createHash } from 'node:crypto';
/**
 * What was drawn for a run, kept so it can be used again.
 *
 * A run's picture used to exist as one address on its posts. The app shows a
 * drawing in three places with three shapes (a wide card in News, a square
 * tile on Home, a tall header on the drawing's page), and it needs to know
 * whether the picture still matches the drawing after the store adds an item.
 * So each run records every frame drawn for it, the design and version that
 * drew it, and the lineup it was drawn from.
 *
 * Nothing here is on the way of a post. Recording is tried after the picture
 * exists and a failure is logged and forgotten: the post has its picture
 * either way.
 *
 * The record is read by `GET /graphics/post/<discord message id>.json`
 * (src/server.js): public, read only, and it says nothing the posts and the
 * pictures themselves do not already say.
 */
import { replaceRunGraphics, runGraphics, runOfDiscordMessage, runItemDetails } from './db.js';
import { targetUrl } from './target.js';
import { imageUrl } from './server.js';

export const FRAMES = Object.freeze(['wide', 'square', 'portrait']);

/** The design a style draws with, as recorded. Premium carries its own version. */
export function templateName(style, premiumVersion = '') {
  if (style === 'premium') return premiumVersion || 'premium';
  if (style === 'showcase') return 'showcase-1';
  if (style === 'canva') return 'canva-1';
  return 'grid-1';
}

/**
 * One value for a run's lineup: the store and every item's id (its name when
 * it has none), in order of id so the order they were listed in does not
 * matter. Two runs with the same items share it; one swapped item changes it.
 */
export function lineupRevision(source, items) {
  const keys = (items || []).map((item) => (item.id ? `id:${item.id}` : `name:${String(item.name).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()}`)).sort();
  return createHash('sha256').update(JSON.stringify([String(source), keys])).digest('hex').slice(0, 32);
}

/**
 * The other names an item goes by in what was posted about the run (the list
 * line says "ETB" where the picture's record says "Elite Trainer Box"). A
 * reader that only has the post's words can then tell the item is the same
 * one. At most six, never the name itself. Not part of `lineupRevision`:
 * wording is not identity.
 */
function aliasesOf(item) {
  const name = String(item?.name ?? '').trim().toLowerCase();
  const seen = new Set([name]);
  const out = [];
  for (const raw of Array.isArray(item?.aliases) ? item.aliases : []) {
    const alias = String(raw ?? '').trim().slice(0, 200);
    if (!alias || seen.has(alias.toLowerCase())) continue;
    seen.add(alias.toLowerCase());
    out.push(alias);
    if (out.length >= 6) break;
  }
  return out.length ? { aliases: out } : {};
}

/** The app's own name for a kind of product, or null for one it has no name for. */
const CATEGORY = Object.freeze({ pokemon: 'pokemon-tcg', onepiece: 'one-piece', sports: 'sports-cards' });
export function categoryOf(classification) {
  return CATEGORY[String(classification ?? '').trim().toLowerCase()] ?? null;
}

const httpsOnly = (value) => {
  const text = String(value ?? '').trim();
  if (!text || text.length > 600) return null;
  try { return new URL(text).protocol === 'https:' ? text : null; } catch { return null; }
};

/**
 * What the store's own listing says about an item, for a reader that would
 * otherwise have to work it out from the words of a post: its page at the
 * store, its picture, its price in this draw, and the kind of thing it is.
 *
 * The app's server used to rebuild all of this from the Discord post, which
 * has a name and a link and nothing else, so a Target draw's items had no
 * pictures in the app (18 December 2026). The bot has had them all along.
 *
 * Every field is optional and left out when it is missing or not well formed.
 * None of it is part of `lineupRevision`, and nothing here changes a post.
 */
export function detailsOf(item) {
  const url = httpsOnly(item?.url);
  const image = httpsOnly(item?.image);
  const price = /^\$\d[\d,]{0,7}(?:\.\d{1,2})?$/.test(String(item?.price ?? '').trim()) ? String(item.price).trim() : null;
  const category = /^[a-z][a-z0-9-]{1,30}$/.test(String(item?.category ?? '')) ? String(item.category) : null;
  return { ...(url ? { url } : {}), ...(image ? { image } : {}), ...(price ? { price } : {}), ...(category ? { category } : {}) };
}

/**
 * Records a run's pictures. `frames` is [{ format, imageId, width, height }];
 * `lineup` the names shown, in order; `lineupCount` how many the run has.
 * Returns how many frames were recorded, or 0 when it could not be done.
 */
export async function recordRunGraphics({ source, runId, template, lineup = [], lineupCount = null, items = null, frames = [] }, { save = replaceRunGraphics, log = console.warn } = {}) {
  // With `items` the record holds the whole run: each item's store id, its
  // name, and whether the picture shows it. Without, the names shown, as before.
  const whole = Array.isArray(items) && items.length
    ? items.slice(0, 60).map((item) => ({
      id: item?.id == null || item.id === '' ? null : String(item.id).slice(0, 64),
      name: String(item?.name ?? '').slice(0, 200),
      shown: item?.shown !== false,
      ...aliasesOf(item),
      ...detailsOf(item),
    }))
    : null;
  const rows = frames
    .filter((frame) => frame && FRAMES.includes(frame.format) && frame.imageId)
    .map((frame) => ({
      format: frame.format, imageId: String(frame.imageId), width: frame.width ?? null, height: frame.height ?? null,
      template: String(template || 'unknown'),
      lineup: whole ?? lineup.map((name) => String(name)).slice(0, 60),
      lineupCount: Number.isInteger(lineupCount) ? lineupCount : (whole ?? lineup).length,
    }));
  if (!source || !runId || !rows.length) return 0;
  try {
    await save(source, runId, rows);
    return rows.length;
  } catch (err) {
    log(`drawing graphics not recorded for ${source} run ${runId}: ${err.message}`);
    return 0;
  }
}

/**
 * The record for the run a Discord message belongs to, or null when the
 * message is not one of ours or nothing was recorded for its run.
 */
/** The store's own page for an item, from the store's id for it. */
function storePage(source, id) {
  const text = String(id ?? '');
  if (source === 'target' && /^\d{6,12}$/.test(text)) return targetUrl(text);
  if (source === 'walmart' && /^\d{5,15}$/.test(text)) return `https://www.walmart.com/ip/${text}`;
  return null;
}

export async function manifestForMessage(messageId, { findRun = runOfDiscordMessage, list = runGraphics, urlFor = imageUrl, details = runItemDetails } = {}) {
  if (!/^\d{5,25}$/.test(String(messageId || ''))) return null;
  const run = await findRun(String(messageId));
  if (!run) return null;
  const rows = await list(run.source, run.runId);
  const formats = {};
  for (const row of rows) {
    const url = urlFor(row.image_id);
    if (!url || !FRAMES.includes(row.format)) continue;
    formats[row.format] = { url, width: row.width ?? null, height: row.height ?? null };
  }
  if (!Object.keys(formats).length) return null;
  const first = rows[0];
  const newest = rows.reduce((latest, row) => (new Date(row.created_at) > new Date(latest) ? row.created_at : latest), first.created_at);
  const recorded = Array.isArray(first.lineup) ? first.lineup : [];
  // A run recorded before each item's details were kept with it: they are
  // read from what the monitor stored for the run, by the store's id. Only
  // for an item the record already has: nothing is added to the lineup, so an
  // item kept out of the pictures and posts on purpose stays out.
  let stored = new Map();
  try {
    stored = new Map((await details(run.source, run.runId)).map((row) => [String(row.id), row]));
  } catch {
    stored = new Map();
  }
  const fromRun = (entry) => {
    const row = entry.id == null ? null : stored.get(String(entry.id));
    return detailsOf({
      url: storePage(run.source, entry.id), image: row?.image_url ?? null,
      price: row?.price_display ?? null, category: categoryOf(row?.classification),
    });
  };
  const items = recorded.every((entry) => entry && typeof entry === 'object') && recorded.length
    ? recorded.map((entry) => ({ id: entry.id ?? null, name: String(entry.name ?? ''), shown: entry.shown !== false, ...aliasesOf(entry), ...fromRun(entry), ...detailsOf(entry) }))
    : null;
  return {
    source: run.source,
    run: String(run.runId),
    template: first.template,
    // The names the picture shows, as an older reader expects.
    lineup: items ? items.filter((item) => item.shown).map((item) => item.name) : recorded.map(String),
    lineupCount: Number(first.lineup_count) || 0,
    // The whole run, and one value that changes when any item of it does.
    ...(items ? { items, revision: lineupRevision(run.source, items) } : {}),
    generatedAt: new Date(newest).toISOString(),
    formats,
  };
}
