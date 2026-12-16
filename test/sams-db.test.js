// Sam's Club draws against a real PostgreSQL: the schema applies, a repeat of
// a product in an open draw is seen as one, a draw is fired once, and the one
// Discord scheduler claims its member posts with the other two queues'.
//   DRAWS_TEST_DATABASE_URL=postgres://postgres@127.0.0.1:5544/draws_fixture node --test test/sams-db.test.js
// Skipped without DRAWS_TEST_DATABASE_URL. Nothing is sent anywhere.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const url = process.env.DRAWS_TEST_DATABASE_URL;
const skip = url ? false : 'DRAWS_TEST_DATABASE_URL is not set';
let db;
let api;
const item = (pid, name = 'Tins') => ({ pid, rawTitle: name, postName: name, set: null, priceDisplay: '$34.98', cartLimit: 2, image: null });

before(async () => {
  if (skip) return;
  const admin = new pg.Pool({ connectionString: url });
  await admin.query('drop schema if exists sams_draws_test cascade; create schema sams_draws_test');
  await admin.end();
  db = new pg.Pool({ connectionString: url, options: '-c search_path=sams_draws_test,public' });
  await db.query(await readFile(new URL('../schema.sql', import.meta.url), 'utf8'));
  // Applied twice, as every boot does.
  await db.query(await readFile(new URL('../schema.sql', import.meta.url), 'utf8'));
  api = await import('../src/db.js');
});
after(async () => { if (db) await db.end(); });

test('a draw collects items, ignores repeats and is fired once', { skip }, async () => {
  assert.equal(await api.collectingSamsRun(db), null);
  const first = await api.addSamsItem(item('1'), { db });
  assert.equal(first.added, true);
  // The monitor posts the same listing again sixteen minutes later.
  assert.equal(await api.samsPidIsOpen('1', db), true);
  assert.equal((await api.addSamsItem(item('1'), { db })).added, false);
  assert.equal((await api.addSamsItem(item('2', 'Bundle'), { db })).runId, first.runId, 'one draw, two items');
  assert.deepEqual((await api.samsRunItems(first.runId, db)).map((i) => i.postName), ['Tins', 'Bundle']);

  const closesAt = new Date(Date.now() + 3 * 3600e3);
  assert.equal(await api.fireSamsRun(first.runId, { closesAt, db }), true);
  assert.equal(await api.fireSamsRun(first.runId, { closesAt, db }), false, 'a second !samsdraw posts nothing');
  assert.equal(await api.collectingSamsRun(db), null);
  // Still open until it closes, so the monitor's repeats stay quiet.
  assert.equal(await api.samsPidIsOpen('1', db), true);
  // Once it has closed, the same product is a new draw.
  await db.query("update sams_runs set closes_at = now() - interval '1 minute' where id = $1", [first.runId]);
  assert.equal(await api.samsPidIsOpen('1', db), false);
  const next = await api.addSamsItem(item('1'), { db });
  assert.equal(next.added, true);
  assert.notEqual(next.runId, first.runId);
});

test('the scheduler claims a due Sam\'s Club post once, and a sent one is not rewritten', { skip }, async () => {
  const run = await api.startSamsRun({ manual: true, db });
  const post = { runId: run.id, channelId: 'c1', body: 'announcement' };
  await api.scheduleSamsDiscordPost({ ...post, slot: 'live', dueAt: new Date(Date.now() - 1000) }, db);
  await api.scheduleSamsDiscordPost({ ...post, slot: 'ten', dueAt: new Date(Date.now() + 3600e3), body: 'ten left' }, db);
  const claimed = await api.claimDueDiscordPosts({ db });
  assert.deepEqual(claimed.map((p) => [p.source, p.slot]), [['sams', 'live']]);
  assert.deepEqual(await api.claimDueDiscordPosts({ db }), [], 'claimed once');
  assert.equal(await api.beginDiscordSend(claimed[0], db), true);
  assert.equal(await api.settleDiscord(claimed[0], { messageId: 'm1' }, db), true);
  // Scheduling the same slot again leaves what was sent as it was.
  await api.scheduleSamsDiscordPost({ ...post, slot: 'live', dueAt: new Date(), body: 'changed' }, db);
  const { rows } = await db.query("select body, message_id from sams_discord_posts where run_id = $1 and slot = 'live'", [run.id]);
  assert.deepEqual(rows[0], { body: 'announcement', message_id: 'm1' });
});

// !drawrefresh takes items out of a Walmart draw once a rule excludes them.
test('withdrawing draw items hides them from the run and keeps the rows', { skip }, async () => {
  const { rows: [run] } = await db.query(
    `insert into draw_runs (draw_date, status, starts_at, ends_at, fired_at)
     values ('2026-12-16', 'fired', now(), now() + interval '1 hour', now()) returning id`,
  );
  for (const [pid, title] of [['1', '30th Celebration Elite Trainer Box'], ['2', 'ULTRA PRO POKEMON ESPEON 9 POCKET PREMIUM PRO BINDER']]) {
    await db.query(
      `insert into draw_items (run_id, pid, raw_title, price_display, classification) values ($1,$2,$3,'$1.00','pokemon')`,
      [run.id, pid, title],
    );
  }
  assert.deepEqual(await api.withdrawDrawItems(run.id, ['2'], db), ['2']);
  assert.deepEqual(await api.withdrawDrawItems(run.id, ['2'], db), [], 'a second refresh withdraws nothing');
  const left = await db.query('select pid from draw_items where run_id = $1 and withdrawn = false', [run.id]);
  assert.deepEqual(left.rows.map((r) => r.pid), ['1']);
  const all = await db.query('select count(*)::int as n from draw_items where run_id = $1', [run.id]);
  assert.equal(all.rows[0].n, 2);
});
