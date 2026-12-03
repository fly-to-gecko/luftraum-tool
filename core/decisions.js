// Löschliste = deine Entscheidungen. Wird getrennt vom Snapshot gespeichert
// (decisions.json im Sync-Ordner). Phase 1: Zuordnung über die openAIP-ID;
// Phase 2 ergänzt die Rückfall-Zuordnung über den Fingerabdruck.

import { fingerprint } from './fingerprint.js';

export const DECISIONS_FORMAT = 1;

export function emptyDecisions() {
  return { format: DECISIONS_FORMAT, updatedAt: null, removed: [] };
}

/** Eingelesene Daten prüfen; Unbekanntes bleibt erhalten (vorwärtskompatibel). */
export function parseDecisions(json) {
  const d = typeof json === 'string' ? JSON.parse(json) : json;
  if (!d || typeof d !== 'object' || !Array.isArray(d.removed)) {
    throw new Error('decisions.json hat ein unbekanntes Format');
  }
  if (d.format > DECISIONS_FORMAT) {
    throw new Error(`decisions.json stammt von einer neueren Version (Format ${d.format})`);
  }
  for (const r of d.removed) {
    if (typeof r?.id !== 'string') throw new Error('Eintrag in der Löschliste ohne ID');
  }
  return d;
}

export function removedIds(decisions) {
  return new Set(decisions.removed.map((r) => r.id));
}

/** Gibt ein neues Objekt zurück (unveränderliche Updates erleichtern Undo/Speichern). */
export function removeAirspace(decisions, airspace, { now = new Date(), reason = 'manuell' } = {}) {
  if (removedIds(decisions).has(airspace._id)) return decisions;
  const entry = { ...fingerprint(airspace), removedAt: now.toISOString(), reason };
  return { ...decisions, updatedAt: now.toISOString(), removed: [...decisions.removed, entry] };
}

export function restoreAirspace(decisions, id, { now = new Date() } = {}) {
  const removed = decisions.removed.filter((r) => r.id !== id);
  if (removed.length === decisions.removed.length) return decisions;
  return { ...decisions, updatedAt: now.toISOString(), removed };
}

/** Original minus Löschliste. */
export function applyDecisions(airspaces, decisions) {
  const ids = removedIds(decisions);
  const kept = [];
  const removed = [];
  for (const a of airspaces) (ids.has(a._id) ? removed : kept).push(a);
  return { kept, removed };
}
