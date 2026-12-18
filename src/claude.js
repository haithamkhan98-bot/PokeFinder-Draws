/**
 * One way to call Claude for the whole bot.
 *
 * The bot asked for `claude-sonnet-4-5` by name, and that model was retired on
 * 30 November 2026. Every call after that answered 404, every caller quietly
 * fell back to its local rules, and nobody was told: the 18 December draw went
 * out named "10 Destined Rivals ETB" because of it. So a model that is gone is
 * now tried past, in order, and the run summary says which model answered.
 *
 * ANTHROPIC_MODEL, when set, is tried first. The list after it is the current
 * models as of December 2026; add a newer one at the front when it ships.
 */
const API = 'https://api.anthropic.com/v1/messages';
export const MODELS = ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'];

const retired = (status, text) => status === 404 && /not_found_error|was not found|retired/i.test(text);

/**
 * POST a Messages request. `request` is everything but the model. Returns the
 * parsed body and the model that answered, or throws with the last error.
 */
export async function ask(request, { timeoutMs = 30_000, fetchImpl = fetch, env = process.env } = {}) {
  const key = env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY is not set');
  const models = [...new Set([env.ANTHROPIC_MODEL, ...MODELS].filter(Boolean))];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let last = null;
  try {
    for (const model of models) {
      const res = await fetchImpl(API, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ ...request, model }),
      });
      if (res.ok) return { body: await res.json(), model };
      const text = (await res.text()).slice(0, 300);
      last = new Error(`${res.status} ${text}`);
      if (!retired(res.status, text)) throw last;
    }
    throw last ?? new Error('no model to ask');
  } finally {
    clearTimeout(timer);
  }
}

/** The JSON object in the last text the model wrote, or null. */
export function jsonFrom(body) {
  const texts = (body?.content ?? []).filter((c) => c.type === 'text' && c.text).map((c) => c.text);
  for (const text of texts.reverse()) {
    const start = text.lastIndexOf('{');
    const end = text.lastIndexOf('}');
    if (start < 0 || end < start) continue;
    // The last object first, then the widest one, for a model that writes a
    // sentence and then the answer.
    for (const from of [start, text.indexOf('{')]) {
      try { return JSON.parse(text.slice(from, end + 1)); } catch { /* try the next */ }
    }
  }
  return null;
}
