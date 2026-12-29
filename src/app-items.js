/**
 * The app-only drawing items (parse.js APP_ONLY), as the app's backend reads
 * them: grouped by entry window, since a window is one drawing at Walmart.
 * Two windows are two drawings and are never put together here.
 */
const iso = (value) => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());

export function appItemsBody(rows) {
  const windows = new Map();
  for (const row of rows ?? []) {
    const startsAt = iso(row.starts_at);
    const endsAt = iso(row.ends_at);
    const key = `${startsAt}|${endsAt}`;
    if (!windows.has(key)) windows.set(key, { retailer: 'Walmart', startsAt, endsAt, items: [] });
    windows.get(key).items.push({
      id: String(row.pid),
      name: String(row.name),
      category: String(row.category),
      price: row.price_display || null,
      image: row.image_url || null,
      url: row.url || null,
      firstSeen: iso(row.first_seen),
    });
  }
  return { version: 1, windows: [...windows.values()] };
}

/**
 * Queue runs as the app's backend reads them (Brief 27, part E): one entry
 * per drop, with when it starts, how that is known and what is in it. The
 * backend files each as a Walmart queue event, or joins the one an
 * announcement already filed for that minute. `schedule` is 'page', 'staff',
 * 'assumed' or 'unconfirmed'; the last is never shown as a time in the app.
 */
export function queueRunsBody(rows) {
  const runs = new Map();
  for (const row of rows ?? []) {
    const startsAt = iso(row.drops_at);
    if (!runs.has(String(row.id))) runs.set(String(row.id), { id: String(row.id), retailer: 'Walmart', startsAt, schedule: row.schedule || 'assumed', items: [] });
    runs.get(String(row.id)).items.push({
      id: String(row.pid),
      name: String(row.product_name || row.raw_title),
      category: String(row.classification),
      price: row.price_display || null,
      image: row.image_url || null,
      url: `https://www.walmart.com/ip/PokeFinder/${String(row.pid)}`,
    });
  }
  return { version: 1, runs: [...runs.values()] };
}
