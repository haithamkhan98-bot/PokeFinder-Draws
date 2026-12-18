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
