// Gemerkte Löschungen in neuen Daten wiederfinden. openAIP vergibt bei
// Re-Importen neue IDs; deshalb wird über den Fingerabdruck zugeordnet.
// Ergebnis sind VORSCHLÄGE – entschieden wird in der Oberfläche.

import { fingerprint } from './fingerprint.js';

const R = 6371.0088;

export function distanceKm(a, b) {
  if (!a || !b) return Infinity;
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}

export function normalizeName(name) {
  return String(name ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const sameLimit = (x, y) => JSON.stringify(x ?? null) === JSON.stringify(y ?? null);

/**
 * Bewertung, wie gut ein Luftraum (Fingerabdruck `f`) zu einem gemerkten Eintrag `e` passt.
 * @returns {{ score: number, quality: 'sicher'|'wahrscheinlich', reason: string } | null}
 */
export function scoreMatch(e, f) {
  // Flugplätze: gleicher ICAO-Code in der Nähe ist eindeutig (auch wenn sich die Art ändert)
  if (e.icaoCode && e.icaoCode === f.icaoCode && distanceKm(e.centroid, f.centroid) < 5) {
    return { score: 1, quality: 'sicher', reason: 'gleicher ICAO-Code' };
  }
  if (e.type !== f.type) return null;
  const sameName = normalizeName(e.name) === normalizeName(f.name);
  const limits = sameLimit(e.lowerLimit, f.lowerLimit) && sameLimit(e.upperLimit, f.upperLimit);
  if (e.geomHash && e.geomHash === f.geomHash) {
    return { score: sameName ? 1 : 0.95, quality: 'sicher', reason: sameName ? 'gleiche Form und Name' : 'gleiche Form, neuer Name' };
  }
  const dist = distanceKm(e.centroid, f.centroid);
  const points = e.points === 1 && f.points === 1; // beide Punkte (Flugplätze): Fläche zählt nicht
  const ratio = points ? 1
    : e.areaKm2 > 0 && f.areaKm2 > 0 ? Math.min(e.areaKm2, f.areaKm2) / Math.max(e.areaKm2, f.areaKm2) : 0;
  if (sameName && dist < 2 && ratio > 0.8) {
    return limits
      ? { score: 0.9, quality: 'sicher', reason: 'gleicher Name, Form fast gleich' }
      : { score: 0.8, quality: 'wahrscheinlich', reason: 'gleicher Name, Höhen geändert' };
  }
  if (sameName && dist < 20) return { score: 0.7, quality: 'wahrscheinlich', reason: 'gleicher Name, Form geändert' };
  if (!sameName && dist < 1 && ratio > 0.9) return { score: 0.6, quality: 'wahrscheinlich', reason: 'gleiche Lage, anderer Name' };
  return null;
}

/**
 * @param {object[]} entries Einträge der Löschliste, deren ID nicht (mehr) in den Daten ist
 * @param {object[]} airspaces aktuelle Lufträume
 * @param {{ fingerprints?: object[], exclude?: Set<string> }} opts
 *   fingerprints: vorberechnet (gleiche Reihenfolge wie airspaces), exclude: IDs, die nicht vorgeschlagen werden sollen
 * @returns {{ matches: { entry: object, index: number, score: number, quality: string, reason: string }[], unmatched: object[] }}
 */
export function findMatches(entries, airspaces, { fingerprints = null, exclude = new Set() } = {}) {
  const fps = fingerprints ?? airspaces.map(fingerprint);
  const byType = new Map();
  fps.forEach((f, i) => {
    if (exclude.has(f.id)) return;
    if (!byType.has(f.type)) byType.set(f.type, []);
    byType.get(f.type).push(i);
  });

  const byIcao = new Map();
  fps.forEach((f, i) => { if (f.icaoCode && !exclude.has(f.id)) byIcao.set(f.icaoCode, [...(byIcao.get(f.icaoCode) ?? []), i]); });
  const candidates = [];
  for (const e of entries) {
    const pool = new Set([...(byType.get(e.type) ?? []), ...(e.icaoCode ? byIcao.get(e.icaoCode) ?? [] : [])]);
    for (const i of pool) {
      const m = scoreMatch(e, fps[i]);
      if (m) candidates.push({ entry: e, index: i, ...m });
    }
  }
  // Beste Paare zuerst; jeder Luftraum und jeder Eintrag nur einmal
  candidates.sort((a, b) => b.score - a.score || distanceKm(a.entry.centroid, fps[a.index].centroid) - distanceKm(b.entry.centroid, fps[b.index].centroid));
  const usedEntry = new Set();
  const usedIndex = new Set();
  const matches = [];
  for (const c of candidates) {
    if (usedEntry.has(c.entry.id) || usedIndex.has(c.index)) continue;
    usedEntry.add(c.entry.id);
    usedIndex.add(c.index);
    matches.push(c);
  }
  return { matches, unmatched: entries.filter((e) => !usedEntry.has(e.id)) };
}
