import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import {
  isRaffleEmbed, parseTargetRaffle, raffleLink, usableRaffleItems, readDrawingDate, isPastDraw,
} from '../src/target-raffle.js';
import {
  buildRafflePosts, raffleItemLines, deadlineClause, targetDiscordPosts, productHeadline, raffleHeadline,
} from '../src/target-copy.js';

const now = DateTime.fromISO('2026-11-09T11:00', { zone: 'America/New_York' });

const embed = (over = {}) => ({
  author: { name: 'Target Raffles' },
  title: 'Pokémon Trading Card Game: 30th Celebration Booster Bundle Box',
  url: 'https://howl.link/pnde1mqwzvksi',
  thumbnail: { url: 'https://target.scene7.com/x.jpeg' },
  fields: [
    { name: 'Price', value: 'N/A USD' },
    { name: 'Type', value: 'Restock' },
    { name: 'Tcin', value: '1011407490' },
    { name: 'Queue Status', value: '🟢' },
    { name: 'Raffle Status', value: '🟢' },
  ],
  ...over,
});

test('a raffle is told from a restock by the Raffle Status field, not Type', () => {
  assert.ok(isRaffleEmbed(embed()));
  // Type says Restock on a real raffle, so it cannot be the discriminator.
  assert.equal(embed().fields.find((f) => f.name === 'Type').value, 'Restock');
  // An ordinary restock carries no Raffle Status at all.
  const restock = embed({ fields: embed().fields.filter((f) => f.name !== 'Raffle Status') });
  assert.equal(isRaffleEmbed(restock), false);
  // Another monitor's embed is never a Target raffle.
  assert.equal(isRaffleEmbed(embed({ author: { name: 'Walmart Droplist' } })), false);
});

test('links: zephyr, bare target.com and missing all fall back to the slug form', () => {
  const plain = 'https://www.target.com/p/PokeFinder/A-1011407490';
  assert.deepEqual(raffleLink('https://howl.link/abc', '1011407490'),
    { link: 'https://howl.link/abc', affiliate: true });
  assert.deepEqual(raffleLink('https://howl.link/zephyr-xyz', '1011407490'),
    { link: plain, affiliate: false });
  // Target's own URL form is normalised to HK's slug form.
  assert.deepEqual(raffleLink('https://www.target.com/p/some-slug/-/A-1011407490', '1011407490'),
    { link: plain, affiliate: false });
  assert.deepEqual(raffleLink(null, '1011407490'), { link: plain, affiliate: false });
  assert.deepEqual(raffleLink('not a url', '1011407490'), { link: plain, affiliate: false });
});

test('parse pulls the tcin and keeps no price, since Target sends none', () => {
  const i = parseTargetRaffle(embed(), { now });
  assert.equal(i.tcin, '1011407490');
  assert.equal(i.link, 'https://howl.link/pnde1mqwzvksi');
  assert.equal(i.affiliate, true);
  assert.equal(i.priceDisplay, null);
  assert.equal(i.classification, 'pokemon');
  assert.equal(parseTargetRaffle(embed({ fields: [] }), { now }), null);
});

test('repacks are excluded here too', () => {
  const items = [embed(), embed({ title: 'Pokemon Mystery Power Box' })]
    .map((e) => parseTargetRaffle(e, { now }));
  assert.equal(usableRaffleItems(items).length, 1);
});

test('every item carries its own link, since Target has no catchall page', () => {
  const items = [
    { postName: 'A', link: 'https://howl.link/a' },
    { postName: 'B', link: 'https://www.target.com/p/PokeFinder/A-2' },
  ];
  assert.equal(raffleItemLines(items), 'A https://howl.link/a\nB https://www.target.com/p/PokeFinder/A-2');
});

test('with no close time, only the live post is built', () => {
  const posts = buildRafflePosts({ items: [{ postName: 'A', link: 'x' }], now });
  assert.deepEqual(posts.map((p) => p.slot), ['live']);
  assert.equal(posts[0].dueAt, null);
  assert.equal(posts[0].discord, true);
});

test('with a close time, all three fire and Discord gets live plus closing', () => {
  const closesAt = now.plus({ days: 3 });
  const posts = buildRafflePosts({ items: [{ postName: 'A', link: 'x' }], now, closesAt });
  assert.deepEqual(posts.map((p) => p.slot), ['live', 'night', 'closing']);
  assert.deepEqual(posts.map((p) => p.discord), [true, false, true]);
  // 10PM Eastern the evening before the close, not the morning after opening.
  assert.equal(posts[1].dueAt.toFormat('ccc HH:mm'), 'Wed 22:00');
  assert.equal(posts[2].dueAt.toISO(), closesAt.minus({ hours: 1 }).toISO());
});

test('the night reminder is skipped on a draw that closes the same day', () => {
  // Opens 11AM, closes 8PM: 10PM the night before is before it even opened.
  const posts = buildRafflePosts({
    items: [{ postName: 'A', link: 'x' }], now, closesAt: now.set({ hour: 20 }),
  });
  assert.deepEqual(posts.map((p) => p.slot), ['live', 'closing']);
});

test('the night reminder is skipped when it lands within three hours of the announcement', () => {
  // Announced 8PM, closes tomorrow 11AM: 10PM tonight would repeat the post.
  const evening = now.set({ hour: 20 });
  const posts = buildRafflePosts({
    items: [{ postName: 'A', link: 'x' }], now: evening, closesAt: evening.plus({ days: 1 }).set({ hour: 11 }),
  });
  assert.deepEqual(posts.map((p) => p.slot), ['live', 'closing']);
});

test('the night reminder is skipped when it lands within two hours of the close', () => {
  // Closes at midnight: 10PM the night before is two hours out, which is the
  // closing post's stretch (it goes at 11PM).
  const closesAt = now.plus({ days: 1 }).set({ hour: 0, minute: 0 });
  const posts = buildRafflePosts({ items: [{ postName: 'A', link: 'x' }], now, closesAt });
  assert.deepEqual(posts.map((p) => p.slot), ['live', 'closing']);
});

test('the night reminder is timed from the announcement, not from when it is built', () => {
  const closesAt = DateTime.fromISO('2026-11-19T11:00', { zone: 'America/New_York' });
  const openedAt = DateTime.fromISO('2026-11-18T13:00', { zone: 'America/New_York' });
  // The ticker builds it at 9:45PM; the 3 hour rule must look at 1PM.
  const posts = buildRafflePosts({
    items: [{ postName: 'A', link: 'x' }], now: openedAt.set({ hour: 21, minute: 45 }), openedAt, closesAt,
  });
  assert.equal(posts.find((p) => p.slot === 'night').dueAt.toFormat('LLL d HH:mm'), 'Nov 18 22:00');
});

test('the headline names the products, folding variants and saying the set once', () => {
  const items = [
    { set: '30th Celebration', postName: '30th Celebration Ultra-Premium Collection - Day', link: 'a' },
    { set: '30th Celebration', postName: '30th Celebration Ultra-Premium Collection - Night', link: 'b' },
    { set: '30th Celebration', postName: '30th Celebration Ditto Premium Collection', link: 'c' },
  ];
  assert.equal(
    productHeadline(items),
    '30th Celebration Ultra-Premium Collection Day and Night and Ditto Premium Collection',
  );
  assert.equal(raffleHeadline(items), productHeadline(items));
});

test('sheet style variants, with no dash, fold the same way', () => {
  const items = [
    { set: '30th Celebration', postName: '30th Celebration Ultra Premium Collection Day', link: 'a' },
    { set: '30th Celebration', postName: '30th Celebration Ultra Premium Collection Night', link: 'b' },
    { set: '30th Celebration', postName: '30th Celebration Ditto Premium Collection', link: 'c' },
  ];
  assert.equal(
    productHeadline(items),
    '30th Celebration Ultra Premium Collection Day and Night and Ditto Premium Collection',
  );
});

test('too many products, or too long a headline, falls back to the set names', () => {
  const many = ['A', 'B', 'C', 'D'].map((x) => ({ set: 'Mega Evolution', postName: `Mega Evolution ${x} Box`, link: x }));
  assert.equal(productHeadline(many), null);
  assert.equal(raffleHeadline(many), 'Mega Evolution');
  const long = [{ set: 'S', postName: 'X'.repeat(130), link: 'a' }];
  assert.equal(raffleHeadline(long), 'S');
});

// As runTargetRaffle has it: the parsed embed merged with the naming step's
// set and postName, which is what the copy actually receives.
const SAMPLE = [{
  ...parseTargetRaffle(embed(), { now }),
  set: '30th Celebration',
  postName: '30th Celebration Booster Bundle Box',
}];

test('every beat states the deadline, which is why the close time is collected', () => {
  // Target writes its copy in Central ("Enter by 10am CT"), so the posts have
  // to come out as 11AM Eastern.
  const closesAt = DateTime.fromISO('2026-11-11T10:00', { zone: 'America/Chicago' });
  const posts = buildRafflePosts({ items: SAMPLE, now, closesAt });

  assert.equal(posts.length, 3);
  // The deadline belongs in the opening line, where someone scrolling sees it.
  const first = (p) => p.text.split('\n')[0];
  assert.equal(
    first(posts[0]),
    '💫 New Target 30th Celebration Booster Bundle Box Draw Live! Entries Accepted Until 11/11 at 11AM EST / 8AM PST!',
  );
  assert.equal(first(posts[1]), '💫 Reminder: Target 30th Celebration Booster Bundle Box Draw Closes Tomorrow at 11AM EST / 8AM PST!');
  // Inside the final hour the date is noise.
  assert.equal(first(posts[2]), '💫 1 Hour Left to Enter the Target 30th Celebration Booster Bundle Box Draw! Entries Close at 11AM EST / 8AM PST!');
  for (const p of posts) assert.doesNotMatch(p.text, /⏰/, 'no separate deadline block');
});

test('without a close time the announcement still goes out, with no deadline line', () => {
  const posts = buildRafflePosts({ items: SAMPLE, now, closesAt: null });
  assert.deepEqual(posts.map((p) => p.slot), ['live']);
  assert.equal(posts[0].text.split('\n')[0], '💫 New Target 30th Celebration Booster Bundle Box Draw Live!');
  assert.doesNotMatch(posts[0].text, /Entries/, 'no dangling deadline clause');
});

test('the deadline crosses a DST boundary by zone rather than by offset', () => {
  // 2026 DST ends Nov 1. 10am Central must come out as 11AM Eastern either side.
  const before = deadlineClause(DateTime.fromISO('2026-10-28T10:00', { zone: 'America/Chicago' }));
  const after = deadlineClause(DateTime.fromISO('2026-11-11T10:00', { zone: 'America/Chicago' }));
  assert.match(before, /October 28 at 11AM EST \/ 8AM PST/);
  assert.match(after, /November 11 at 11AM EST \/ 8AM PST/);
  assert.equal(deadlineClause(null), null);
});

const closesAt = DateTime.fromISO('2026-11-11T10:00', { zone: 'America/Chicago' });

test('the member Discord posts are the live and closing beats only', () => {
  const posts = targetDiscordPosts({ items: SAMPLE, now, closesAt, role: '<@&123>' });
  assert.deepEqual(posts.map((p) => p.slot), ['live', 'closing']);
  // Not the night one: members got the announcement and will get the hour
  // warning, and a third ping is what makes people mute a role.
  assert.ok(!posts.some((p) => p.slot === 'night'));
});

test('the member posts use Discord timestamps rather than a written clock time', () => {
  const epoch = Math.floor(closesAt.toSeconds());
  const [live, closing] = targetDiscordPosts({ items: SAMPLE, now, closesAt, role: '<@&123>' });
  assert.match(live.text, new RegExp(`<t:${epoch}:F>`), 'renders in each member\'s own timezone');
  assert.match(live.text, new RegExp(`<t:${epoch}:R>`), 'and counts itself down');
  assert.match(closing.text, new RegExp(`<t:${epoch}:R>`));
  // The heading names the close the way the Walmart posts name the start; the
  // line members act on carries the timestamps.
  assert.equal(live.text.split('\n')[0], '# New Target Draw Live Until Nov 11 at 11AM EST / 8AM PST');
  assert.doesNotMatch(live.text.split('\n').slice(1).join('\n'), /11AM EST/, 'the body uses timestamps');
});

test('the member posts ping with the role ID, since the literal text does not', () => {
  const [live] = targetDiscordPosts({ items: SAMPLE, now, closesAt, role: '<@&123>' });
  assert.match(live.text, /<@&123>/);
});

test('the closing member post is due an hour before the close', () => {
  const [, closing] = targetDiscordPosts({ items: SAMPLE, now, closesAt });
  assert.equal(closing.dueAt.toMillis(), closesAt.minus({ hours: 1 }).toMillis());
});

test('every item carries its own link, because Target has no catchall page', () => {
  const [live] = targetDiscordPosts({ items: SAMPLE, now, closesAt });
  assert.match(live.text, /- \[30th Celebration Booster Bundle Box\]\(https:\/\/[^)]+\)/);
  assert.doesNotMatch(live.text, /Draw Link/, 'the Walmart footer has no Target equivalent');
});

test('with no close time there are no member posts', () => {
  // The whole post is built around the deadline countdown, so there is nothing
  // to say without one. The tweets still go out.
  assert.deepEqual(targetDiscordPosts({ items: SAMPLE, now, closesAt: null }), []);
});

test('both member Discord posts say what winning commits you to', () => {
  for (const p of targetDiscordPosts({ items: SAMPLE, now, closesAt, role: '<@&1>' })) {
    assert.match(p.text, /Winners will have 24 hours to complete their purchase if selected!$/);
  }
});

test('the tweets do not carry the winners note', () => {
  // They are already near the limit with the deadline in the opening line, and
  // the people who need it are deciding whether to enter, not scrolling past.
  for (const p of buildRafflePosts({ items: SAMPLE, now, closesAt })) {
    assert.doesNotMatch(p.text, /24 hours/);
  }
});

// The embed as the monitor sends it since Nov 18: Type "Drawing Open" and a
// Drawing Date field rendered from a Discord timestamp.
const drawing = (over = {}) => embed({
  title: 'Pokémon Trading Card Game: 30th Celebration Ultra-Premium Collection- Day',
  fields: [
    { name: 'Price', value: 'N/A USD' },
    { name: 'Type', value: 'Drawing Open' },
    { name: 'Tcin', value: '1012850570' },
    { name: 'Queue Status', value: '🟢' },
    { name: 'Raffle Status', value: '🟢' },
    { name: 'Drawing Date', value: '<t:1795104000:f>' },
  ],
  ...over,
});
const nov18 = DateTime.fromISO('2026-11-18T12:54', { zone: 'America/New_York' });

test('the close time comes off the embed, so the bookmarklet is not needed', () => {
  const i = parseTargetRaffle(drawing(), { now: nov18 });
  assert.ok(isRaffleEmbed(drawing()));
  assert.equal(i.closesAt.toISO(), '2026-11-19T11:00:00.000-05:00');
  assert.equal(i.type, 'Drawing Open');
  assert.equal(parseTargetRaffle(embed(), { now }).closesAt, null, 'an older embed has none');
});

test('the Drawing Date reads as a timestamp or as written text', () => {
  const want = '2026-11-19T11:00:00.000-05:00';
  assert.equal(readDrawingDate('<t:1795104000:F>').toISO(), want);
  assert.equal(readDrawingDate('<t:1795104000>').toISO(), want);
  assert.equal(readDrawingDate('November 19, 2026 11:00 AM').toISO(), want, 'Eastern when unzoned');
  assert.equal(readDrawingDate('November 19, 2026 10:00 AM CT').toISO(), want);
  assert.equal(readDrawingDate('`November 19, 2026 11:00 AM`').toISO(), want, 'inline code');
  assert.equal(readDrawingDate('soon'), null);
  assert.equal(readDrawingDate(null), null);
});

test('a draw already closed, or a closing notice, is not announced', () => {
  const open = parseTargetRaffle(drawing(), { now: nov18 });
  assert.equal(usableRaffleItems([open], { now: nov18 }).length, 1);
  assert.equal(usableRaffleItems([open], { now: open.closesAt.plus({ minutes: 1 }) }).length, 0);
  const closed = { ...open, type: 'Drawing Closed' };
  assert.equal(usableRaffleItems([closed], { now: nov18 }).length, 0);
});

test('a ping whose drawing date already passed is ignored, an undated or future one is not', () => {
  const dec4 = DateTime.fromISO('2026-12-04T12:18', { zone: 'America/New_York' });
  const stale = parseTargetRaffle(drawing(), { now: dec4 }); // closed Nov 19 11AM
  assert.equal(isPastDraw(stale, { now: dec4 }), true);
  assert.equal(usableRaffleItems([stale], { now: dec4 }).length, 0);
  const future = parseTargetRaffle(drawing({ fields: drawing().fields.map((f) => (f.name === 'Drawing Date'
    ? { ...f, value: '<t:1796572800:f>' } : f)) }), { now: dec4 }); // Dec 6 11AM
  assert.equal(isPastDraw(future, { now: dec4 }), false);
  assert.equal(isPastDraw({ closesAt: null }, { now: dec4 }), false, 'undated is left to the usual close time paths');
  assert.equal(isPastDraw(stale, { now: stale.closesAt }), true, 'closing this minute counts as passed');
});

test('a written drawing date with a weekday, "at" or an ISO offset still reads, so a past one is caught', () => {
  const want = '2026-12-02T11:00:00.000-05:00';
  assert.equal(readDrawingDate('Wednesday, December 2, 2026 11:00 AM').toISO(), want);
  assert.equal(readDrawingDate('Dec 2, 2026 at 11:00 AM').toISO(), want);
  assert.equal(readDrawingDate('Wed, Dec 2, 2026 at 11:00 AM EST').toISO(), want);
  assert.equal(readDrawingDate('2026-12-02T16:00:00Z').toISO(), want);
  assert.equal(readDrawingDate('12/02/2026 11:00 AM').toISO(), want);
});

test('the monitor\'s "Collection- Day" titles fold like any other variant', () => {
  const items = [
    { set: '30th Celebration', postName: '30th Celebration Ultra-Premium Collection- Day', link: 'a' },
    { set: '30th Celebration', postName: '30th Celebration Ultra-Premium Collection- Night', link: 'b' },
  ];
  assert.equal(productHeadline(items), '30th Celebration Ultra-Premium Collection Day and Night');
});

// The draw of December 10, as the monitor and the old cleaner delivered it:
// Target's own typo in the first title, a missing space in the fifth, and the
// One Piece listings at full length.
const DEC10 = [
  { postName: 'Tading Card Game: 30th Celebration Greninja ex Box', set: '30th Celebration', classification: 'pokemon', link: 'https://l/1' },
  { postName: '30th Celebration Knock Out Collection', set: '30th Celebration', classification: 'pokemon', link: 'https://l/2' },
  { postName: 'Charizard X ex Ultra-Premium Collection', set: null, classification: 'pokemon', link: 'https://l/3' },
  { postName: 'Charizard ex Special Collection', set: null, classification: 'pokemon', link: 'https://l/4' },
  { postName: 'First Partner Illustration CollectionSeries 2', set: null, classification: 'pokemon', link: 'https://l/5' },
  { postName: 'One Piece Card Game: Vinsmoke Sanji/Charlotte Pudding - Illustration Box IB-09', set: null, classification: 'onepiece', link: 'https://l/6' },
  { postName: 'One Piece Card Game - Shanks/Benn.Beckman - Illustration Box IB-10', set: null, classification: 'onepiece', link: 'https://l/7' },
];

test('a tweet names the sets and a standout, and lists the products by their short names', async () => {
  const closesAt = DateTime.fromISO('2026-12-11T11:00', { zone: 'America/New_York' });
  const opened = DateTime.fromISO('2026-12-10T11:55', { zone: 'America/New_York' });
  const posts = buildRafflePosts({ items: DEC10, now: opened, closesAt });
  assert.equal(posts[0].text, [
    '💫 New Target 30th Celebration, Charizard X ex UPC and One Piece TCG Draws Live! Entries Accepted Until 12/11 at 11AM EST / 8AM PST!',
    '',
    '30th Celebration Greninja ex Box https://l/1',
    '30th Celebration Knock Out Collection https://l/2',
    'Charizard X ex UPC https://l/3',
    'Charizard ex Special Collection https://l/4',
    'First Partner Collection Series 2 https://l/5',
    '',
    'One Piece TCG Draws',
    'IB-09 Illustration Box https://l/6',
    'IB-10 Illustration Box https://l/7',
    '',
    "Bookmark & Follow! We'll post every Target draw as soon as it goes live!",
    '',
    '#Pokemon #ad',
  ].join('\n'));
  assert.equal(posts[1].text.split('\n')[0],
    '💫 Reminder: Target 30th Celebration, Charizard X ex UPC and One Piece TCG Draws Close Tomorrow at 11AM EST / 8AM PST!');
  assert.equal(posts[2].text.split('\n')[0],
    '💫 1 Hour Left to Enter the Target 30th Celebration, Charizard X ex UPC and One Piece TCG Draws! Entries Close at 11AM EST / 8AM PST!');
  for (const p of posts) assert.doesNotMatch(p.text, /Tading|Card Game|CollectionSeries|Ultra-Premium|Sanji/);

});

test('the member Discord posts name and list the draw the way the tweets do', async () => {
  const closesAt = DateTime.fromISO('2026-12-11T11:00', { zone: 'America/New_York' });
  const opened = DateTime.fromISO('2026-12-10T11:55', { zone: 'America/New_York' });
  const epoch = Math.floor(closesAt.toSeconds());
  const [live, closing] = targetDiscordPosts({ items: DEC10, now: opened, closesAt, role: '<@&1>' });
  assert.equal(live.text, [
    '# New Target Draws Live Until Dec 11 at 11AM EST / 8AM PST',
    '',
    `**30th Celebration, Charizard X ex UPC and One Piece TCG Draws: <t:${epoch}:F> (<t:${epoch}:R>)** <@&1>`,
    '',
    '**Items in These Draws:**',
    '- [30th Celebration Greninja ex Box](https://l/1)',
    '- [30th Celebration Knock Out Collection](https://l/2)',
    '- [Charizard X ex UPC](https://l/3)',
    '- [Charizard ex Special Collection](https://l/4)',
    '- [First Partner Collection Series 2](https://l/5)',
    '',
    'One Piece TCG Draws',
    '- [IB-09 Illustration Box](https://l/6)',
    '- [IB-10 Illustration Box](https://l/7)',
    '',
    'Winners will have 24 hours to complete their purchase if selected!',
  ].join('\n'));
  assert.equal(closing.text.split('\n')[2],
    `**30th Celebration, Charizard X ex UPC and One Piece TCG Draws Close <t:${epoch}:R>** <@&1>`);
  assert.doesNotMatch(closing.text, /Tading|Card Game|CollectionSeries|Ultra-Premium|Sanji/);

  // The wins post and the Reddit posts carry the same names.
  const { targetWinsPost } = await import('../src/target-copy.js');
  assert.match(targetWinsPost({ items: DEC10 }), /- \[Charizard X ex UPC\]\(https:\/\/l\/3\)\n/);
  const { targetRedditPosts } = await import('../src/reddit-copy.js');
  const [post] = targetRedditPosts({ items: DEC10, now: opened, closesAt });
  assert.equal(post.title,
    'New Target 30th Celebration, Charizard X ex UPC and One Piece TCG Draws Live, Entries Accepted Until December 11 at 11AM EST / 8AM PST');
  assert.match(post.body, /\* \[One Piece IB-09 Illustration Box\]\(https:\/\/l\/6\)/);
  assert.doesNotMatch(post.body, /Tading|CollectionSeries|Ultra-Premium|Sanji/);
});

test('tweet names: the fixed pass', async () => {
  const { shortName } = await import('../src/target-copy.js');
  const n = (postName, classification = 'pokemon', opts) => shortName({ postName, classification }, opts);
  assert.equal(n('30th Celebration Ultra-Premium Collection - Night'), '30th Celebration UPC - Night');
  assert.equal(n('30th Celebration Ultra Premium Collection Day'), '30th Celebration UPC Day');
  assert.equal(n('Prismatic Evolutions Super-Premium Collection'), 'Prismatic Evolutions SPC');
  assert.equal(n('Delta Reign Elite Trainer Box'), 'Delta Reign ETB');
  assert.equal(n('Trading Card Game: Ascended Heroes Booster Bundle'), 'Ascended Heroes Booster Bundle');
  assert.equal(n('First Partner Illustration Collection—Series 2'), 'First Partner Collection Series 2');
  // A name that needs nothing is left alone.
  assert.equal(n("Cynthia's Garchomp ex Premium Collection"), "Cynthia's Garchomp ex Premium Collection");
  assert.equal(n('Mega Forces Tin - Darkrai ex'), 'Mega Forces Tin - Darkrai ex');
  // One Piece: the code and the kind when there is a code, the name when not.
  assert.equal(n('One Piece OP-11 Booster Box', 'onepiece'), 'One Piece OP-11 Booster Box');
  assert.equal(n('One Piece OP-11 Booster Box', 'onepiece', { bare: true }), 'OP-11 Booster Box');
  assert.equal(n('One Piece Heroines Gift Collection', 'onepiece', { bare: true }), 'Heroines Gift Collection');
  // Another game keeps its own name.
  assert.equal(n('2026 Topps Chrome Baseball Hobby Box', 'sports'), '2026 Topps Chrome Baseball Hobby Box');
});

test('tweet titles: sets first, at most two standouts, never the low interest products', async () => {
  const { raffleNames, raffleTweetLines, TITLE_MAX } = await import('../src/target-copy.js');
  const m = (postName, set = null, classification = 'pokemon', extra = {}) => ({ postName, set, classification, link: 'x', ...extra });
  assert.equal(raffleNames([
    m('30th Celebration Binder Collection', '30th Celebration'),
    m("Cynthia's Garchomp ex Premium Collection"),
    m("Iono's Bellibolt ex Premium Collection"),
    m('Mega Forces Tin - Darkrai ex'),
    m('30th Celebration Figure Collection - Mew', '30th Celebration'),
    m('One Piece Heroines Gift Collection', null, 'onepiece'),
    m('Unova Heavy Hitters Premium Collection'),
  ]), '30th Celebration, Unova Heavy Hitters Premium Collection and One Piece TCG');
  // Every set is named once, 30th Celebration first, whatever the products are.
  assert.equal(raffleNames([
    m('Ascended Heroes Elite Trainer Box', 'Ascended Heroes'),
    m('30th Celebration Ultra-Premium Collection - Day', '30th Celebration'),
    m('30th Celebration Ultra-Premium Collection - Night', '30th Celebration'),
  ]), '30th Celebration and Ascended Heroes');
  // A new release with no set is a standout whatever its shape; a third is not named.
  assert.equal(raffleNames([
    m('Charizard ex Special Collection', null, 'pokemon', { newRelease: true }),
    m('Charizard X ex Ultra-Premium Collection'),
    m('Mega Lucario ex Premium Collection'),
    m('30th Celebration Knock Out Collection', '30th Celebration'),
  ]), '30th Celebration, Charizard ex Special Collection and Charizard X ex UPC');
  // Neither a set nor a standout: the first two products, then More.
  assert.equal(raffleNames([
    m('Charizard ex Special Collection'), m('First Partner Illustration Collection Series 2'), m('Mega Forces Tin - Darkrai ex'),
  ]), 'Charizard ex Special Collection, First Partner Collection Series 2 and More');
  // One product is named outright.
  assert.equal(raffleNames([m('30th Celebration Elite Trainer Box', '30th Celebration')]), '30th Celebration ETB');
  // A standout too long to fit gives way; the sets never do.
  const long = raffleNames([
    m('30th Celebration Knock Out Collection', '30th Celebration'),
    m(`${'Extraordinarily Long Name '.repeat(4)}Premium Collection`),
  ]);
  assert.equal(long, '30th Celebration');
  assert.ok(long.length <= TITLE_MAX);
  // Sports cards get their own heading and keep their names.
  assert.equal(raffleTweetLines([
    m('30th Celebration Elite Trainer Box', '30th Celebration'),
    m('2026 Topps Chrome Baseball Hobby Box', null, 'sports'),
  ]), '30th Celebration ETB x\n\nSports Card Draws\n2026 Topps Chrome Baseball Hobby Box x');
});
