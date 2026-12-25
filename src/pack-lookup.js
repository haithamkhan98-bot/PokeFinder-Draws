import { packsIn, implausible } from './packs.js';
import { ask, jsonFrom } from './claude.js';

/**
 * Pack counts for products the rules in packs.js do not know, found before
 * the draw is posted.
 *
 * The 18 December 2026 draw went out with two of its four items unpriced per
 * pack: one ("4-Pack Tin, 2-Count Bundle") a rule now covers, the other
 * (Unova Heavy Hitters Premium Collection) a product nobody had added. HK
 * asked for the run to try harder before publishing an incomplete list.
 *
 * For each Pokemon item still without a count, Claude searches the web for
 * the product's contents and answers with the booster pack total and the page
 * it read it from. The answer is kept only when it is a whole number from 1 to
 * 60 with a source, and is remembered (pack_counts) so a listing is looked up
 * once. Anything else leaves the line plain: a missing number is honest, a
 * guessed one is a wrong price in a public post.
 *
 * Bounded: items are looked up together, and the whole step gives up after
 * `budgetMs` so a draw, which is a race, is never held long. What is still
 * missing is named in the run summary so HK sees it before the morning post.
 */

const PROMPT = `You find how many booster packs a sealed Pokemon TCG product contains.

You are given one retailer listing title and its price. Search the web for this exact product's contents (the publisher's or a major retailer's contents list).

Rules:
- Count booster packs only. Promo cards, coins, code cards, binders and sleeves are not packs.
- If the listing is several units sold together ("2-Count Bundle", "2 Pack"), multiply.
- Where the same product name exists in versions with different contents (for example a US version and an overseas or club store version), pick the one that matches this retailer and price, and say so.
- If you cannot find the contents for this exact product, answer null. Never estimate.

Answer with JSON only, as the last thing you write:
{"packs": 12, "source": "https://...", "note": "6 Black Bolt + 6 White Flare"}
or
{"packs": null, "source": null, "note": "why"}`;

const keyOf = (item) => String(item.rawTitle ?? item.productName ?? item.postName ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

const memory = new Map();

async function cached(key, db) {
  if (memory.has(key)) return memory.get(key);
  if (!db) return null;
  try {
    const { rows } = await db.query('SELECT packs, source FROM pack_counts WHERE title_key = $1', [key]);
    if (rows[0]) memory.set(key, rows[0]);
    return rows[0] ?? null;
  } catch {
    return null;
  }
}

async function remember(key, found, db) {
  memory.set(key, found);
  if (!db) return;
  try {
    await db.query(
      `INSERT INTO pack_counts (title_key, packs, source) VALUES ($1, $2, $3)
       ON CONFLICT (title_key) DO UPDATE SET packs = EXCLUDED.packs, source = EXCLUDED.source, found_at = now()`,
      [key, found.packs, found.source],
    );
  } catch { /* the memory copy is enough for this run */ }
}

/** One product: { packs, source } or null. */
export async function lookUpPacks(item, { askImpl = ask, timeoutMs = 40_000 } = {}) {
  const { body } = await askImpl({
    max_tokens: 1500,
    system: PROMPT,
    tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 4 }],
    messages: [{
      role: 'user',
      content: JSON.stringify({ title: item.rawTitle ?? item.productName, price: item.priceDisplay ?? null, retailer: item.retailer ?? 'Walmart' }),
    }],
  }, { timeoutMs });
  const answer = jsonFrom(body);
  const packs = Number(answer?.packs);
  const source = typeof answer?.source === 'string' && /^https:\/\//.test(answer.source) ? answer.source : null;
  if (!Number.isInteger(packs) || packs < 1 || packs > 60 || !source) return null;
  return { packs, source };
}

/**
 * The items with `packs` set wherever a count was found for one the rules did
 * not know. Returns { items, note, report }.
 */
export async function withPackCounts(items, {
  db = null, askImpl = ask, budgetMs = 45_000, env = process.env,
} = {}) {
  const pool = db ?? (env.DATABASE_URL ? (await import('./db.js')).pool : null);
  const needs = items.filter((i) => (!i.classification || i.classification === 'pokemon') && !packsIn(i));
  if (!needs.length) {
    const low = items.filter(implausible);
    return { items, note: low.length ? `PRICE PER PACK TOO LOW TO BE RIGHT, posted without it: ${low.map((i) => i.postName ?? i.rawTitle).join('; ')}` : null, report: [] };
  }

  const found = new Map();
  const report = [];
  const work = Promise.all(needs.map(async (item) => {
    const key = keyOf(item);
    const known = await cached(key, pool);
    if (known) { found.set(item, known); report.push({ item, ...known, from: 'saved' }); return; }
    if (!env.ANTHROPIC_API_KEY) { report.push({ item, packs: null, from: 'no API key' }); return; }
    try {
      const hit = await lookUpPacks(item, { askImpl, timeoutMs: budgetMs - 1000 });
      if (hit) {
        found.set(item, hit);
        await remember(key, hit, pool);
        report.push({ item, ...hit, from: 'web' });
      } else {
        report.push({ item, packs: null, from: 'not found' });
      }
    } catch (err) {
      report.push({ item, packs: null, from: `lookup failed: ${err.message.slice(0, 120)}` });
    }
  }));
  let timer = null;
  await Promise.race([work, new Promise((resolve) => { timer = setTimeout(resolve, budgetMs); })]);
  clearTimeout(timer);

  const out = items.map((i) => (found.has(i) ? { ...i, packs: found.get(i).packs, packsSource: found.get(i).source } : i));
  const missing = needs.filter((i) => !found.has(i));
  const odd = out.filter(implausible);
  const looked = report.filter((r) => r.packs).map((r) => `${r.item.postName ?? r.item.rawTitle}: ${r.packs} packs (${r.from}, ${r.source})`);
  const note = [
    looked.length ? `pack counts looked up: ${looked.join('; ')}` : null,
    missing.length ? `NO PACK COUNT, posted without price per pack: ${missing.map((i) => i.postName ?? i.rawTitle).join('; ')}` : null,
    odd.length ? `PRICE PER PACK TOO LOW TO BE RIGHT, posted without it: ${odd.map((i) => i.postName ?? i.rawTitle).join('; ')}` : null,
  ].filter(Boolean).join('. ') || null;
  return { items: out, note, report };
}
