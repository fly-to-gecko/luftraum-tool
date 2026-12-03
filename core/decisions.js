// Entscheidungen = mehrere Bearbeitungsstände („Auswahlen“), jede mit eigener
// Löschliste und eigenem Exportnamen. Beispiel: „Hauptdatei“ ohne Sperrgebiete
// und „Sperrgebiete“ nur mit LS-R/LS-D/R. Alle stammen aus demselben Snapshot.
// Gespeichert in decisions.json im Sync-Ordner. Phase 1: Zuordnung über die
// openAIP-ID; Phase 2 ergänzt die Rückfall-Zuordnung über den Fingerabdruck.

import { fingerprint } from './fingerprint.js';

export const DECISIONS_FORMAT = 2;
export const DEFAULT_EXPORT = 'openaip-auswahl.txt';

const EXPORT_NAME_RE = /^[\w.\- ]+\.txt$/i;

export function isValidExportName(name) {
  return EXPORT_NAME_RE.test(String(name ?? '').trim());
}

/** Dateiname aus einem Anzeigenamen, z. B. "Sperrgebiete CH" → "sperrgebiete-ch.txt" */
export function exportNameFor(name) {
  const base = String(name ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${base || 'auswahl'}.txt`;
}

function newId(now) {
  return `sel-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function makeSelection({ name, exportName, removed = [], now = new Date() }) {
  return {
    id: newId(now),
    name,
    exportName,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    removed,
  };
}

export function emptyDecisions({ now = new Date(), exportName = DEFAULT_EXPORT } = {}) {
  return {
    format: DECISIONS_FORMAT,
    updatedAt: null,
    selections: [makeSelection({ name: 'Hauptdatei', exportName, now })],
  };
}

/** Einlesen, prüfen und ältere Formate übernehmen. */
export function parseDecisions(json, { exportName = DEFAULT_EXPORT } = {}) {
  const d = typeof json === 'string' ? JSON.parse(json) : json;
  if (!d || typeof d !== 'object') throw new Error('decisions.json hat ein unbekanntes Format');
  if (d.format > DECISIONS_FORMAT) {
    throw new Error(`decisions.json stammt von einer neueren Version (Format ${d.format})`);
  }
  if (d.format === 1 || (!d.selections && Array.isArray(d.removed))) {
    const base = emptyDecisions({ exportName, now: d.updatedAt ? new Date(d.updatedAt) : new Date() });
    base.updatedAt = d.updatedAt ?? null;
    base.selections[0].removed = d.removed;
    return parseDecisions(base);
  }
  if (!Array.isArray(d.selections) || !d.selections.length) {
    throw new Error('decisions.json enthält keine Bearbeitungsstände');
  }
  const names = new Set();
  for (const s of d.selections) {
    if (typeof s?.id !== 'string' || !Array.isArray(s.removed)) throw new Error('Bearbeitungsstand ohne ID oder Löschliste');
    if (!isValidExportName(s.exportName)) throw new Error(`Ungültiger Dateiname „${s.exportName}“`);
    const key = s.exportName.toLowerCase();
    if (names.has(key)) throw new Error(`Dateiname „${s.exportName}“ ist doppelt vergeben`);
    names.add(key);
    for (const r of s.removed) if (typeof r?.id !== 'string') throw new Error('Eintrag in der Löschliste ohne ID');
  }
  return d;
}

export function getSelection(decisions, id) {
  return decisions.selections.find((s) => s.id === id) ?? decisions.selections[0];
}

function replaceSelection(decisions, sel, now) {
  return {
    ...decisions,
    updatedAt: now.toISOString(),
    selections: decisions.selections.map((s) => (s.id === sel.id ? { ...sel, updatedAt: now.toISOString() } : s)),
  };
}

function checkExportName(decisions, exportName, exceptId) {
  if (!isValidExportName(exportName)) throw new Error('Dateiname muss auf .txt enden und darf keine Ordner enthalten.');
  const clash = decisions.selections.find((s) => s.id !== exceptId && s.exportName.toLowerCase() === exportName.trim().toLowerCase());
  if (clash) throw new Error(`„${exportName}“ wird schon von „${clash.name}“ verwendet.`);
}

/** Neuer Stand: leer (alles enthalten) oder als Kopie eines vorhandenen. */
export function addSelection(decisions, { name, exportName, copyFrom = null, now = new Date() }) {
  const n = String(name ?? '').trim();
  if (!n) throw new Error('Bitte einen Namen angeben.');
  const file = (exportName ?? exportNameFor(n)).trim();
  checkExportName(decisions, file);
  const src = copyFrom ? getSelection(decisions, copyFrom) : null;
  const sel = makeSelection({ name: n, exportName: file, removed: src ? src.removed.map((r) => ({ ...r })) : [], now });
  return { decisions: { ...decisions, updatedAt: now.toISOString(), selections: [...decisions.selections, sel] }, id: sel.id };
}

export function updateSelectionMeta(decisions, id, { name, exportName }, { now = new Date() } = {}) {
  const sel = getSelection(decisions, id);
  const next = { ...sel };
  if (name !== undefined) {
    if (!String(name).trim()) throw new Error('Bitte einen Namen angeben.');
    next.name = String(name).trim();
  }
  if (exportName !== undefined) {
    checkExportName(decisions, exportName, id);
    next.exportName = exportName.trim();
  }
  return replaceSelection(decisions, next, now);
}

export function deleteSelection(decisions, id, { now = new Date() } = {}) {
  if (decisions.selections.length <= 1) throw new Error('Der letzte Bearbeitungsstand kann nicht gelöscht werden.');
  return { ...decisions, updatedAt: now.toISOString(), selections: decisions.selections.filter((s) => s.id !== id) };
}

export function removedIds(selection) {
  return new Set(selection.removed.map((r) => r.id));
}

/** Mehrere Lufträume auf einmal entfernen (bereits entfernte werden übersprungen). */
export function removeAirspaces(decisions, selId, airspaces, { now = new Date(), reason = 'manuell' } = {}) {
  const sel = getSelection(decisions, selId);
  const ids = removedIds(sel);
  const added = [];
  for (const a of airspaces) {
    if (ids.has(a._id)) continue;
    ids.add(a._id);
    added.push({ ...fingerprint(a), removedAt: now.toISOString(), reason });
  }
  if (!added.length) return decisions;
  return replaceSelection(decisions, { ...sel, removed: [...sel.removed, ...added] }, now);
}

export function restoreAirspaces(decisions, selId, idList, { now = new Date() } = {}) {
  const sel = getSelection(decisions, selId);
  const drop = new Set(idList);
  const removed = sel.removed.filter((r) => !drop.has(r.id));
  if (removed.length === sel.removed.length) return decisions;
  return replaceSelection(decisions, { ...sel, removed }, now);
}

/** Original minus Löschliste des Stands. */
export function applySelection(airspaces, selection) {
  const ids = removedIds(selection);
  const kept = [];
  const removed = [];
  for (const a of airspaces) (ids.has(a._id) ? removed : kept).push(a);
  return { kept, removed };
}

/** Gemerkten Eintrag auf einen Luftraum der neuen Daten umhängen (Vorschlag übernommen). */
export function relinkEntry(decisions, selId, oldId, airspace, { now = new Date() } = {}) {
  const sel = getSelection(decisions, selId);
  if (sel.removed.some((r) => r.id === airspace._id)) {
    // schon entfernt → alter Eintrag ist überflüssig
    return restoreAirspaces(decisions, selId, [oldId], { now });
  }
  const removed = sel.removed.map((r) => (r.id === oldId
    ? { ...fingerprint(airspace), removedAt: r.removedAt, reason: r.reason, relinkedFrom: oldId, relinkedAt: now.toISOString() }
    : r));
  return replaceSelection(decisions, { ...sel, removed }, now);
}

// ---- Stand als eigene Datei sichern / laden ------------------------------------

export const STAND_FILE_KIND = 'luftraum-tool-bearbeitungsstand';

/** Ein Stand als eigenständige JSON-Datei (Sicherung auf dem PC). */
export function selectionToFile(selection, { snapshot = null, now = new Date() } = {}) {
  return {
    kind: STAND_FILE_KIND,
    version: 1,
    savedAt: now.toISOString(),
    data: snapshot ? { fetchedAt: snapshot.fetchedAt, dataDate: snapshot.dataDate, countries: Object.keys(snapshot.countries ?? {}) } : null,
    selection: { name: selection.name, exportName: selection.exportName, removed: selection.removed },
  };
}

/** Freien Dateinamen finden: name.txt → name-2.txt … */
function freeExportName(decisions, wanted) {
  const taken = new Set(decisions.selections.map((s) => s.exportName.toLowerCase()));
  if (!taken.has(wanted.toLowerCase())) return wanted;
  const base = wanted.replace(/\.txt$/i, '');
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}.txt`.toLowerCase())) return `${base}-${n}.txt`;
}

/** Gesicherten Stand als NEUEN Bearbeitungsstand übernehmen. */
export function selectionFromFile(decisions, json, { now = new Date() } = {}) {
  const f = typeof json === 'string' ? JSON.parse(json) : json;
  if (f?.kind !== STAND_FILE_KIND || !f.selection || !Array.isArray(f.selection.removed)) {
    throw new Error('Das ist keine Sicherung eines Bearbeitungsstands.');
  }
  if (f.version > 1) throw new Error('Die Sicherung stammt von einer neueren Version des Tools.');
  for (const r of f.selection.removed) if (typeof r?.id !== 'string') throw new Error('Eintrag ohne ID in der Sicherung.');
  const names = new Set(decisions.selections.map((s) => s.name));
  let name = String(f.selection.name || 'Geladener Stand').trim();
  if (names.has(name)) name = `${name} (geladen ${now.toISOString().slice(0, 10)})`;
  const wanted = isValidExportName(f.selection.exportName) ? f.selection.exportName.trim() : exportNameFor(name);
  const sel = makeSelection({ name, exportName: freeExportName(decisions, wanted), removed: f.selection.removed, now });
  return { decisions: { ...decisions, updatedAt: now.toISOString(), selections: [...decisions.selections, sel] }, id: sel.id };
}
