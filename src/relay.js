/**
 * `!send`: have this bot post a line of text itself.
 *
 * Why it exists. HK pastes commands for other bots (Tempo's monitors, `!m
 * scraper add ...`) into Discord by hand. If those bots act on a command that
 * comes from this bot, that copying can be automated. Most bots ignore other
 * bots, so this is the test: post one command, then watch whether another bot
 * answers.
 *
 * It is deliberately narrow: one line, a known command prefix, no mentions,
 * one person. A bot that repeats arbitrary text is a way to make it say
 * anything, so the wider version gets built only once the test says it is
 * worth building.
 */

/** Longest line `!send` will post. A real command is far shorter. */
export const RELAY_MAX_LENGTH = 300;

/** How long to wait for another bot to answer before calling it silence. */
export const RELAY_WAIT_MS = 12_000;

export const RELAY_USAGE = [
  'Usage: `!send <command>`',
  'Example: `!send !m scraper list`',
  'I post the command myself, then tell you whether another bot answered.',
].join('\n');

/**
 * The text to post, from what followed `!send`.
 *
 * @param {string} rest everything after the command word
 * @returns {{ ok: true, text: string } | { ok: false, reason: string }}
 */
export function parseRelay(rest) {
  const text = String(rest ?? '').trim();
  if (!text) return { ok: false, reason: RELAY_USAGE };
  if (/[\r\n]/.test(text)) return { ok: false, reason: 'One command at a time: `!send` takes a single line.' };
  if (text.length > RELAY_MAX_LENGTH) {
    return { ok: false, reason: `That is ${text.length} characters. \`!send\` posts ${RELAY_MAX_LENGTH} at most.` };
  }
  // A command for another bot starts with its prefix. Plain sentences are not
  // what this is for, and a slash command typed as text does nothing: Discord
  // only runs those from its own picker, which a bot cannot use.
  if (text.startsWith('/')) {
    return { ok: false, reason: 'Slash commands cannot be sent by a bot. Discord only runs them from a person.' };
  }
  if (!/^[!.?$%&+\-~>][^\s]/.test(text)) {
    return { ok: false, reason: 'That does not look like a bot command. It should start with the other bot\'s prefix, like `!m scraper list`.' };
  }
  // This bot's own commands: it ignores other bots here, itself included, so
  // nothing would happen. Say so instead of posting a line that looks broken.
  if (/^!(send|draw|queue|bb|target|walmart|sheet)/i.test(text)) {
    return { ok: false, reason: 'That is one of my own commands. Type it yourself: I do not act on messages from bots, including mine.' };
  }
  if (/@(everyone|here)\b|<@[&!]?\d+>/.test(text)) {
    return { ok: false, reason: 'No mentions in a sent command.' };
  }
  return { ok: true, text };
}

/**
 * May this person use `!send`?
 *
 * Every other command here trusts whoever can post in the alert channel. This
 * one makes the bot speak, so when the owner is known (ALERT_USER_ID) it is
 * the owner only.
 */
export function relayAllowed(authorId, ownerId) {
  const owner = String(ownerId ?? '').trim();
  if (!owner) return true;
  return String(authorId ?? '') === owner;
}

/**
 * What to tell HK once the wait is over.
 *
 * @param {{ text: string, channelMention: string, responder: string|null, waitedMs?: number }} result
 */
export function relayVerdict({ text, channelMention, responder, waitedMs = RELAY_WAIT_MS }) {
  const seconds = Math.round(waitedMs / 1000);
  if (responder) {
    return `Sent \`${text}\` in ${channelMention}. **${responder} answered**, so it does act on commands from me.`;
  }
  return [
    `Sent \`${text}\` in ${channelMention}. **No other bot answered within ${seconds} seconds.**`,
    'Either it ignores commands that come from a bot, or that command gives no reply. '
      + 'Try one that always answers (a list or help command) before deciding.',
  ].join('\n');
}
