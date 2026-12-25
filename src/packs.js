/**
 * How many booster packs a product holds, so a Walmart draw list can say what
 * each pack costs: "30th Celebration ETB (9 packs for $79.99) = $8.89/pack".
 *
 * HK worked the 16 December 2026 draw out by hand and asked for every Walmart
 * draw list to be written this way from then on.
 *
 * Deliberately a short list of things that are true of the product TYPE
 * (an Elite Trainer Box holds nine packs, a Booster Bundle six) plus the few
 * set specific counts that were looked up for that draw. Anything not matched
 * returns null and the line is written the plain way, name and price: a
 * missing number is honest, a guessed one is a wrong price in a public post.
 *
 * Counts were taken from the publisher's product descriptions as carried by
 * retailers in December 2026. Add a rule when a new product type appears in a
 * draw; do not widen an existing rule to catch it.
 */

/**
 * How many of the product one listing holds: "Booster Bundle 2-Pack Bundle" is
 * two bundles, "Mini Tin 10-Count Display Box" ten tins. Read only from a
 * number that FOLLOWS the product, or a small one in front of it, because
 * "6 Pack Booster Bundle" is one bundle described by its contents.
 *
 * A number after the product can be its contents too. "Black Bolt Booster
 * Bundle 6 Pack" at $39.98 is one bundle of six packs, and the 24 December
 * 2026 draw list said 36 packs at $1.11 each. So when `own` (the packs one
 * unit holds) is given, "<product> <own> Pack" is one unit, unless the
 * listing goes on to say "Bundle" or counts units ("2 Count").
 */
const multiple = (t, product, own = null) => {
  const after = new RegExp(`(?:${product})\\s*,?\\s*(\\d+)\\s*-?\\s*(pack|pk|count|ct)\\b(\\s+bundle\\b)?`, 'i').exec(t);
  if (after) {
    const n = Number(after[1]);
    const packsWord = /^p/i.test(after[2]);
    if (own && n === own && packsWord && !after[3]) return 1;
    return n;
  }
  const before = new RegExp(`\\b([2-4])\\s*-?\\s*(?:pack|pk|count|ct)\\s+(?:${product})`, 'i').exec(t);
  return before ? Number(before[1]) : 1;
};

/** A pack count written into the title: "4PK TIN", "3-Pack Blister", "36ct Box". */
const written = (t) => {
  const m = /(\d+)\s*-?\s*(?:pack|pk|ct|count)\b/i.exec(t);
  return m ? Number(m[1]) : null;
};

const SET_SPECIFIC = [
  // [set, product, packs]
  [/30th (celebration|anniversary)/i, /ultra[\s-]*premium collection/i, 29],
  [/30th (celebration|anniversary)/i, /ditto premium collection/i, 8],
  [/30th (celebration|anniversary)/i, /figure collection/i, 5],
  [/30th (celebration|anniversary)/i, /binder collection/i, 5],
  [/30th (celebration|anniversary)/i, /poster collection/i, 3],
  [/ascended heroes/i, /\btin\b/i, 4],
];

/**
 * Products whose name alone says what they hold, whatever set line the
 * retailer files them under. Unova Heavy Hitters Premium Collection: six Black
 * Bolt and six White Flare packs, per the publisher's US contents list
 * (GameStop, ICv2, December 2026). The single set Costco and overseas version
 * holds six; Walmart US sells the twelve pack one.
 */
const PRODUCT_SPECIFIC = [
  [/unova heavy hitters/i, 12],
];

/**
 * Packs in one unit of the product, or null when it is not known.
 *
 * `raw` is the retailer's own title and `name` the post name. Both are read
 * because each loses something: the monitor sends "POKEMON 30TH ANNIVERSARY D7
 * 4PK TIN", which the naming step turns into a name with no pack count in it.
 */
export function packsIn({ rawTitle, postName, productName, classification, packs } = {}) {
  // Pokemon only. The counts here are Pokemon's: a One Piece booster box is
  // not 36 packs, and nothing below would know.
  if (classification && classification !== 'pokemon') return null;
  const raw = String(rawTitle ?? '');
  const t = `${raw} | ${postName ?? productName ?? ''}`;

  if (/booster\s+bundle/i.test(t)) return 6 * multiple(t, 'booster\\s+bundle', 6);
  if (/booster\s+(?:display\s+)?(?:\d+\s*ct\s+)?box/i.test(t)) return written(raw) ?? 36;
  if (/elite trainer box/i.test(t)) return /pok[eé]mon center/i.test(t) ? 11 : 9;

  // Two ex Boxes sold together, each holding four packs.
  if (/\bex box bundle\b/i.test(t)) return 8;
  if (/\bex box\b/i.test(t)) return 4;
  if (/tech sticker/i.test(t)) return 3;

  // A tin or blister that states its own pack count says more than its name
  // does: that listing is a four pack tin whatever the post calls it.
  if (/\b(tin|blister)\b/i.test(raw) && !/display|bundle/i.test(raw)) {
    const n = written(raw);
    if (n) return n;
  }
  // Several of them sold together: "4-Pack Tin, 2-Count Bundle" is two four
  // pack tins, eight packs (18 December 2026). The packs come from the
  // "pack" number and the tins from the "count" one, never the other way.
  if (/\b(tin|blister)s?\b/i.test(t) && /bundle/i.test(t) && !/display|booster\s+bundle/i.test(t)) {
    const each = /(\d+)\s*-?\s*(?:pack|pk)\b/i.exec(t);
    const count = /(\d+)\s*-?\s*(?:count|ct)\b/i.exec(t);
    if (each && count) return Number(each[1]) * Number(count[1]);
  }
  if (/mini tin/i.test(t)) return 2 * multiple(t, 'mini\\s+tins?');

  const hit = SET_SPECIFIC.find(([set, product]) => set.test(t) && product.test(t));
  if (hit) return hit[2];
  const named = PRODUCT_SPECIFIC.find(([product]) => product.test(t));
  if (named) return named[1];
  // Last: a count looked up for this exact product before it was posted
  // (pack-lookup.js), when none of the rules above knew it.
  return looked(packs);
}

const looked = (n) => (Number.isInteger(n) && n > 0 && n <= 60 ? n : null);

const cents = (item) => {
  if (Number.isFinite(item.priceCents) && item.priceCents > 0) return item.priceCents;
  const m = /\$?\s*([\d,]+)(?:\.(\d{1,2}))?/.exec(String(item.priceDisplay ?? ''));
  if (!m) return null;
  return Number(m[1].replace(/,/g, '')) * 100 + Number((m[2] ?? '0').padEnd(2, '0'));
};

/**
 * The least a pack can cost for the sum to be believed. Walmart's dearest
 * value per pack in a draw has been a little over $4 (a booster box); nothing
 * sealed is sold at under $3 a pack. A lower figure means the count is wrong,
 * and the line is written plain: a missing number is honest, a wrong one is a
 * wrong price in a public post.
 */
export const FLOOR_CENTS = 300;

/** Cents per pack as the rules work it out, or null. Not checked for sense. */
export function eachCents(item) {
  const packs = packsIn(item);
  const total = cents(item);
  return packs && total ? Math.round(total / packs) : null;
}

/** True when the rules give a price per pack too low to be real. */
export const implausible = (item) => {
  const each = eachCents(item);
  return each !== null && each < FLOOR_CENTS;
};

/**
 * "(9 packs for $79.99) = $8.89/pack", or null when the line stays plain.
 * Whole cents throughout, so $39.99 over six packs is $6.67 and never $6.66.
 */
export function perPack(item) {
  const each = eachCents(item);
  if (each === null || each < FLOOR_CENTS) return null;
  return `(${packsIn(item)} packs for ${item.priceDisplay}) = $${Math.floor(each / 100)}.${String(each % 100).padStart(2, '0')}/pack`;
}
