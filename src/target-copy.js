import {
  orderedItems, orderedPokemon, orderedSets, joinEnglish, timeLabel, otherLabels, otherHeading,
  interestTier, shortDate,
} from './copy.js';
import { setFromTitle } from './naming.js';

const ET = 'America/New_York';

/**
 * Copy for Target raffles.
 *
 * Shaped differently from Walmart on purpose. A Walmart draw is announced
 * ahead of a known window, so its posts count down to a start. A Target draw
 * is already open when the monitor sees it, so the first post is "this is
 * live", and the later ones are "still open" and "nearly over".
 *
 * Every item also carries its own link, because Target has no catchall draw
 * page the way Walmart does: each listing is its own entry.
 */

const BOOKMARK = "Bookmark & Follow! We'll post every Target draw as soon as it goes live!";
const TAGS = '#Pokemon #ad';

/** Sets present, 30th Celebration first, as a readable phrase. */
export function setHeadline(items) {
  const sets = [...new Set(items.map((i) => i.set).filter(Boolean))];
  return sets.length ? joinEnglish(orderedSets(sets)) : 'Pokemon';
}

/**
 * Past this the product names stop reading as a headline and the tweet runs
 * out of room for the list, so the set names take over.
 */
export const HEADLINE_MAX = 120;
const HEADLINE_MAX_PRODUCTS = 3;

/**
 * The products themselves, as HK writes them by hand:
 * "30th Celebration Ultra-Premium Collection Day and Night and Ditto Premium
 * Collection".
 *
 * Variants sold as separate listings ("... - Day", "... - Night") fold into
 * one product with their variants joined, and the set name is said once
 * rather than in front of every product. Null when there are too many
 * products to name, or the result would be too long to lead a tweet.
 */
export function productHeadline(items) {
  const names = orderedItems(items).map((i) => ({
    name: String(i.postName ?? i.productName ?? i.rawTitle ?? '').trim(),
    set: i.set ?? null,
  }));
  if (!names.length || names.some((n) => !n.name)) return null;

  // Two ways a variant shows up: "Ultra-Premium Collection - Day" from the
  // naming step, and "Ultra Premium Collection Day" from the sheet. The
  // second only counts as a variant when another item shares everything but
  // the last word, so "Ditto Premium Collection" is not split into
  // "Ditto Premium" and "Collection".
  const lastWordBase = (n) => n.replace(/\s+\S+$/, '');
  const split = (n) => {
    const dash = n.match(/^(.*\S)\s*-\s+(.+)$/);
    if (dash) return { base: dash[1], variant: dash[2] };
    const base = lastWordBase(n);
    const shared = base !== n && names.filter((x) => lastWordBase(x.name) === base).length > 1;
    return shared ? { base, variant: n.slice(base.length).trim() } : { base: n, variant: null };
  };

  const groups = [];
  for (const { name, set } of names) {
    const { base, variant } = split(name);
    let g = groups.find((x) => x.base === base);
    if (!g) groups.push(g = { base, set, variants: [] });
    if (variant && !g.variants.includes(variant)) g.variants.push(variant);
  }
  if (!groups.length || groups.length > HEADLINE_MAX_PRODUCTS) return null;

  const said = new Set();
  const labels = groups.map((g) => {
    let label = g.base;
    if (g.set && said.has(g.set) && label.toLowerCase().startsWith(`${g.set.toLowerCase()} `)) {
      label = label.slice(g.set.length + 1);
    }
    if (g.set) said.add(g.set);
    return g.variants.length ? `${label} ${g.variants.join(' and ')}` : label;
  });
  const out = labels.join(' and ');
  return out.length > HEADLINE_MAX ? null : out;
}

/**
 * The products a title names, in list order, the way the Walmart draw titles
 * name their sets: "30th Celebration Binder & Mew Figure Collection, Unova
 * Heavy Hitters Premium Collection, Mega Forces Tins and One Piece TCG".
 *
 * - Day and Night style variants fold into one name ("Ultra-Premium
 *   Collection Day and Night").
 * - Products of one set say the set once, and a shared last word is said once
 *   ("Binder Collection" and "Mew Figure Collection" become "Binder & Mew
 *   Figure Collection").
 * - Several tins of one line become the plural ("Mega Forces Tins").
 * - The LOW_INTEREST products are left out of the title unless nothing else
 *   is in the draw. They stay in the list.
 * - One Piece is named as "One Piece TCG" after the Pokemon products; other
 *   games are not named, matching the Walmart titles.
 * - Past TITLE_MAX characters the trailing names give way to "More".
 */
export const TITLE_MAX = 170;

export function raffleTitleNames(items) {
  const poke = orderedItems(items).filter((i) => i.classification === 'pokemon' || !i.classification);
  const leading = poke.filter((i) => interestTier(i) < 2);
  const named = (leading.length ? leading : poke).map((i) => ({
    name: String(i.postName ?? i.productName ?? i.rawTitle ?? '').trim(),
    set: i.set ?? null,
  })).filter((n) => n.name);

  const lastWordBase = (n) => n.replace(/\s+\S+$/, '');
  const split = (n) => {
    const dash = n.match(/^(.*\S)\s*-\s+(.+)$/);
    if (dash) return { base: dash[1], variant: dash[2] };
    const base = lastWordBase(n);
    const shared = base !== n && named.filter((x) => lastWordBase(x.name) === base).length > 1;
    return shared ? { base, variant: n.slice(base.length).trim() } : { base: n, variant: null };
  };

  // Products, with their variants folded in.
  const products = [];
  for (const { name, set } of named) {
    const { base, variant } = split(name);
    let p = products.find((x) => x.base === base);
    if (!p) products.push(p = { base, set, variants: [] });
    if (variant && !p.variants.includes(variant)) p.variants.push(variant);
  }
  const productLabel = (p) => {
    if (/\btin$/i.test(p.base) && p.variants.length > 1) return `${p.base}s`;
    if (!p.variants.length) return p.base;
    // Day and Night trail the product, the way HK writes the UPCs. A
    // character goes in front of it: "Figure Collection - Mew" reads
    // "Mew Figure Collection", after the set name when there is one.
    if (/\btin$/i.test(p.base) || p.variants.every((v) => /^(day|night)$/i.test(v))) {
      return `${p.base} ${p.variants.join(' and ')}`;
    }
    const who = p.variants.join(' & ');
    const plural = p.variants.length > 1 && !/s$/i.test(p.base) ? 's' : '';
    if (p.set && p.base.toLowerCase().startsWith(`${p.set.toLowerCase()} `)) {
      return `${p.set} ${who} ${p.base.slice(p.set.length + 1)}${plural}`;
    }
    return `${who} ${p.base}${plural}`;
  };

  // Consecutive products of one set share the set name, said once.
  const groups = [];
  for (const p of products) {
    const label = productLabel(p);
    const prefix = p.set && label.toLowerCase().startsWith(`${p.set.toLowerCase()} `) ? p.set : null;
    const last = groups[groups.length - 1];
    if (prefix && last?.set === prefix) last.parts.push(label.slice(prefix.length + 1));
    else groups.push({ set: prefix, parts: [prefix ? label.slice(prefix.length + 1) : label] });
  }
  const groupLabel = (g) => {
    let parts = g.parts;
    if (parts.length > 1) {
      const lastWord = (t) => t.match(/(\S+)$/)?.[1] ?? '';
      const w = lastWord(parts[0]);
      if (w && parts.every((t) => lastWord(t) === w && t !== w)) {
        parts = parts.map((t, idx) => (idx === parts.length - 1 ? t : t.slice(0, -w.length).trim()));
      }
    }
    const joined = parts.join(' & ');
    return g.set ? `${g.set} ${joined}` : joined;
  };

  let labels = groups.map(groupLabel);
  const tail = otherLabels(items);
  const fits = (ls) => joinEnglish([...ls, ...tail]).length <= TITLE_MAX;
  if (!fits(labels)) {
    while (labels.length > 1 && !fits([...labels, 'More'])) labels = labels.slice(0, -1);
    labels = [...labels, 'More'];
  }
  const out = joinEnglish([...labels, ...tail]);
  return out || setHeadline(items);
}

/**
 * Tweet names.
 *
 * The tweets used to carry whatever name the naming step produced, which on a
 * bad day is Target's whole listing title: "Tading Card Game: 30th Celebration
 * Greninja ex Box" (Target's own typo), "One Piece Card Game: Vinsmoke
 * Sanji/Charlotte Pudding - Illustration Box IB-09". Seven of those is a wall
 * of text.
 *
 * So every name goes through one fixed pass on its way into a tweet, whether
 * the model named it, the local list did, or HK typed it. It is applied when
 * the tweet is written rather than when the item is stored, so the reminders
 * of a draw that is already open come out short as well.
 *
 * Tweets only. The member Discord posts and the Reddit posts keep the full
 * names: HK asked for this on the tweets, and those two have the room.
 */
const TWEET_SHORT = [
  // A leftover game prefix, misspelled or not: "Tading Card Game:".
  [/^(?:pok[eé]mon\s+)?(?:t\w+\s+card\s+games?|tcg)\s*[:—–-]\s*/i, ''],
  [/\b(ultra|super)[\s-]*premium\s+collection\b/gi, (_, w) => (w.toLowerCase() === 'ultra' ? 'UPC' : 'SPC')],
  [/\belite[\s-]*trainer[\s-]*box\b/gi, 'ETB'],
  // "CollectionSeries 2" and "Collection—Series 2" are both Target's.
  [/\s*[—–]\s*/g, ' '],
  [/([a-z])(Series\s*\d)/g, '$1 $2'],
  // Product lines HK writes shorter than the box does. After the repairs
  // above, so a mangled title still matches.
  [/\bFirst Partner Illustration Collection\b/gi, 'First Partner Collection'],
];

/** A set code: IB-09, OP-11, EB-02, PRB-01. */
const ONE_PIECE_CODE = /\b([A-Z]{2,3}-?\d{2})\b/;

/**
 * "One Piece Card Game: Vinsmoke Sanji/Charlotte Pudding - Illustration Box
 * IB-09" is "IB-09 Illustration Box" to anyone who collects it: the code names
 * the product, and the characters are on the picture. With no code the name is
 * kept. `bare` leaves "One Piece" off, for a line under a One Piece heading.
 */
function onePieceName(raw, { bare = false } = {}) {
  const name = raw.replace(/^one\s+piece(?:\s+(?:card\s+game|tcg))?\s*[:—–-]?\s*/i, '').trim();
  const parts = name.split(/\s+[-—–]\s+/).map((t) => t.trim()).filter(Boolean);
  const holder = parts.find((t) => ONE_PIECE_CODE.test(t));
  let out = name;
  if (holder) {
    const code = holder.match(ONE_PIECE_CODE)[1];
    const kind = holder.replace(ONE_PIECE_CODE, ' ').replace(/\s+/g, ' ').trim();
    out = kind ? `${code} ${kind}` : name;
  }
  return bare || !out ? out || raw : `One Piece ${out}`;
}

/** One item's name as a tweet writes it. */
export function tweetName(item, { bare = false } = {}) {
  const raw = String(item?.postName ?? item?.productName ?? item?.rawTitle ?? '').trim();
  if (item?.classification === 'onepiece') return onePieceName(raw, { bare });
  let t = raw;
  for (const [re, to] of TWEET_SHORT) t = t.replace(re, to);
  return t.replace(/\s+/g, ' ').trim() || raw;
}

const isPoke = (i) => i.classification === 'pokemon' || !i.classification;

/** The product shapes worth naming in a title when they belong to no set. */
const STANDOUT = /\b(?:UPC|SPC|ETB)\b|\bpremium\s+collection\b|\bbooster[\s-]*(?:box|display|bundle)\b/i;
const TWEET_TITLE_STANDOUTS = 2;
export const TWEET_TITLE_MAX = 90;

/**
 * What a tweet title names: the sets, the way the Walmart draw titles do, then
 * at most two standout products that belong to no set, then One Piece TCG.
 *
 * Sets alone would leave out the product most people came for whenever it has
 * no set of its own: a Charizard X ex UPC drawn beside two 30th Celebration
 * boxes would go unnamed. A standout is a new release, or one of the big
 * product shapes (UPC, SPC, a Premium Collection, a booster box, an ETB, a
 * booster bundle). The LOW_INTEREST products and the tins are never one.
 *
 * A draw with neither a set nor a standout names its first two products, so
 * the title always says something. A draw of one product names that product:
 * it is short, and "30th Celebration Draw" would say less than the list does.
 */
export function raffleTweetNames(items) {
  if ((items ?? []).length === 1 && isPoke(items[0])) return tweetName(items[0]) || setHeadline(items);
  const poke = orderedPokemon((items ?? []).filter(isPoke));
  const setOf = (i) => i.set ?? setFromTitle(i.postName ?? i.productName ?? i.rawTitle);
  const sets = orderedSets(poke.map(setOf).filter(Boolean));
  const loose = poke.filter((i) => !setOf(i));
  const uniq = (list) => [...new Set(list.map((i) => tweetName(i)).filter(Boolean))];

  let named = uniq(loose.filter((i) => interestTier(i) === 0 && (i.newRelease || STANDOUT.test(tweetName(i)))))
    .slice(0, TWEET_TITLE_STANDOUTS);
  let more = false;
  if (!sets.length && !named.length) {
    const all = uniq(poke);
    named = all.slice(0, TWEET_TITLE_STANDOUTS);
    more = all.length > named.length;
  }

  const tail = otherLabels(items ?? []);
  const label = () => joinEnglish([...sets, ...named, ...(more ? ['More'] : []), ...tail]);
  while (named.length && sets.length && label().length > TWEET_TITLE_MAX) named = named.slice(0, -1);
  return label() || setHeadline(items ?? []);
}

/**
 * The tweet's product list: one short name and its own link per line, Pokemon
 * first, then the other games under the heading the Walmart tweets use.
 */
export function raffleTweetLines(items) {
  const ordered = orderedItems(items ?? []);
  const poke = ordered.filter(isPoke);
  const others = ordered.filter((i) => !isPoke(i));
  const line = (i, opts) => `${tweetName(i, opts)} ${i.link}`;
  const top = poke.map((i) => line(i)).join('\n');
  if (!others.length) return top;
  const heading = otherHeading(others);
  const bare = /^One Piece/.test(heading);
  const tail = `${heading}\n${others.map((i) => line(i, { bare })).join('\n')}`;
  return top ? `${top}\n\n${tail}` : tail;
}

/** Dec 4, for a title. */
const titleDate = (closesAt) => closesAt.setZone(ET).toFormat('LLL d');

/** Product names when they fit, else the sets. */
export function raffleHeadline(items) {
  return productHeadline(items) ?? setHeadline(items);
}

/**
 * The deadline, as a clause for the opening line rather than a block of its
 * own.
 *
 * This is the whole reason the close time is collected by hand. A Target draw
 * runs for days, so unlike a Walmart draw the thing a reader needs is not when
 * it starts but when it stops, and it belongs in the first line where someone
 * scrolling past will see it.
 *
 * The date is stated as well as the clock. A draw that opens Monday and closes
 * Wednesday makes a bare time ambiguous.
 */
export function deadlineClause(closesAt) {
  if (!closesAt) return null;
  const et = closesAt.setZone('America/New_York');
  return `Entries Accepted by ${et.toFormat('LLLL d')} at ${timeLabel(closesAt)}!`;
}

/** Inside the final hour the date is noise: the reader is deciding right now. */
export function closingClause(closesAt) {
  return closesAt ? `Entries Close at ${timeLabel(closesAt)}!` : null;
}

/**
 * "Entries Accepted Until 12/4 at 11AM EST / 8AM PST!" for the announcement,
 * with the date in the short form the Walmart announcement uses.
 */
export function untilClause(closesAt) {
  if (!closesAt) return null;
  return `Entries Accepted Until ${shortDate(closesAt)} at ${timeLabel(closesAt)}!`;
}

/** One line per item: full name then its own entry link. The alert channel's list. */
export function raffleItemLines(items) {
  return orderedItems(items)
    .map((i) => `${i.postName ?? i.productName ?? i.rawTitle} ${i.link}`)
    .join('\n');
}

const body = (...blocks) => blocks.filter(Boolean).join('\n\n');

/**
 * 10PM Eastern on the evening before the close, or null when that is not a
 * sensible moment to say anything.
 *
 * The evening before rather than the morning after the draw opens: the
 * morning after can be days from the close, and the reminder that moves
 * people is the one that says "tomorrow". HK picked 10PM.
 *
 * Skipped when it lands within three hours of the announcement (a reminder
 * that soon repeats the post people just saw), or within two hours of the
 * close, since the closing post covers that stretch and two posts close
 * together read as one message sent twice.
 *
 * Exported so the ticker and the copy agree on when it is. Two separate
 * calculations would drift, and the symptom would be a reminder that is never
 * built or one built twice.
 */
export const NIGHT_HOUR = 22;
export function nightReminderAt(openedAt, closesAt) {
  if (!closesAt) return null;
  const night = closesAt.setZone(ET).minus({ days: 1 })
    .set({ hour: NIGHT_HOUR, minute: 0, second: 0, millisecond: 0 });
  if (openedAt && night < openedAt.plus({ hours: 3 })) return null;
  if (night >= closesAt.minus({ hours: 2 })) return null;
  return night;
}

/**
 * The three beats.
 *
 * `closesAt` is optional and comes from HK by command, because Target only
 * shows the window to a signed in account. Without it the announcement still
 * goes out; the two reminders are simply not scheduled, which is the right
 * failure: being late to announce costs more than missing a reminder.
 *
 * The night reminder is skipped when it would land too close to either the
 * announcement or the closing post (see nightReminderAt).
 *
 * `openedAt` is when the draw was announced. The ticker builds reminders days
 * later, and timing them from the tick rather than the announcement would
 * move them.
 */
export function buildRafflePosts({ items, now, closesAt = null, openedAt = now }) {
  const names = raffleTweetNames(items);
  const noun = items.length > 1 ? 'Draws' : 'Draw';
  const list = raffleTweetLines(items);
  const posts = [];

  posts.push({
    slot: 'live',
    dueAt: null,
    discord: true,
    text: body(
      [`💫 New Target ${names} ${noun} Live!`, untilClause(closesAt)].filter(Boolean).join(' '),
      list, BOOKMARK, TAGS,
    ),
  });

  if (!closesAt) return posts;

  const night = nightReminderAt(openedAt, closesAt);
  if (night) {
    posts.push({
      slot: 'night',
      dueAt: night,
      discord: false,
      text: body(
        `💫 Reminder: Target ${names} ${noun} ${noun === 'Draw' ? 'Closes' : 'Close'} Tomorrow at ${timeLabel(closesAt)}!`,
        list, BOOKMARK, TAGS,
      ),
    });
  }

  posts.push({
    slot: 'closing',
    dueAt: closesAt.minus({ hours: 1 }),
    discord: true,
    text: body(
      `💫 1 Hour Left to Enter the Target ${names} ${noun}! ${closingClause(closesAt)}`,
      list, TAGS,
    ),
  });

  return posts;
}

/**
 * The two member facing Discord posts for a Target raffle.
 *
 * Live and closing only, matching the `discord` flags on the beats above. The
 * night reminder is deliberately not one: members already got the
 * announcement and will get the hour warning, and a third ping on a draw they
 * have had a day to enter is what makes people mute a role.
 *
 * Close times are Discord timestamps rather than written-out clock times.
 * They render in each member's own timezone and count themselves down, so a
 * post written on Monday still reads correctly on Wednesday. Walmart's member
 * posts work the same way.
 *
 * Every item carries its own markdown link, because Target has no catchall
 * draw page: there is no single "Draw Link" footer to put at the bottom the
 * way the Walmart posts have.
 *
 * `role` must be the mention string `<@&id>`. Discord renders the literal text
 * "@PokeFinder+" without pinging anyone.
 */
/**
 * What happens if you win.
 *
 * On the member and Reddit posts but NOT the tweets: those are already near
 * the character limit with the deadline in the opening line, and the people
 * who need this are the ones deciding whether to enter rather than the ones
 * scrolling past.
 */
export const WINNERS_NOTE = 'Winners will have 24 hours to complete their purchase if selected!';

export function targetDiscordPosts({ items, now, closesAt, role = '@PokeFinder+' }) {
  if (!closesAt) return [];
  const names = raffleTitleNames(items);
  const ordered = orderedItems(items);
  const noun = ordered.length > 1 ? 'Draws' : 'Draw';
  const lines = ordered
    .map((i) => `- [${i.postName ?? i.productName ?? i.rawTitle}](${i.link})`)
    .join('\n');
  const close = Math.floor(closesAt.toSeconds());

  return [
    {
      slot: 'live',
      dueAt: now,
      text: [
        `# New Target ${noun} Live Until ${titleDate(closesAt)} at ${timeLabel(closesAt)}`,
        '',
        `**${names} ${noun}: <t:${close}:F> (<t:${close}:R>)** ${role}`,
        '',
        `**Items in These ${noun}:**`,
        lines,
        '',
        WINNERS_NOTE,
      ].join('\n'),
    },
    {
      slot: 'closing',
      dueAt: closesAt.minus({ hours: 1 }),
      text: [
        `# 1 Hour Left to Enter the Target ${noun}`,
        '',
        `**${names} ${noun} ${noun === 'Draw' ? 'Closes' : 'Close'} <t:${close}:R>** ${role}`,
        '',
        `**Items in These ${noun}:**`,
        lines,
        '',
        WINNERS_NOTE,
      ].join('\n'),
    },
  ];
}

/**
 * The member post for when Target raffle wins start landing, sent by
 * !targetwins. Lists the most recent draw's products, in the order its posts
 * used, each with its own link.
 */
export function targetWinsPost({ items, role = '@PokeFinder+', keepOrder = false }) {
  const lines = (keepOrder ? (items ?? []) : orderedItems(items ?? []))
    .map((i) => `- [${i.postName ?? i.productName ?? i.rawTitle}](${i.link})`);
  return [
    '# Target Raffle Wins Going Out!',
    '',
    `${role} Keep an eye on your emails, Target raffle wins are already starting to go out.`,
    ...(lines.length ? ['', ...lines] : []),
  ].join('\n');
}
