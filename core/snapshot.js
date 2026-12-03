// Snapshot = unveränderte openAIP-Rohdaten mehrerer Länder plus Metadaten.
// Lufträume an Grenzen können mehreren Ländern zugeordnet sein (country als
// Array) und kommen dann bei mehreren Länderabfragen vor – sie werden hier
// über die openAIP-ID zusammengeführt.

export const SNAPSHOT_FORMAT = 1;

/**
 * @param {{ country: string, items: object[] }[]} results Ergebnisse je Land
 * @param {{ fetchedAt?: Date }} [meta]
 */
export function buildSnapshot(results, meta = {}) {
  const byId = new Map();
  const countries = {};
  for (const { country, items } of results) {
    countries[country] = { count: items.length };
    for (const item of items) {
      const prev = byId.get(item._id);
      if (!prev || String(item.updatedAt ?? '') > String(prev.updatedAt ?? '')) byId.set(item._id, item);
    }
  }
  const airspaces = [...byId.values()].sort((a, b) => a._id.localeCompare(b._id));
  return {
    format: SNAPSHOT_FORMAT,
    source: 'openAIP Core API',
    fetchedAt: (meta.fetchedAt ?? new Date()).toISOString(),
    dataDate: newestUpdate(airspaces),
    countries,
    airspaces,
  };
}

/** Neuestes `updatedAt` aller Lufträume (= Datenstand), oder null. */
export function newestUpdate(airspaces) {
  let max = null;
  for (const a of airspaces) if (a.updatedAt && (!max || a.updatedAt > max)) max = a.updatedAt;
  return max;
}

/** Ländercodes eines Luftraums, immer als Array. */
export function countriesOf(airspace) {
  const c = airspace.country;
  return Array.isArray(c) ? c : c ? [c] : [];
}
