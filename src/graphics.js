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
import { replaceRunGraphics, runGraphics, runOfDiscordMessage } from './db.js';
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
 * Records a run's pictures. `frames` is [{ format, imageId, width, height }];
 * `lineup` the names shown, in order; `lineupCount` how many the run has.
 * Returns how many frames were recorded, or 0 when it could not be done.
 */
export async function recordRunGraphics({ source, runId, template, lineup = [], lineupCount = null, frames = [] }, { save = replaceRunGraphics, log = console.warn } = {}) {
  const rows = frames
    .filter((frame) => frame && FRAMES.includes(frame.format) && frame.imageId)
    .map((frame) => ({
      format: frame.format, imageId: String(frame.imageId), width: frame.width ?? null, height: frame.height ?? null,
      template: String(template || 'unknown'),
      lineup: lineup.map((name) => String(name)).slice(0, 60),
      lineupCount: Number.isInteger(lineupCount) ? lineupCount : lineup.length,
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
export async function manifestForMessage(messageId, { findRun = runOfDiscordMessage, list = runGraphics, urlFor = imageUrl } = {}) {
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
  return {
    source: run.source,
    run: String(run.runId),
    template: first.template,
    lineup: Array.isArray(first.lineup) ? first.lineup : [],
    lineupCount: Number(first.lineup_count) || 0,
    generatedAt: new Date(newest).toISOString(),
    formats,
  };
}
