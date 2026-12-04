// Änderungen zwischen zwei Datenständen: neu, geändert, weggefallen.
// openAIP vergibt bei Re-Importen neue IDs – solche Einträge werden über den
// Fingerabdruck wiedererkannt und nicht als „neu“ plus „weggefallen“ gezählt.

import { fingerprint, geometryHash } from './fingerprint.js';
import { findMatches } from './match.js';
import { countriesOf } from './snapshot.js';
import { describeRunways } from './airports.js';

export const CHANGES_FORMAT = 1;

const VOLATILE = new Set(['_id', '__v', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'dataIngestion']);

/** JSON mit sortierten Schlüsseln, ohne Verwaltungsfelder (IDs, Zeitstempel). */
export function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).filter((k) => !VOLATILE.has(k)).sort()
      .map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

const freqs = (a) => (a.frequencies ?? []).map((f) => `${f.value} ${f.name ?? ''}`).sort();

/** Verglichene Merkmale je Art: [Bezeichnung, Wert]. */
export const DIFF_FIELDS = Object.freeze({
  airspace: [
    ['Name', (a) => a.name],
    ['Art', (a) => a.type],
    ['Klasse', (a) => a.icaoClass],
    ['Untergrenze', (a) => a.lowerLimit],
    ['Obergrenze', (a) => a.upperLimit],
    ['Form', (a) => geometryHash(a)],
    ['Funk', freqs],
    ['Transponder', (a) => a.transponderSettings],
    ['Zeiten', (a) => a.hoursOfOperation],
    ['Aktivierung', (a) => [a.activity, a.onDemand, a.onRequest, a.byNotam]],
  ],
  airport: [
    ['Name', (a) => a.name],
    ['ICAO', (a) => a.icaoCode],
    ['Art', (a) => a.type],
    ['Lage', (a) => (a.geometry?.coordinates ?? []).map((v) => Math.round(v * 1e4))],
    ['Höhe', (a) => a.elevation?.value],
    ['Pisten', (a) => describeRunways(a)],
    ['Funk', freqs],
    ['Startarten', (a) => [a.services?.gliderTowing, a.winchOnly]],
    ['PPR/privat', (a) => [a.ppr, a.private]],
  ],
});

/** Welche Merkmale unterscheiden sich? */
export function changedFields(prev, next, kind) {
  return DIFF_FIELDS[kind].filter(([, get]) => stable(get(prev)) !== stable(get(next))).map(([label]) => label);
}

/**
 * @param {object[]} prevItems  alter Stand
 * @param {object[]} nextItems  neuer Stand
 * @param {{ kind: 'airspace'|'airport', countries: Iterable<string>, fingerprints?: object[] }} opts
 *   countries: nur Länder vergleichen, die in beiden Ständen geladen sind
 * @returns {{ added: string[], changed: { id: string, fields: string[] }[],
 *   removed: { id: string, name: string, country: string[] }[], relinked: Record<string, string> }}
 */
export function diffItems(prevItems, nextItems, { kind, countries, fingerprints = null }) {
  const scope = new Set(countries);
  const inScope = (a) => countriesOf(a).some((c) => scope.has(c));
  const nextById = new Map(nextItems.map((a) => [a._id, a]));
  const prevById = new Map(prevItems.map((a) => [a._id, a]));

  const changed = [];
  for (const p of prevItems) {
    const n = nextById.get(p._id);
    if (!n || !inScope(n)) continue;
    const fields = changedFields(p, n, kind);
    if (fields.length) changed.push({ id: n._id, fields });
  }

  const gone = prevItems.filter((a) => inScope(a) && !nextById.has(a._id));
  const fresh = new Set(nextItems.filter((a) => inScope(a) && !prevById.has(a._id)).map((a) => a._id));
  const relinked = {};
  if (gone.length && fresh.size) {
    const exclude = new Set(nextItems.filter((a) => !fresh.has(a._id)).map((a) => a._id));
    const { matches } = findMatches(gone.map(fingerprint), nextItems, { fingerprints, exclude });
    for (const m of matches) {
      const p = prevById.get(m.entry.id);
      const n = nextItems[m.index];
      relinked[p._id] = n._id;
      fresh.delete(n._id);
      const fields = changedFields(p, n, kind);
      if (fields.length) changed.push({ id: n._id, fields });
    }
  }
  return {
    added: [...fresh],
    changed,
    removed: gone.filter((a) => !(a._id in relinked)).map((a) => ({ id: a._id, name: a.name, country: countriesOf(a) })),
    relinked,
  };
}

/**
 * Neue Änderungen zu noch nicht abgehakten hinzufügen (z. B. heute DE, morgen FR geladen).
 * @param {object|undefined} old  bisherige Änderungen einer Art
 * @param {object} fresh          Ergebnis von diffItems
 * @param {Set<string>} present   IDs im neuen Stand
 */
export function mergeChanges(old, fresh, present) {
  if (!old) return { added: fresh.added, changed: fresh.changed, removed: fresh.removed };
  const re = (id) => fresh.relinked?.[id] ?? id;
  const added = new Set([...old.added.map(re), ...fresh.added].filter((id) => present.has(id)));
  const changed = new Map();
  for (const c of [...old.changed.map((c) => ({ ...c, id: re(c.id) })), ...fresh.changed]) {
    if (!present.has(c.id) || added.has(c.id)) continue;
    changed.set(c.id, [...new Set([...(changed.get(c.id) ?? []), ...c.fields])]);
  }
  // Was seit dem Bezugsstand neu war und jetzt wieder weg ist, taucht gar nicht auf
  const wasAdded = new Set(old.added);
  const removed = new Map();
  for (const r of [...old.removed, ...fresh.removed]) if (!wasAdded.has(r.id) && !present.has(r.id)) removed.set(r.id, r);
  return { added: [...added], changed: [...changed].map(([id, fields]) => ({ id, fields })), removed: [...removed.values()] };
}

export function emptyChanges() {
  return { added: [], changed: [], removed: [] };
}

export function countChanges(c) {
  return (c?.added.length ?? 0) + (c?.changed.length ?? 0) + (c?.removed.length ?? 0);
}
