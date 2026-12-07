import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRelay, relayAllowed, relayVerdict, RELAY_MAX_LENGTH, RELAY_USAGE } from '../src/relay.js';

test('a one line command for another bot is passed through as typed', () => {
  assert.deepEqual(parseRelay(' !m scraper list '), { ok: true, text: '!m scraper list' });
  assert.deepEqual(parseRelay('!m scraper add walmart "pokémon tcg"'), { ok: true, text: '!m scraper add walmart "pokémon tcg"' });
  assert.deepEqual(parseRelay('.help'), { ok: true, text: '.help' });
});

test('nothing to send shows the usage', () => {
  assert.deepEqual(parseRelay(''), { ok: false, reason: RELAY_USAGE });
  assert.deepEqual(parseRelay('   '), { ok: false, reason: RELAY_USAGE });
  assert.deepEqual(parseRelay(undefined), { ok: false, reason: RELAY_USAGE });
});

test('only a single short command line is accepted', () => {
  assert.match(parseRelay('!m scraper list\n!m scraper list').reason, /single line/);
  const long = `!m scraper add walmart "${'x'.repeat(RELAY_MAX_LENGTH)}"`;
  assert.match(parseRelay(long).reason, /300 at most/);
  assert.match(parseRelay('hello everyone, new draws are up').reason, /does not look like a bot command/);
  assert.match(parseRelay('! spaced out').reason, /does not look like a bot command/);
});

test('slash commands are refused with the reason: a bot cannot run them', () => {
  assert.match(parseRelay('/monitor add walmart').reason, /Slash commands cannot be sent by a bot/);
});

test('it will not post its own commands or any mention', () => {
  for (const own of ['!send !m scraper list', '!targetwins', '!drawtest 3', '!bbstatus', '!walmartwins force', '!sheet', '!queuepreview']) {
    assert.match(parseRelay(own).reason, /one of my own commands/, own);
  }
  for (const loud of ['!m say @everyone', '!m say @here now', '!m ping <@123456789012345678>', '!m ping <@&987654321098765432>']) {
    assert.match(parseRelay(loud).reason, /No mentions/, loud);
  }
});

test('with an owner set only the owner may use it; without one the channel is the gate', () => {
  assert.equal(relayAllowed('111', '111'), true);
  assert.equal(relayAllowed('222', '111'), false);
  assert.equal(relayAllowed(undefined, '111'), false);
  assert.equal(relayAllowed('222', undefined), true);
  assert.equal(relayAllowed('222', '  '), true);
});

test('the verdict says plainly whether another bot answered', () => {
  const answered = relayVerdict({ text: '!m scraper list', channelMention: '<#1>', responder: 'Tempo Monitors' });
  assert.match(answered, /\*\*Tempo Monitors answered\*\*/);
  assert.match(answered, /does act on commands from me/);
  const silent = relayVerdict({ text: '!m scraper list', channelMention: '<#1>', responder: null, waitedMs: 12_000 });
  assert.match(silent, /No other bot answered within 12 seconds/);
  assert.match(silent, /ignores commands that come from a bot, or that command gives no reply/);
});
