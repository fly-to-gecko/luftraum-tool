// Snapshot = unveränderte openAIP-Rohdaten mehrerer Länder plus Metadaten.
// Lufträume an Grenzen können mehreren Ländern zugeordnet sein (country als
// Array) und kommen dann bei mehreren Länderabfragen vor – sie werden hier
// über die openAIP-ID zusammengeführt.

export const SNAPSHOT_FORMAT = 2; // 2: zusätzlich Flugplätze (airports)

function mergeById(lists) {
  const byId = new Map();
  for (const list of lists) {
    for (const item of list) {
      const prev = byId.get(item._id);
      if (!prev || String(item.updatedAt ?? '') > String(prev.updatedAt ?? '')) byId.set(item._id, item);
    }
  }
  return [...byId.values()].sort((a, b) => a._id.localeCompare(b._id));
}

/**
 * @param {{ country: string, items: object[], airports?: object[], fetchedAt?: string }[]} results Ergebnisse je Land
 *   items = Lufträume, airports = Flugplätze (fehlt bei sehr alten Ständen)
 * @param {{ fetchedAt?: Date }} [meta]
 */
export function buildSnapshot(results, meta = {}) {
  const fetchedAt = (meta.fetchedAt ?? new Date()).toISOString();
  const countries = {};
  for (const { country, items, airports, fetchedAt: cf } of results) {
    countries[country] = { count: items.length, fetchedAt: cf ?? fetchedAt };
    if (Array.isArray(airports)) countries[country].airportCount = airports.length;
  }
  const airspaces = mergeById(results.map((r) => r.items));
  const airports = mergeById(results.map((r) => r.airports ?? []));
  return {
    format: SNAPSHOT_FORMAT,
    source: 'openAIP Core API',
    fetchedAt,
    dataDate: newestUpdate([...airspaces, ...airports]),
    countries,
    airspaces,
    airports,
  };
}

/** Enthält der Snapshot für dieses Land schon Flugplätze? (ältere Snapshots: nein) */
export function hasAirports(snapshot, country) {
  return Number.isInteger(snapshot?.countries?.[country]?.airportCount);
}

/** Abrufzeit eines Landes im Snapshot (ältere Snapshots: Gesamt-Abrufzeit). */
export function countryFetchedAt(snapshot, country) {
  return snapshot?.countries?.[country]?.fetchedAt ?? snapshot?.fetchedAt ?? null;
}

/**
 * Neuen Snapshot bilden: `keep` Länder aus dem alten übernehmen, `fresh` neu
 * geladene Ergebnisse dazu. Länder, die weder in keep noch in fresh sind, fallen weg.
 */
export function mergeSnapshot(prev, keep, fresh, meta = {}) {
  const results = [];
  for (const c of keep) {
    if (!prev?.countries?.[c]) continue;
    const items = prev.airspaces.filter((a) => countriesOf(a).includes(c));
    const r = { country: c, items, fetchedAt: countryFetchedAt(prev, c) };
    if (hasAirports(prev, c)) r.airports = (prev.airports ?? []).filter((a) => countriesOf(a).includes(c));
    results.push(r);
  }
  return buildSnapshot([...results, ...fresh], meta);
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
