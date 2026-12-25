// The 18 December 2026 Walmart draw: four items, two posted without a price
// per pack, and every name carrying the set number because the naming model
// had been retired. Titles and prices are the monitor's own from that run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { packsIn, perPack } from '../src/packs.js';
import { withPackCounts, lookUpPacks } from '../src/pack-lookup.js';
import { ask, jsonFrom, MODELS } from '../src/claude.js';
import { cleanTitle, nameLocally } from '../src/naming.js';

const RUN = [
  { pid: '20693210409', rawTitle: '30th Celebration Binder Collection', priceDisplay: '$39.97', classification: 'pokemon' },
  { pid: '21466008977', rawTitle: '30th Celebration 4-Pack Tin, 2-Count Bundle', priceDisplay: '$69.00', classification: 'pokemon' },
  { pid: '15718673510', rawTitle: 'Pokemon Trading Card Game Scarlet & Violet 10 Destined Rivals Elite Trainer Box', priceDisplay: '$69.97', classification: 'pokemon' },
  { pid: '21466058912', rawTitle: 'Scarlet & Violet 10.5 Unova Heavy Hitters Premium Collection', priceDisplay: '$79.97', classification: 'pokemon' },
];

test('every item of the 18 December draw is now priced per pack by the rules alone', () => {
  const named = nameLocally(RUN);
  assert.deepEqual(named.map((i) => packsIn(i)), [5, 8, 9, 12]);
  assert.equal(perPack(named[1]), '(8 packs for $69.00) = $8.63/pack');
  assert.equal(perPack(named[3]), '(12 packs for $79.97) = $6.66/pack');
});

test('a tin bundle multiplies the packs in a tin by the count, and nothing else does', () => {
  const of = (rawTitle) => packsIn({ rawTitle, classification: 'pokemon' });
  assert.equal(of('30th Celebration 4-Pack Tin, 2-Count Bundle'), 8);
  assert.equal(of('Ascended Heroes 3 Pack Blister 2 Count Bundle'), 6);
  // Unchanged: a single tin, a mini tin display, booster bundles.
  assert.equal(of('POKEMON 30TH ANNIVERSARY D7 4PK TIN'), 4);
  assert.equal(of('30th Celebration Mini Tin Display'), 2);
  assert.equal(of('Prismatic Evolutions Booster Bundle 2-Pack Bundle'), 12);
  // A bundle with no pack number is not guessed.
  assert.equal(of('Mystery Tin 2-Count Bundle'), null);
});

test('the set number goes with the series name', () => {
  assert.equal(cleanTitle('Pokemon Trading Card Game Scarlet & Violet 10 Destined Rivals Elite Trainer Box'), 'Destined Rivals Elite Trainer Box');
  assert.equal(cleanTitle('Scarlet & Violet 10.5 Unova Heavy Hitters Premium Collection'), 'Unova Heavy Hitters Premium Collection');
  assert.equal(cleanTitle('Pokemon Scarlet & Violet—Black Bolt Elite Trainer Box'), 'Black Bolt Elite Trainer Box');
  assert.equal(cleanTitle('Pokemon TCG 151 Booster Bundle'), '151 Booster Bundle', 'a set that is a number keeps it');
  assert.equal(setFromRun('Pokemon Trading Card Game Scarlet & Violet 10 Destined Rivals Elite Trainer Box'), 'Destined Rivals');
});
function setFromRun(rawTitle) { return nameLocally([{ rawTitle }])[0].set; }

const answer = (json, extra = []) => async () => ({ body: { content: [...extra, { type: 'text', text: `Found it.\n${JSON.stringify(json)}` }] }, model: 'test' });

test('an unknown product is looked up, kept only with a source, and remembered', async () => {
  const item = { rawTitle: 'Pokemon TCG Brand New Mystery Collection', priceDisplay: '$49.99', classification: 'pokemon' };
  assert.equal(packsIn(item), null);
  const asked = [];
  const askImpl = async (req) => { asked.push(req); return answer({ packs: 7, source: 'https://www.pokemoncenter.com/x', note: '' })(); };
  const out = await withPackCounts([item], { askImpl, env: { ANTHROPIC_API_KEY: 'k' } });
  assert.equal(out.items[0].packs, 7);
  assert.equal(perPack(out.items[0]), '(7 packs for $49.99) = $7.14/pack');
  assert.match(out.note, /looked up/);
  assert.equal(asked[0].tools[0].type, 'web_search_20250305');
  // Second time: from memory, no question asked.
  const again = await withPackCounts([{ ...item }], { askImpl: async () => { throw new Error('should not ask'); }, env: { ANTHROPIC_API_KEY: 'k' } });
  assert.equal(again.items[0].packs, 7);
});

test('a guess, a missing source, an absurd number or a failure leaves the line plain and says so', async () => {
  const base = { priceDisplay: '$10.00', classification: 'pokemon' };
  for (const [n, reply] of [[1, { packs: null, source: null }], [2, { packs: 6 }], [3, { packs: 500, source: 'https://x.example' }], [4, { packs: 4.5, source: 'https://x.example' }]]) {
    const out = await withPackCounts([{ ...base, rawTitle: `Unknown Product ${n}` }], { askImpl: answer(reply), env: { ANTHROPIC_API_KEY: 'k' } });
    assert.equal(out.items[0].packs, undefined, JSON.stringify(reply));
    assert.match(out.note, /NO PACK COUNT/);
  }
  const failed = await withPackCounts([{ ...base, rawTitle: 'Unknown Product 5' }], { askImpl: async () => { throw new Error('down'); }, env: { ANTHROPIC_API_KEY: 'k' } });
  assert.match(failed.note, /NO PACK COUNT/);
  // Slow: the step gives up in time and the run goes on.
  const slow = await withPackCounts([{ ...base, rawTitle: 'Unknown Product 6' }], { askImpl: () => new Promise(() => {}), env: { ANTHROPIC_API_KEY: 'k' }, budgetMs: 50 });
  assert.match(slow.note, /NO PACK COUNT/);
});

test('only Pokemon items without a known count are looked up', async () => {
  let asked = 0;
  const askImpl = async () => { asked += 1; return answer({ packs: 9, source: 'https://x.example' })(); };
  const items = [...RUN, { rawTitle: 'One Piece OP-13 Booster Box', priceDisplay: '$120.00', classification: 'onepiece' }];
  const out = await withPackCounts(items, { askImpl, env: { ANTHROPIC_API_KEY: 'k' } });
  assert.equal(asked, 0);
  assert.equal(out.note, null);
  assert.equal(await lookUpPacks({ rawTitle: 'x' }, { askImpl: answer({ packs: 3, source: 'http://insecure.example' }) }), null);
});

test('a retired model is stepped past; any other error is not', async () => {
  const tried = [];
  const fetchImpl = async (_url, init) => {
    const { model } = JSON.parse(init.body);
    tried.push(model);
    if (model === 'claude-sonnet-4-5') return { ok: false, status: 404, text: async () => '{"type":"error","error":{"type":"not_found_error","message":"model: claude-sonnet-4-5 was not found. It was retired on 2026-11-30."}}' };
    return { ok: true, json: async () => ({ content: [{ type: 'text', text: '{"ok":true}' }] }) };
  };
  const got = await ask({ messages: [] }, { fetchImpl, env: { ANTHROPIC_API_KEY: 'k', ANTHROPIC_MODEL: 'claude-sonnet-4-5' } });
  assert.deepEqual(tried, ['claude-sonnet-4-5', MODELS[0]]);
  assert.equal(got.model, MODELS[0]);
  assert.deepEqual(jsonFrom(got.body), { ok: true });
  const denied = async () => ({ ok: false, status: 401, text: async () => 'invalid x-api-key' });
  await assert.rejects(ask({ messages: [] }, { fetchImpl: denied, env: { ANTHROPIC_API_KEY: 'k' } }), /401/);
});

// 24 December 2026: "Black Bolt Booster Bundle 6 Pack" at $39.98 went out as
// "(36 packs for $39.98) = $1.11/pack". The 6 is what one bundle holds.
test('a booster bundle that states its six packs is one bundle', async () => {
  const { itemLines, drawListName } = await import('../src/copy.js');
  const { implausible } = await import('../src/packs.js');
  const one = (title, priceDisplay) => ({ rawTitle: title, postName: title, priceDisplay, classification: 'pokemon' });
  for (const title of ['Black Bolt Booster Bundle 6 Pack', 'Pokemon TCG: Black Bolt Booster Bundle, 6-Pack', 'Black Bolt Booster Bundle 6pk',
    'Black Bolt 6 Pack Booster Bundle', 'Black Bolt Booster Bundle']) {
    assert.equal(packsIn(one(title, '$39.98')), 6, title);
  }
  assert.equal(perPack(one('Black Bolt Booster Bundle 6 Pack', '$39.98')), '(6 packs for $39.98) = $6.66/pack');
  assert.equal(itemLines([one('Black Bolt Booster Bundle 6 Pack', '$39.98')]), '• Black Bolt Booster Bundle (6 packs for $39.98) = $6.66/pack');
  assert.equal(drawListName('Black Bolt Booster Bundle 6-Pack'), 'Black Bolt Booster Bundle');
  // Several bundles sold together are still counted.
  assert.equal(packsIn(one('Prismatic Evolutions Booster Bundle 2-Pack', '$79.94')), 12);
  assert.equal(packsIn(one('30th Celebration Booster Bundle 2-Pack Bundle', '$79.94')), 12);
  assert.equal(packsIn(one('Black Bolt Booster Bundle, 6 Count', '$239.88')), 36);
  assert.equal(packsIn(one('Black Bolt Booster Bundle 6-Pack Bundle', '$239.88')), 36);
  assert.equal(drawListName('Black Bolt Booster Bundle 6-Pack Bundle'), 'Black Bolt Booster Bundle 6 Pack');
  assert.equal(implausible(one('Black Bolt Booster Bundle 6 Pack', '$39.98')), false);
});

test('a price per pack too low to be real is left off the line and reported', async () => {
  const { itemLines } = await import('../src/copy.js');
  const { implausible, FLOOR_CENTS } = await import('../src/packs.js');
  // Six bundles' worth of packs at one bundle's price: the count is wrong.
  const wrong = { rawTitle: 'Black Bolt Booster Bundle, 6 Count', postName: 'Black Bolt Booster Bundle, 6 Count', priceDisplay: '$39.98', classification: 'pokemon' };
  assert.equal(FLOOR_CENTS, 300);
  assert.equal(implausible(wrong), true);
  assert.equal(perPack(wrong), null);
  assert.equal(itemLines([wrong]), '• Black Bolt Booster Bundle, 6 Count $39.98');
  const { note } = await withPackCounts([wrong], { db: null, env: {} });
  assert.match(note, /PRICE PER PACK TOO LOW TO BE RIGHT.*Black Bolt Booster Bundle, 6 Count/);
  // The cheapest real lines stay: a booster box and a three pack poster box.
  assert.ok(perPack({ rawTitle: 'Delta Reign Booster 36ct Box', priceDisplay: '$160.92', classification: 'pokemon' }));
  assert.ok(perPack({ rawTitle: '30th Celebration Poster Collection', postName: '30th Celebration Poster Collection', priceDisplay: '$19.97', classification: 'pokemon' }));
});
