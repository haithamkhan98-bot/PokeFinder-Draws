import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, isPostable, isAppOnly, POSTABLE } from '../src/parse.js';
import { appItemsBody } from '../src/app-items.js';

test('NeeDoh belongs to the app drawing and to no post (Brief 22)', () => {
  for (const title of [
    'Schylling NeeDoh Nice Lump of Coal, Super Solid Squishy Sensory Fidget Toy, Christmas Stocking Stuffer, Ages 3',
    'NeeDoh Glowy Ghost - Halloween Squeeze Toy - 3" Tall - Color May Vary (Pack of 1)',
    'Nee Doh Dream Drop', 'NeeDoh Nice Cube',
  ]) {
    assert.equal(classify(title, { allowAccessories: false }), 'needoh', title);
    assert.equal(isPostable(classify(title, { allowAccessories: false })), false, 'never in a post, a tweet or the graphic');
    assert.equal(isAppOnly(classify(title, { allowAccessories: false })), true);
  }
  assert.deepEqual(POSTABLE, ['pokemon', 'onepiece', 'sports', 'othertcg'], 'the postable list is unchanged');
  // Pokémon products are what they were.
  assert.equal(classify('Pokémon TCG: 30th Celebration Ultra-Premium Collection', { allowAccessories: false }), 'pokemon');
  // Other toys are not NeeDoh, and merchandise stays out.
  assert.equal(classify('Squishmallows 8 inch Plush', { allowAccessories: false }), 'excluded');
  assert.equal(classify('Fidget Spinner Toy', { allowAccessories: false }), 'unknown');
  assert.equal(isAppOnly('unknown'), false);
});

test('app items are grouped by entry window; two windows stay two drawings', () => {
  const at = (s) => new Date(s);
  const body = appItemsBody([
    { pid: '19688755255', starts_at: at('2026-12-21T22:00:00Z'), ends_at: at('2026-12-21T23:00:00Z'), category: 'needoh',
      name: 'NeeDoh Nice Lump of Coal', price_display: '$5.97', image_url: 'https://i5.walmartimages.com/a.jpg', url: 'https://www.walmart.com/ip/PokeFinder/19688755255', first_seen: at('2026-12-18T21:52:00Z') },
    { pid: '20478757667', starts_at: at('2026-12-21T22:00:00Z'), ends_at: at('2026-12-21T23:00:00Z'), category: 'needoh',
      name: 'NeeDoh Glowy Ghost', price_display: '$5.97', image_url: null, url: null, first_seen: at('2026-12-18T21:52:00Z') },
    { pid: '19688755255', starts_at: at('2026-12-22T22:00:00Z'), ends_at: at('2026-12-22T23:00:00Z'), category: 'needoh',
      name: 'NeeDoh Nice Lump of Coal', price_display: '$5.97', image_url: null, url: null, first_seen: at('2026-12-19T21:52:00Z') },
  ]);
  assert.equal(body.version, 1);
  assert.deepEqual(body.windows.map((w) => [w.startsAt, w.items.map((i) => i.id)]), [
    ['2026-12-21T22:00:00.000Z', ['19688755255', '20478757667']],
    ['2026-12-22T22:00:00.000Z', ['19688755255']],
  ]);
  assert.equal(body.windows[0].retailer, 'Walmart');
  assert.deepEqual(body.windows[0].items[0], { id: '19688755255', name: 'NeeDoh Nice Lump of Coal', category: 'needoh', price: '$5.97',
    image: 'https://i5.walmartimages.com/a.jpg', url: 'https://www.walmart.com/ip/PokeFinder/19688755255', firstSeen: '2026-12-18T21:52:00.000Z' });
  assert.deepEqual(appItemsBody([]), { version: 1, windows: [] });
});
