// Brief 27, part E: a queue item is a product and its id, the drop's day is
// what Walmart's page or HK says before it is "the usual Wednesday", and a
// saved run reaches the app whatever else fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import {
  parseQueueEmbed, parsePotentialQueueEmbed, nextDropAt, scheduleFromPage, resolveDrop, parseStaffDrop, isQueueAuthor,
} from '../src/queue.js';
import { queueRunsBody } from '../src/app-items.js';
import { Batcher } from '../src/batcher.js';

const et = (iso) => DateTime.fromISO(iso, { zone: 'America/New_York' });
// Monday 28 December 2026, 8:09 PM Eastern: when the Valentine's Box embed arrived.
const SEEN = et('2026-12-28T20:09:00');
const BANNER = '<div><h2>Check out our upcoming drops</h2><p>Available online only &ndash; starting on Tuesday at 9:00 PM ET</p></div>';
const valentine = (fields) => ({
  author: { name: 'Walmart Droplist' }, title: "Pokémon Trading Card Game: Valentine's Box",
  url: 'https://www.walmart.com/ip/PokeFinder/19876543210', thumbnail: { url: 'https://i5.walmartimages.com/asr/box.jpeg' },
  fields,
});

test('28 December: an embed with no Price is still a queue item', () => {
  // As it arrived: a PID and a type, no Price. It used to be thrown away
  // whole ("queue embed missing Price") and nothing was posted or saved.
  const item = parseQueueEmbed(valentine([{ name: 'PID', value: '19876543210' }, { name: 'Type', value: 'Queue' }]), { now: SEEN });
  assert.equal(item.error, undefined);
  assert.deepEqual([item.pid, item.priceDisplay, item.priceCents, item.classification], ['19876543210', null, null, 'pokemon']);
  assert.equal(item.productName, "Valentine's Box");
  // A price in another field, or written "N/A", is read for what it is.
  assert.equal(parseQueueEmbed(valentine([{ name: 'PID', value: '19876543210' }, { name: 'Price', value: 'N/A' }, { name: 'Predicted Price / Seller', value: '15.97 USD / Walmart.com' }]), { now: SEEN }).priceDisplay, '$15.97');
  assert.equal(parseQueueEmbed(valentine([{ name: 'SKU', value: '19876543210' }, { name: 'Price', value: '$15.97' }]), { now: SEEN }).priceCents, 1597);
  // No PID field: the id in the listing's own address.
  assert.equal(parseQueueEmbed(valentine([{ name: 'Price', value: '$15.97' }]), { now: SEEN }).pid, '19876543210');
  // What still makes it unusable: no title, or no id anywhere.
  assert.match(parseQueueEmbed({ ...valentine([]), url: null }, { now: SEEN }).error, /missing PID/);
  assert.match(parseQueueEmbed({ ...valentine([{ name: 'PID', value: '1' }]), title: '' }, { now: SEEN }).error, /missing title/);
  // Not this monitor's: not a queue item at all.
  assert.equal(parseQueueEmbed({ ...valentine([]), author: { name: 'Walmart US V2' } }, { now: SEEN }), null);
  // The monitor renamed a little is still the monitor; a restock monitor is not.
  for (const name of ['Walmart Droplist', 'walmart droplist', 'Walmart Drop List', 'Walmart Droplist V2', ' Walmart Droplist ']) assert.equal(isQueueAuthor(name), true, name);
  for (const name of ['Walmart US V2', 'Walmart Draws', 'Target Raffles', '', null]) assert.equal(isQueueAuthor(name), false, String(name));
  // The same item re-posted as the drop opens is an announcement, as before.
  assert.equal(parseQueueEmbed(valentine([{ name: 'PID', value: '19876543210' }, { name: 'Type', value: 'Queue Now Live' }]), { now: SEEN }), null);
});

test('the day of the drop is what the page says, then what HK says, and only then the usual Wednesday', () => {
  // Walmart's own banner: Tuesday the 29th. The Wednesday rule said the 30th.
  assert.equal(scheduleFromPage(BANNER, SEEN).toISO(), et('2026-12-29T21:00:00').toISO());
  assert.equal(nextDropAt(SEEN).toISODate(), '2026-12-30');
  const fromPage = resolveDrop({ now: SEEN, page: scheduleFromPage(BANNER, SEEN) });
  assert.deepEqual([fromPage.schedule, fromPage.dropAt.toISODate(), fromPage.usual], ['page', '2026-12-29', true]);
  const item = parseQueueEmbed(valentine([{ name: 'PID', value: '19876543210' }]), { now: SEEN, drop: fromPage });
  assert.deepEqual([item.dropDate, item.schedule, item.dropAt.hour], ['2026-12-29', 'page', 21]);
  // Other wordings of the banner, and other days and times.
  assert.equal(scheduleFromPage('Starts Thursday at 9 PM EST', et('2026-11-10T12:00:00')).toISO(), et('2026-11-12T21:00:00').toISO());
  assert.equal(scheduleFromPage('starting on Wednesday at 8:30 p.m. ET', et('2026-12-28T12:00:00')).toISO(), et('2026-12-30T20:30:00').toISO());
  assert.equal(scheduleFromPage('starting on Wednesday at 9:00 PM EDT', et('2026-07-06T12:00:00')).toISO(), et('2026-07-08T21:00:00').toISO());
  // While that drop runs the banner still names it; a day later it names next week's.
  assert.equal(scheduleFromPage(BANNER, et('2026-12-29T21:40:00')).toISODate(), '2026-12-29');
  assert.equal(scheduleFromPage(BANNER, et('2026-12-30T09:00:00')).toISODate(), '2027-01-05');
  // Nothing about a start on the page: nothing is made of it.
  for (const html of ['', null, '<p>Explore what is next in the queue.</p>', 'starting on Tuesday', 'opens at 9:00 PM ET']) assert.equal(scheduleFromPage(html, SEEN), null);

  // No page and nobody's word: the usual Wednesday, said to be assumed. An
  // item seen on Tuesday evening fits it; one seen on Monday does not.
  const tuesday = resolveDrop({ now: et('2026-12-22T20:00:00') });
  assert.deepEqual([tuesday.schedule, tuesday.dropAt.toISODate(), tuesday.usual], ['assumed', '2026-12-23', true]);
  const monday = resolveDrop({ now: SEEN });
  assert.deepEqual([monday.schedule, monday.dropAt.toISODate(), monday.usual], ['assumed', '2026-12-30', false]);
  assert.equal(parseQueueEmbed(valentine([{ name: 'PID', value: '19876543210' }]), { now: SEEN }).usualSchedule, false);
  // A date confirmed by hand wins over both, until that drop has passed.
  const said = parseStaffDrop('12/29', SEEN);
  assert.equal(said.toISO(), et('2026-12-29T21:00:00').toISO());
  assert.deepEqual([resolveDrop({ now: SEEN, staff: said, page: et('2026-12-30T21:00:00') }).schedule], ['staff']);
  assert.equal(resolveDrop({ now: et('2026-12-30T09:00:00'), staff: said }).schedule, 'assumed');
  assert.equal(parseStaffDrop('tue 9pm', SEEN).toISO(), et('2026-12-29T21:00:00').toISO());
  assert.equal(parseStaffDrop('tomorrow 8:30pm', SEEN).toISO(), et('2026-12-29T20:30:00').toISO());
  assert.equal(parseStaffDrop('1/6', SEEN).toISO(), et('2027-01-06T21:00:00').toISO());
  for (const bad of ['', 'soon', 'next drop', '13/45']) assert.equal(parseStaffDrop(bad, SEEN), null, bad);
});

test('a late queue minutes before a drop is tonight, not next Wednesday', () => {
  const embed = {
    author: { name: 'Walmart US V2' }, title: '[Potential WM Droplist] Pokemon TCG: Perfect Order Booster Bundle', url: 'https://www.walmart.com/ip/21000000001',
    fields: [{ name: 'Copyable PID', value: '21000000001' }, { name: 'Type', value: 'Potential Queue' }, { name: 'Price', value: 'N/A' },
      { name: 'Predicted Price / Seller', value: '34.88 USD / Walmart.com' }],
  };
  // A Tuesday at 8:45 PM: the drop is that night at nine.
  const tuesday = parsePotentialQueueEmbed(embed, { now: et('2026-12-29T20:45:00') });
  assert.deepEqual([tuesday.dropDate, tuesday.dropAt.hour, tuesday.priceDisplay], ['2026-12-29', 21, '$34.88']);
  // The page's word is used when there is one.
  const paged = parsePotentialQueueEmbed(embed, { now: et('2026-12-29T20:45:00'), drop: { dropAt: et('2026-12-29T21:30:00'), schedule: 'page' } });
  assert.deepEqual([paged.dropAt.minute, paged.schedule], [30, 'page']);
  // An ordinary restock from the same monitor is still nothing.
  assert.equal(parsePotentialQueueEmbed({ ...embed, title: 'Pokemon TCG: Perfect Order Booster Bundle', fields: [{ name: 'Type', value: 'Restock' }] }, { now: SEEN }), null);
});

test('two drops in one week are two runs, and a repeat or a late item is never a second run', async () => {
  const fired = [];
  const late = [];
  const batcher = new Batcher({ quietMs: 5, ceilingMs: 50, keyOf: (item) => item.dropDate, onFire: (run) => fired.push(run), onLate: (run) => late.push(run) });
  const page = (iso) => ({ dropAt: et(iso), schedule: 'page', usual: true });
  const item = (pid, drop) => parseQueueEmbed({ ...valentine([{ name: 'PID', value: pid }]), url: null }, { now: SEEN, drop });
  batcher.add(item('1000001', page('2026-12-29T21:00:00')));
  batcher.add(item('1000001', page('2026-12-29T21:00:00'))); // the monitor posting it twice
  batcher.add(item('1000002', page('2026-12-30T21:00:00'))); // Wednesday's own drop
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(fired.map((run) => [run.drawDate, run.items.map((i) => i.pid)]).sort(), [['2026-12-29', ['1000001']], ['2026-12-30', ['1000002']]]);
  // Arriving after its run fired: reported as late, not fired again.
  batcher.add(item('1000003', page('2026-12-29T21:00:00')));
  batcher.add(item('1000001', page('2026-12-29T21:00:00')));
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(fired.length, 2);
  assert.deepEqual(late.map((run) => run.item.pid), ['1000003']);
});

test('saved runs are served to the app as they are, priced or not', () => {
  const body = queueRunsBody([
    { id: 41, drops_at: new Date('2026-12-30T02:00:00Z'), schedule: 'page', pid: '19876543210', raw_title: "Pokémon Trading Card Game: Valentine's Box", product_name: "Valentine's Box", price_display: null, image_url: 'https://i5.walmartimages.com/asr/box.jpeg', classification: 'pokemon' },
    { id: 42, drops_at: new Date('2026-12-31T02:00:00Z'), schedule: null, pid: '1', raw_title: 'A', product_name: null, price_display: '$9.97', image_url: null, classification: 'sports' },
    { id: 42, drops_at: new Date('2026-12-31T02:00:00Z'), schedule: null, pid: '2', raw_title: 'B', product_name: 'B', price_display: '$19.97', image_url: null, classification: 'pokemon' },
  ]);
  assert.equal(body.version, 1);
  assert.deepEqual(body.runs.map((run) => [run.id, run.retailer, run.startsAt, run.schedule, run.items.length]), [
    ['41', 'Walmart', '2026-12-30T02:00:00.000Z', 'page', 1], ['42', 'Walmart', '2026-12-31T02:00:00.000Z', 'assumed', 2]]);
  assert.deepEqual(body.runs[0].items[0], { id: '19876543210', name: "Valentine's Box", category: 'pokemon', price: null,
    image: 'https://i5.walmartimages.com/asr/box.jpeg', url: 'https://www.walmart.com/ip/PokeFinder/19876543210' });
  assert.deepEqual(queueRunsBody([]), { version: 1, runs: [] });
  assert.deepEqual(queueRunsBody(null), { version: 1, runs: [] });
});
