import { DateTime } from 'luxon';
import { parsePrice, suggestName, isNowLive, resolveLink, NOT_CARDS, REPACKS } from './parse.js';

export const QUEUE_AUTHOR = 'Walmart Droplist';

// The late queue arrives through the restock monitor rather than the Droplist
// one, flagged in the title and in Type. Everything else from this author is
// an ordinary restock and must stay ignored.
export const POTENTIAL_AUTHOR = 'Walmart US V2';
export const POTENTIAL_PREFIX = /^\s*\[\s*potential\s+wm\s+droplist\s*\]\s*/i;

// Walmart's collectibles queue drops at 9PM Eastern on Wednesdays.
export const DROP_HOUR = 21;
export const DROP_WEEKDAY = 3; // luxon: Monday is 1

/**
 * The drop these items are queueing for.
 *
 * Queue embeds carry no date at all, unlike draw embeds, so it has to be
 * worked out. The next Wednesday 9PM Eastern that has not already passed:
 * embeds landing on Tuesday evening point at the following night, and embeds
 * landing after a Wednesday drop roll on to the week after.
 */
export function nextDropAt(now = DateTime.now()) {
  const et = now.setZone('America/New_York');
  let drop = et.set({ hour: DROP_HOUR, minute: 0, second: 0, millisecond: 0 });
  const ahead = (DROP_WEEKDAY - drop.weekday + 7) % 7;
  drop = drop.plus({ days: ahead });
  if (drop <= et) drop = drop.plus({ days: 7 });
  return drop;
}

/**
 * When Walmart's own queue page says the next drop starts.
 *
 * The page carries a banner: "Available online only – starting on Tuesday at
 * 9:00 PM ET". That is the store saying when, which the embeds never do. The
 * 29 December 2026 drop was a Tuesday; the Wednesday rule above would have
 * dated it a day late.
 *
 * Returns the next moment that weekday and time comes round, in Eastern time,
 * or null when the words are not there. Only a weekday and a clock time are
 * read: nothing is guessed from anything else on the page.
 */
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
export function scheduleFromPage(html, now = DateTime.now()) {
  const text = String(html ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;/gi, ' ').replace(/&[a-z]+;|&#\d+;/gi, ' ').replace(/\s+/g, ' ');
  const m = /\bstart(?:ing|s)\s+(?:on\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+at\s+(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?\s*(?:E[SD]?T|eastern)\b/i.exec(text);
  if (!m) return null;
  const weekday = WEEKDAYS.indexOf(m[1].toLowerCase()) + 1;
  let hour = Number(m[2]) % 12;
  if (m[4].toLowerCase() === 'p') hour += 12;
  const minute = Number(m[3] ?? 0);
  if (minute > 59) return null;
  const et = now.setZone('America/New_York');
  let drop = et.set({ hour, minute, second: 0, millisecond: 0 }).plus({ days: (weekday - et.weekday + 7) % 7 });
  // The banner stays up while that drop runs, so one that began within the
  // last few hours is still the drop it names, not next week's.
  if (drop <= et.minus({ hours: 3 })) drop = drop.plus({ days: 7 });
  return drop;
}

/**
 * The drop a queue item is for, and how that is known.
 *
 *   staff    someone confirmed the date by hand (`!queuedate`)
 *   page     Walmart's queue page states the day and time
 *   assumed  neither: the usual Wednesday at 9PM, and nobody said so
 *
 * `usual` says whether an assumed date at least fits the usual pattern, which
 * is an item appearing within about a day and a half of that Wednesday night.
 * An item that turns up on a Monday for "Wednesday" is more likely a drop on
 * another day, so that run is held for someone to confirm the date.
 */
export const USUAL_LEAD_HOURS = 36;
export function resolveDrop({ now = DateTime.now(), staff = null, page = null } = {}) {
  if (staff && staff > now.minus({ hours: 3 })) return { dropAt: staff, schedule: 'staff', usual: true };
  if (page) return { dropAt: page, schedule: 'page', usual: true };
  const dropAt = nextDropAt(now);
  return { dropAt, schedule: 'assumed', usual: dropAt.diff(now, 'hours').hours <= USUAL_LEAD_HOURS };
}

/** "12/29", "12/29 9pm", "Tuesday 9:00 PM", "tomorrow": a date HK gives by hand. */
export function parseStaffDrop(text, now = DateTime.now()) {
  const et = now.setZone('America/New_York');
  const said = String(text ?? '').trim().toLowerCase();
  const time = /(\d{1,2})(?::(\d{2}))?\s*([ap])\.?m\.?/.exec(said);
  let hour = DROP_HOUR;
  let minute = 0;
  if (time) {
    hour = Number(time[1]) % 12 + (time[3] === 'p' ? 12 : 0);
    minute = Number(time[2] ?? 0);
  }
  let day = null;
  const date = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(said);
  const named = WEEKDAYS.findIndex((name) => new RegExp(`\\b${name.slice(0, 3)}`).test(said));
  if (date) {
    const year = date[3] ? Number(date[3].length === 2 ? `20${date[3]}` : date[3]) : et.year;
    day = DateTime.fromObject({ year, month: Number(date[1]), day: Number(date[2]) }, { zone: 'America/New_York' });
    if (!date[3] && day.isValid && day < et.startOf('day').minus({ days: 1 })) day = day.plus({ years: 1 });
  } else if (/\btomorrow\b/.test(said)) day = et.plus({ days: 1 });
  else if (/\b(today|tonight)\b/.test(said)) day = et;
  else if (named >= 0) day = et.plus({ days: (named + 1 - et.weekday + 7) % 7 });
  if (!day || !day.isValid || minute > 59) return null;
  return day.set({ hour, minute, second: 0, millisecond: 0 });
}

// Upper Deck and College products never appear in PokeFinder content.
// Queue-only exclusions, on top of the shared repack list. REPACKS comes from
// the draw path so the two can never disagree about what is a repack: before
// this, a Mystery Power Box was dropped from a draw and published in a queue.
const EXCLUDE = [/\bupper\s*deck\b/i, /\bcollege\b/i, /\bncaa\b/i, ...REPACKS];

const GAMES = [
  ['pokemon', [/\bpok[eé]mon\b/i, /\bpokemon\b/i, /\bptcg\b/i]],
  ['mtg', [/\bmagic:?\s*the\s*gathering\b/i, /\bmtg\b/i]],
  ['onepiece', [/\bone\s*piece\b/i, /\boptcg\b/i]],
  ['sports', [
    /\btopps\b/i, /\bbowman\b/i, /\bpanini\b/i, /\bprizm\b/i, /\bdonruss\b/i,
    /\bmosaic\b/i, /\boptic\b/i, /\b(nfl|nba|mlb|nhl|wnba)\b/i,
    /\bfootball\b/i, /\bbasketball\b/i, /\bbaseball\b/i, /\bhockey\b/i,
    /\bsoccer\b/i, /\bformula\s*1\b/i, /\bf1\b/i, /\bsports?\s*cards?\b/i,
  ]],
];

/** The group ordering for every queue list and post. */
/**
 * Pokemon leads, then One Piece: it outranks Magic for this audience, so it is
 * named second wherever both appear. This order drives the summary line, the
 * product lists, the group headings and the grid together, so none of them can
 * rank the games differently from the others.
 */
export const GROUP_ORDER = ['pokemon', 'onepiece', 'mtg', 'sports', 'other'];

export const GROUP_LABEL = {
  pokemon: 'Pokemon',
  mtg: 'Magic: The Gathering',
  onepiece: 'One Piece',
  sports: 'Sports Cards',
  other: 'Other',
};

export function classifyQueue(title) {
  const t = title ?? '';
  if (EXCLUDE.some((re) => re.test(t))) return 'excluded';
  // Merchandise before games, or a Pokemon plush classifies as Pokemon. Shares
  // the draw path's list so the two can never disagree about what is a card.
  if (NOT_CARDS.some((re) => re.test(t))) return 'excluded';
  for (const [game, patterns] of GAMES) {
    if (patterns.some((re) => re.test(t))) return game;
  }
  return 'other';
}

/**
 * Turn one Droplist embed into a queue item.
 *
 * Returns null when the embed is not from the queue monitor. Unlike a draw
 * embed there is no time to parse, so the only things that can be missing are
 * the title, the PID and the price.
 */
/**
 * The Droplist monitor by name. Its name has been written "Walmart Droplist"
 * since the start, and a rename to "Walmart Drop List" or "Walmart Droplist
 * V2" should not make every queue item invisible.
 */
export const isQueueAuthor = (name) => /^walmart\s+drop\s*list\b/i.test(String(name ?? '').trim());

/** A price wherever the monitor put it. Null when it gave none. */
function priceOf(f) {
  for (const key of ['price', 'current price', 'predicted price / seller', 'predicted price', 'msrp']) {
    const raw = f[key];
    if (!raw || /^n\/?a$/i.test(raw)) continue;
    const m = /\$?\s*(\d[\d,]*(?:\.\d{1,2})?)/.exec(raw);
    if (m && Number(m[1].replace(/,/g, '')) > 0) return `$${Number(m[1].replace(/,/g, '')).toFixed(2)}`;
  }
  return null;
}

export function parseQueueEmbed(embed, { now = DateTime.now(), sheet = null, drop = null } = {}) {
  if (!isQueueAuthor(embed?.author?.name)) return null;

  const f = {};
  for (const field of embed?.fields ?? []) {
    if (field?.name) f[String(field.name).trim().toLowerCase()] = String(field.value ?? '').trim();
  }

  // Same as the draws: the monitor re-posts each item when the drop opens.
  // Those are announcements, not new queue items.
  if (isNowLive(f.type)) return null;

  const title = (embed?.title ?? '').trim();
  // The id from its field, else from the listing's own address.
  const pid = f.pid || f.sku || f['copyable pid'] || (/\/ip\/(?:[^/\s?#]*\/)?(\d{6,})/.exec(embed?.url ?? '') ?? [])[1];
  // A price is wanted but is not what makes it a queue item. The 28 December
  // 2026 embed for the Valentine's Box came without one and the whole item
  // was thrown away for it, so nothing was posted and nothing reached the
  // app. An item is a product and its id; it is written without a price when
  // the monitor gave none.
  const priceDisplay = priceOf(f);

  const missing = [];
  if (!title) missing.push('title');
  if (!String(pid ?? '').replace(/[^0-9]/g, '')) missing.push('PID');
  if (missing.length) return { error: `queue embed missing ${missing.join(', ')}`, title, pid };

  const resolved = drop ?? resolveDrop({ now });
  const dropAt = resolved.dropAt;

  return {
    schedule: resolved.schedule,
    usualSchedule: resolved.usual !== false,
    pid: String(pid).replace(/[^0-9]/g, ''),
    rawTitle: title,
    productName: suggestName(title),
    priceDisplay,
    priceCents: priceDisplay ? parsePrice(priceDisplay) : null,
    cartLimit: f['cart limit'] ?? null,
    seller: f.seller ?? null,
    imageUrl: embed?.thumbnail?.url ?? embed?.image?.url ?? null,
    sourceUrl: embed?.url ?? null,
    ...resolveLink({ sourceUrl: embed?.url ?? null, pid: String(pid).replace(/[^0-9]/g, ''), sheet }),
    classification: classifyQueue(title),
    dropAt,
    dropDate: dropAt.toISODate(),
  };
}

const isCollector = (i) => /\bcollector\b/i.test(i.rawTitle || i.productName || '');
const isToppsFamily = (i) => /\b(topps|bowman|chrome)\b/i.test(i.rawTitle || '');
const isBowmanOrChrome = (i) => /\b(bowman|chrome)\b/i.test(i.rawTitle || '');

const byPriceDesc = (a, b) => (b.priceCents ?? 0) - (a.priceCents ?? 0);

/**
 * Sort one group's items.
 *
 * Magic leads with its Collector products, then price descending. Sports cards
 * lead with Topps, and within Topps the Bowman and Chrome titles come first.
 * Everything else is simply most expensive first.
 */
export function sortGroup(game, items) {
  const list = [...items];
  if (game === 'mtg') {
    return list.sort((a, b) => (isCollector(b) - isCollector(a)) || byPriceDesc(a, b));
  }
  if (game === 'sports') {
    return list.sort((a, b) => (isToppsFamily(b) - isToppsFamily(a))
      || (isBowmanOrChrome(b) - isBowmanOrChrome(a))
      || byPriceDesc(a, b));
  }
  return list.sort(byPriceDesc);
}

/** Group the run's items and order both the groups and the items inside them. */
export function groupQueue(items) {
  const groups = [];
  for (const game of GROUP_ORDER) {
    const inGroup = items.filter((i) => i.classification === game);
    if (inGroup.length) groups.push({ game, label: GROUP_LABEL[game], items: sortGroup(game, inGroup) });
  }
  return groups;
}

/** Every postable item, in the order they appear in the lists and the grid. */
export const orderedQueueItems = (items) => groupQueue(items).flatMap((g) => g.items);

/** "24.99 USD / GT Collectibles and Toys" -> { cents, display, seller } */
export function parsePredicted(raw) {
  const text = String(raw ?? '');
  const m = /(\d[\d,]*)(?:\.(\d{1,2}))?\s*(?:usd|\$)?/i.exec(text);
  const slash = text.indexOf('/');
  const seller = slash >= 0 ? text.slice(slash + 1).trim() : null;
  if (!m) return { cents: null, display: null, seller };
  const cents = Number(m[1].replace(/,/g, '')) * 100 + Number((m[2] ?? '0').padEnd(2, '0'));
  return { cents, display: `$${(cents / 100).toFixed(2)}`, seller };
}

/**
 * The late Walmart queue, announced ten to twenty minutes before it opens.
 *
 * These come from the restock monitor, not the Droplist one, so the author
 * alone cannot identify them. They are marked both in the title and in Type,
 * and either is enough. The price sits in "Predicted Price / Seller" rather
 * than in Price, which reads N/A.
 */
export function parsePotentialQueueEmbed(embed, { now = DateTime.now(), sheet = null, drop = null } = {}) {
  if (embed?.author?.name?.trim() !== POTENTIAL_AUTHOR) return null;

  const f = {};
  for (const field of embed?.fields ?? []) {
    if (field?.name) f[String(field.name).trim().toLowerCase()] = String(field.value ?? '').trim();
  }

  const rawTitle = (embed?.title ?? '').trim();
  const flagged = POTENTIAL_PREFIX.test(rawTitle) || /potential\s+queue/i.test(f.type ?? '');
  if (!flagged) return null;              // an ordinary restock from the same monitor
  if (isNowLive(f.type)) return null;

  const pid = (f['copyable pid'] || f.pid || '').replace(/[^0-9]/g, '');
  const title = rawTitle.replace(POTENTIAL_PREFIX, '').trim();
  const predicted = parsePredicted(f['predicted price / seller']);

  const missing = [];
  if (!title) missing.push('title');
  if (!pid) missing.push('PID');
  if (missing.length) return { error: `potential queue embed missing ${missing.join(', ')}`, title, pid };

  // Minutes before a drop: the page's own word when there is one, else the
  // next 9PM Eastern, today when it has not passed. Never next Wednesday.
  const tonight = now.setZone('America/New_York').set({ hour: DROP_HOUR, minute: 0, second: 0, millisecond: 0 });
  const dropAt = drop?.schedule && drop.schedule !== 'assumed' ? drop.dropAt : (tonight > now ? tonight : nextDropAt(now));

  return {
    schedule: drop?.schedule && drop.schedule !== 'assumed' ? drop.schedule : 'assumed',
    pid,
    rawTitle: title,
    productName: suggestName(title),
    priceDisplay: predicted.display,
    priceCents: predicted.cents,
    seller: predicted.seller,
    sourceUrl: embed?.url ?? null,
    ...resolveLink({ sourceUrl: embed?.url ?? null, pid, sheet }),
    imageUrl: embed?.thumbnail?.url ?? embed?.image?.url ?? null,
    classification: classifyQueue(title),
    potential: true,
    dropAt,
    dropDate: dropAt.toISODate(),
  };
}
