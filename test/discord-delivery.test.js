import test from 'node:test';
import assert from 'node:assert/strict';
import { deliverDiscordPost, reconcileDiscordPosts, fetchPostImage } from '../src/discord-schedule.js';
import { claimDueDiscordPosts, beginDiscordSend, settleDiscord, uncertainDiscordPosts, resolveDiscordPost } from '../src/db.js';
import pg from 'pg';

const post = { source: 'target', slot: 'live', body: 'fixture', image_url: 'https://pictures.example/draw.png', run_id: 7, attempts: 0 };
const picture = async () => ({ attachment: Buffer.from('png'), name: 'draw.png' });
function fixture(send, settle, loadImage = picture) {
  const client = { channels: { fetch: async () => ({ isTextBased: () => true, send }) } };
  return (begin, onError) => deliverDiscordPost(client, post, { begin, settle, loadImage, onError });
}

test('two sends racing the fence produce one message', async () => {
  let sends = 0, owned = false;
  const run = fixture(async () => ({ id: String(++sends) }), async () => true);
  const begin = async () => (owned ? false : (owned = true));
  assert.deepEqual((await Promise.all([run(begin), run(begin)])).sort(), ['posted', 'stale']);
  assert.equal(sends, 1);
});

test('unknown failures hold, confirmed missing permission allows plain text', async () => {
  for (const status of [403, 500, undefined]) {
    let calls = 0, result;
    const run = fixture(async (body) => {
      calls++;
      if (body.files) throw Object.assign(Error('Missing Permissions'), { status, code: 50013 });
      return { id: 'ok' };
    }, async (_, r) => { result = r; return true; });
    const outcome = await run(async () => true);
    assert.equal(calls, status === 403 ? 2 : 1);
    if (status === 403) { assert.equal(result.messageId, 'ok'); assert.equal(outcome, 'posted'); }
    else { assert.equal(result.retry, false); assert.equal(outcome, 'unknown'); }
  }
});

test('a picture host that does not answer costs the picture, not the post, and is not an unknown outcome', async () => {
  const bodies = [], notes = [];
  let begun = 0, result;
  const run = fixture(async (body) => { bodies.push(body); return { id: 'm1' }; },
    async (_, r) => { result = r; return true; },
    async () => { throw new Error('picture host answered 502'); });
  // Before this change the picture was fetched inside the send. A host that
  // was down failed the send with no status, which read as "no answer from
  // Discord" and held the post, though Discord had never been asked.
  assert.equal(await run(async () => { begun++; return true; }, (note) => notes.push(note)), 'posted');
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].files, undefined);
  assert.equal(bodies[0].content, 'fixture');
  assert.equal(begun, 1);
  assert.equal(result.messageId, 'm1');
  assert.match(notes[0], /WITHOUT the grid image: picture host answered 502/);
});

test('the picture is fetched as bytes with a name Discord can show', async () => {
  const file = await fetchPostImage('https://pictures.example/a', { fetchImpl: async () => ({ ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer, headers: { get: () => 'image/jpeg' } }) });
  assert.equal(file.name, 'draw.jpg');
  assert.equal(file.attachment.length, 3);
  await assert.rejects(fetchPostImage('https://pictures.example/a', { fetchImpl: async () => ({ ok: false, status: 404 }) }), /answered 404/);
  await assert.rejects(fetchPostImage('https://pictures.example/a', { fetchImpl: async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0), headers: { get: () => 'image/png' } }) }), /empty/);
});

test('a refused attempt is retryable, a lost acknowledgment never records a second settlement', async () => {
  let calls = 0;
  const run = fixture(async () => ({ id: 'accepted' }), async () => { calls++; throw Error('lost'); });
  await assert.rejects(run(async () => true), /lost/);
  assert.equal(calls, 1);
  const notes = [];
  const outcome = await fixture(async () => { throw Object.assign(Error('rate limited'), { status: 429 }); },
    async (_, r) => { assert.ok(r.retry); return true; })(async () => true, (note) => notes.push(note));
  assert.equal(outcome, 'failed');
  assert.match(notes[0], /failed \(attempt 1 of 5\): rate limited/);
});

test('an unanswered send is settled from the channel: found is posted, absent is released, unreadable is held', async () => {
  const attempted = new Date('2026-12-13T17:00:00Z');
  const held = { ...post, id: 1, attempted_at: attempted, channel_id: 'c1' };
  const bot = { id: 'bot' };
  const channelWith = (messages) => ({ user: bot, channels: { fetch: async () => ({ messages: { fetch: async () => new Map(messages.map((m, i) => [String(i), m])) } }) } });
  const calls = [];
  const resolve = async (p, change) => { calls.push(change); return true; };
  const ours = { id: 'm9', author: bot, content: 'fixture', createdTimestamp: attempted.getTime() + 800 };

  assert.deepEqual(await reconcileDiscordPosts(channelWith([ours]), { list: async () => [held], resolve }), [{ id: 1, source: 'target', outcome: 'posted' }]);
  assert.deepEqual(calls.pop(), { messageId: 'm9' });

  // The same words from someone else, or from before the attempt, are not it.
  const before = { ...ours, createdTimestamp: attempted.getTime() - 60000 };
  const someone = { ...ours, author: { id: 'person' } };
  assert.deepEqual(await reconcileDiscordPosts(channelWith([before, someone]), { list: async () => [held], resolve }), [{ id: 1, source: 'target', outcome: 'released' }]);
  assert.deepEqual(calls.pop(), { retry: true });

  // A channel that has had fifty messages since cannot prove absence.
  const busy = Array.from({ length: 50 }, (_, i) => ({ id: 'x' + i, author: { id: 'person' }, content: 'chat', createdTimestamp: attempted.getTime() + 1000 + i }));
  assert.deepEqual(await reconcileDiscordPosts(channelWith(busy), { list: async () => [held], resolve }), [{ id: 1, source: 'target', outcome: 'held' }]);
  const broken = { user: bot, channels: { fetch: async () => { throw new Error('Missing Access'); } } };
  assert.deepEqual(await reconcileDiscordPosts(broken, { list: async () => [held], resolve }), [{ id: 1, source: 'target', outcome: 'held' }]);
  assert.equal(calls.length, 0);
});

// MARK: real PostgreSQL, independent sessions
//
//   DRAWS_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5544/draws_fixture node --test test/discord-delivery.test.js

const dbUrl = process.env.DRAWS_TEST_DATABASE_URL;
const withDb = { skip: !dbUrl };
async function queues(t) {
  const url = new URL(dbUrl);
  assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/draws_fixture');
  const schema = 'claimtest_' + process.pid + '_' + Math.floor(performance.now());
  // Two pools of one connection each: two bots, each with its own session.
  const make = () => new pg.Pool({ connectionString: url.href, options: '-c search_path=' + schema, max: 1 });
  const a = make(), b = make();
  await a.query('CREATE SCHEMA ' + schema);
  for (const table of ['discord_posts', 'target_discord_posts']) {
    await a.query(`CREATE TABLE ${table}(id int primary key, run_id int default 1, slot text default 'live', posted_at timestamptz,
      attempts int not null default 0, due_at timestamptz not null default now(), channel_id text, body text, image_url text,
      message_id text, error text)`);
    // The columns exactly as schema.sql adds them to a table that predates them.
    await a.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS claim_id uuid, ADD COLUMN IF NOT EXISTS claim_until timestamptz, ADD COLUMN IF NOT EXISTS attempted_at timestamptz`);
    await a.query(`INSERT INTO ${table}(id, channel_id, body) VALUES (1, 'fixture', 'demo')`);
  }
  // The scheduler reads every queue. The Sam's Club one is here and empty.
  await a.query('CREATE TABLE sams_discord_posts (LIKE discord_posts INCLUDING ALL)');
  t.after(async () => { await a.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); await a.end(); await b.end(); });
  return { a, b, row: async (table = 'discord_posts') => (await a.query(`select * from ${table} where id = 1`)).rows[0] };
}
const discord = (send) => ({ channels: { fetch: async () => ({ isTextBased: () => true, send }) } });
const deliverWith = (db, send, extra = {}) => (claimed) => deliverDiscordPost(discord(send), claimed,
  { begin: (p) => beginDiscordSend(p, db), settle: (p, r) => settleDiscord(p, r, db), loadImage: picture, ...extra });

test('two bots, each on its own connection, never both claim a post, in either queue', withDb, async (t) => {
  const { a, b } = await queues(t);
  for (let round = 0; round < 20; round += 1) {
    await a.query('update discord_posts set claim_id = null, claim_until = null; update target_discord_posts set claim_id = null, claim_until = null');
    const [one, two] = await Promise.all([claimDueDiscordPosts({ db: a }), claimDueDiscordPosts({ db: b })]);
    const all = [...one, ...two];
    assert.equal(all.length, 2, `round ${round}`);
    assert.deepEqual(all.map((p) => p.source).sort(), ['target', 'walmart']);
  }
});

test('two bots run the whole scheduler pass at once: one message per post', withDb, async (t) => {
  const { a, b, row } = await queues(t);
  const sent = [];
  const send = async (body) => { await new Promise((resolve) => setTimeout(resolve, 20)); sent.push(body.content); return { id: 'm' + sent.length }; };
  const pass = async (db) => { for (const claimed of await claimDueDiscordPosts({ db })) await deliverWith(db, send)(claimed); };
  await Promise.all([pass(a), pass(b), pass(a), pass(b)]);
  assert.equal(sent.length, 2);
  for (const table of ['discord_posts', 'target_discord_posts']) {
    const saved = await row(table);
    assert.ok(saved.posted_at);
    assert.equal(saved.attempts, 1);
    assert.equal(saved.claim_id, null);
  }
  assert.deepEqual(await claimDueDiscordPosts({ db: b }), []);
});

test('a bot that stalls past its claim cannot send or settle what another bot now owns', withDb, async (t) => {
  const { a, b, row } = await queues(t);
  const stalled = (await claimDueDiscordPosts({ db: a })).find((p) => p.source === 'walmart');
  await a.query("update discord_posts set claim_until = now() - interval '1 second'");
  const fresh = (await claimDueDiscordPosts({ db: b })).find((p) => p.source === 'walmart');
  assert.notEqual(fresh.claim_id, stalled.claim_id);
  let sends = 0;
  // The stalled bot wakes up: its send is refused at the fence.
  assert.equal(await deliverWith(a, async () => { sends++; return { id: 'late' }; })(stalled), 'stale');
  assert.equal(sends, 0);
  assert.equal(await settleDiscord(stalled, { messageId: 'late' }, a), false);
  assert.equal(await deliverWith(b, async () => { sends++; return { id: 'm1' }; })(fresh), 'posted');
  assert.equal(sends, 1);
  assert.equal((await row()).message_id, 'm1');
});

test('a claim abandoned before the send is taken up after it runs out; one abandoned mid send is not', withDb, async (t) => {
  const { a, b, row } = await queues(t);
  // The bot dies after claiming and before sending.
  await claimDueDiscordPosts({ db: a });
  assert.deepEqual(await claimDueDiscordPosts({ db: b }), []);
  await a.query("update discord_posts set claim_until = now() - interval '1 second'; update target_discord_posts set claim_until = now() - interval '1 second'");
  const again = await claimDueDiscordPosts({ db: b });
  assert.equal(again.length, 2);
  // This time it dies after the send began: nobody knows if Discord has it.
  const walmart = again.find((p) => p.source === 'walmart');
  assert.equal(await beginDiscordSend(walmart, b), true);
  await a.query("update discord_posts set claim_until = now() - interval '1 second'");
  assert.deepEqual((await claimDueDiscordPosts({ db: a })).map((p) => p.source), []);
  assert.equal((await row()).posted_at, null);
});

test('a refusal is retried up to five times; no answer is held, found in the channel or sent again', withDb, async (t) => {
  const { a, b, row } = await queues(t);
  await a.query('delete from target_discord_posts');
  const refuse = async () => { throw Object.assign(new Error('Missing Access'), { status: 403, code: 50001 }); };
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    const [claimed] = await claimDueDiscordPosts({ db: attempt % 2 ? a : b });
    assert.equal(await deliverWith(a, refuse)(claimed), 'failed');
    assert.equal((await row()).attempts, attempt);
  }
  assert.deepEqual(await claimDueDiscordPosts({ db: a }), []);

  // A fresh row: the request goes out and the connection drops.
  await a.query("update discord_posts set attempts = 0, error = null");
  const [claimed] = await claimDueDiscordPosts({ db: a });
  assert.equal(await deliverWith(a, async () => { throw new Error('socket hang up'); })(claimed), 'unknown');
  assert.deepEqual(await claimDueDiscordPosts({ db: b }), []);
  assert.deepEqual(await uncertainDiscordPosts({ db: b }), []);   // still inside the settling time
  await a.query("update discord_posts set attempted_at = now() - interval '2 minutes'");
  const [held] = await uncertainDiscordPosts({ db: b });
  assert.equal(held.id, 1);

  // Not in the channel: released, and the next pass sends it once.
  const bot = { id: 'bot' };
  const empty = { user: bot, channels: { fetch: async () => ({ messages: { fetch: async () => new Map() } }) } };
  const options = (db) => ({ list: () => uncertainDiscordPosts({ db }), resolve: (p, change) => resolveDiscordPost(p, change, db) });
  // Two bots look at once: one releases it, the other finds nothing to do.
  const both = (await Promise.all([reconcileDiscordPosts(empty, options(a)), reconcileDiscordPosts(empty, options(b))])).flat().map((r) => r.outcome).sort();
  assert.ok(both.includes('released'));
  assert.equal(both.filter((outcome) => outcome === 'released').length, 1);
  const [retry] = await claimDueDiscordPosts({ db: b });
  assert.equal(await deliverWith(b, async () => ({ id: 'm2' }))(retry), 'posted');
  assert.equal((await row()).message_id, 'm2');
});

test('a post Discord accepted but the database could not record is matched to its message, never sent twice', withDb, async (t) => {
  const { a, b, row } = await queues(t);
  await a.query('delete from target_discord_posts');
  const [claimed] = await claimDueDiscordPosts({ db: a });
  let sends = 0;
  const deliver = deliverWith(a, async () => { sends++; return { id: 'm7' }; }, { settle: async () => { throw new Error('connection terminated'); } });
  await assert.rejects(deliver(claimed), /connection terminated/);
  assert.equal(sends, 1);
  // Held: neither bot claims it, even after the claim runs out.
  await a.query("update discord_posts set claim_until = now() - interval '1 second', attempted_at = now() - interval '2 minutes'");
  assert.deepEqual(await claimDueDiscordPosts({ db: b }), []);
  const bot = { id: 'bot' };
  const saved = await row();
  const message = { id: 'm7', author: bot, content: 'demo', createdTimestamp: new Date(saved.attempted_at).getTime() + 500 };
  const channel = { user: bot, channels: { fetch: async () => ({ messages: { fetch: async () => new Map([['m7', message]]) } }) } };
  const result = await reconcileDiscordPosts(channel, { list: () => uncertainDiscordPosts({ db: b }), resolve: (p, change) => resolveDiscordPost(p, change, b) });
  assert.deepEqual(result.map((r) => r.outcome), ['posted']);
  assert.equal((await row()).message_id, 'm7');
  assert.deepEqual(await claimDueDiscordPosts({ db: a }), []);
  assert.equal(sends, 1);
});

test('a lineup edit between the claim and the send stops the old text going out', withDb, async (t) => {
  const { a, row } = await queues(t);
  await a.query('delete from target_discord_posts');
  const [claimed] = await claimDueDiscordPosts({ db: a });
  await a.query("update discord_posts set body = 'demo with a late item'");
  let sends = 0;
  assert.equal(await deliverWith(a, async () => { sends++; return { id: 'old' }; })(claimed), 'stale');
  assert.equal(sends, 0);
  assert.equal((await row()).posted_at, null);
});

import { editDeliveredPost } from '../src/discord-schedule.js';
import { scheduleDiscordPost, scheduleTargetDiscordPost, updatePendingDiscordPost, updatePendingTargetDiscordPost } from '../src/db.js';

test('a refresh or reschedule cannot change the text used to confirm a send', withDb, async t => {
  const { a, row } = await queues(t);
  for (const [table, schedule, refresh] of [
    ['discord_posts', scheduleDiscordPost, updatePendingDiscordPost],
    ['target_discord_posts', scheduleTargetDiscordPost, updatePendingTargetDiscordPost],
  ]) {
    await a.query('ALTER TABLE ' + table + ' ADD UNIQUE(run_id, slot), ALTER COLUMN id SET DEFAULT 2');
    const change = { runId: 1, slot: 'live', body: 'edited', dueAt: new Date(), channelId: 'other' };
    await a.query('UPDATE ' + table + ' SET attempted_at=now()');
    assert.equal(await refresh(change, a), null);
    await schedule(change, a);
    assert.equal((await row(table)).body, 'demo');
    assert.equal((await row(table)).channel_id, 'fixture');
    await a.query('UPDATE ' + table + ' SET attempted_at=NULL');
    assert.ok(await refresh(change, a));
    assert.equal((await row(table)).body, 'edited');
  }
});

test('confirmed edits silence mentions and record only successful edits', async () => {
  const row = { id: 5, channel_id: 'c', message_id: 'm' };
  const writes = [];
  const message = { edit: async payload => {
    assert.deepEqual(payload, { content: '@everyone', allowedMentions: { parse: [] } });
  }};
  const client = { channels: { fetch: async () => ({ messages: { fetch: async () => message } }) } };
  const record = (...args) => writes.push(args);
  await editDeliveredPost(client, row, '@everyone', record);
  message.edit = async () => { throw Error('missing permission'); };
  await assert.rejects(editDeliveredPost(client, row, 'retry', record), /missing permission/);
  assert.deepEqual(writes, [[5, '@everyone']]);
});
