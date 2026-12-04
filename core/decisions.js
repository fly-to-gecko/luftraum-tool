// Entscheidungen = mehrere Bearbeitungsstände („Auswahlen“), jede mit eigener
// Löschliste und eigenem Exportnamen. Beispiel: „Hauptdatei“ ohne Sperrgebiete
// und „Sperrgebiete“ nur mit LS-R/LS-D/R. Alle stammen aus demselben Snapshot.
// Gespeichert in decisions.json im Sync-Ordner. Phase 1: Zuordnung über die
// openAIP-ID; Phase 2 ergänzt die Rückfall-Zuordnung über den Fingerabdruck.

import { fingerprint } from './fingerprint.js';

export const DECISIONS_FORMAT = 2;
export const DEFAULT_EXPORT = 'openaip-auswahl.txt';
export const DEFAULT_AIRPORT_EXPORT = 'openaip-flugplaetze.cup';

/** Art eines Bearbeitungsstands: Lufträume → OpenAir (.txt), Flugplätze → SeeYou (.cup). */
export const KIND_EXT = Object.freeze({ airspace: 'txt', airport: 'cup' });

export function kindOf(selection) {
  return selection?.kind === 'airport' ? 'airport' : 'airspace';
}

/** Standard-Unterordner im XCSoar-Ordner je Art. */
export const DEFAULT_DIR = Object.freeze({ airspace: 'airspace', airport: 'waypoints' });

/**
 * Zielordner eines Stands relativ zum XCSoar-Ordner ('' = der XCSoar-Ordner selbst).
 * Ohne Angabe: Standard je Art.
 */
export function exportDirOf(selection) {
  return typeof selection?.exportDir === 'string' ? selection.exportDir : DEFAULT_DIR[kindOf(selection)];
}

/** Relativen Ordnerpfad prüfen und vereinheitlichen ("a/b", ohne .., ohne führenden /). */
export function normalizeDir(dir) {
  const parts = String(dir ?? '').split(/[\\/]+/).filter(Boolean);
  if (parts.some((p) => p === '.' || p === '..')) throw new Error(`Ungültiger Ordner: ${dir}`);
  return parts.join('/');
}

/** Erlaubte Endungen je Art; Flugplätze auch als CUPX (mit Bildern, z. B. für LX9000/SeeYou). */
export const KIND_EXTS = Object.freeze({ airspace: ['txt'], airport: ['cup', 'cupx'] });

export function isValidExportName(name, kind = 'airspace') {
  const n = String(name ?? '').trim().toLowerCase();
  return /^[\w.\- ]+$/.test(n) && (KIND_EXTS[kind] ?? ['txt']).some((e) => n.endsWith(`.${e}`));
}

/** Dateiname aus einem Anzeigenamen, z. B. "Sperrgebiete CH" → "sperrgebiete-ch.txt" */
export function exportNameFor(name, kind = 'airspace') {
  const base = String(name ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/ß/g, 'ss').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${base || 'auswahl'}.${KIND_EXT[kind] ?? 'txt'}`;
}

function newId(now) {
  return `sel-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function makeSelection({ name, exportName, removed = [], kind = 'airspace', now = new Date() }) {
  return {
    id: newId(now),
    kind,
    name,
    exportName,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    removed,
  };
}

export function emptyDecisions({ now = new Date(), exportName = DEFAULT_EXPORT } = {}) {
  return ensureDefaults({
    format: DECISIONS_FORMAT,
    updatedAt: null,
    selections: [makeSelection({ name: 'Hauptdatei', exportName, now })],
  }, { now });
}

/** Sorgt dafür, dass es mindestens einen Luftraum- und einen Flugplatz-Stand gibt. */
export function ensureDefaults(decisions, { now = new Date() } = {}) {
  const sels = decisions.selections;
  const add = [];
  if (!sels.some((x) => kindOf(x) === 'airspace')) add.push(makeSelection({ name: 'Hauptdatei', exportName: DEFAULT_EXPORT, now }));
  if (!sels.some((x) => kindOf(x) === 'airport')) {
    const taken = new Set(sels.map((x) => x.exportName.toLowerCase()));
    let file = DEFAULT_AIRPORT_EXPORT;
    for (let n = 2; taken.has(file); n++) file = `openaip-flugplaetze-${n}.cup`;
    add.push(makeSelection({ name: 'Flugplätze', exportName: file, kind: 'airport', now }));
  }
  return add.length ? { ...decisions, selections: [...sels, ...add] } : decisions;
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
  for (const x of d.selections ?? []) if (x && !x.kind) x.kind = 'airspace';
  if (!Array.isArray(d.selections) || !d.selections.length) {
    throw new Error('decisions.json enthält keine Bearbeitungsstände');
  }
  const names = new Set();
  for (const s of d.selections) {
    if (typeof s?.id !== 'string' || !Array.isArray(s.removed)) throw new Error('Bearbeitungsstand ohne ID oder Löschliste');
    if (!isValidExportName(s.exportName, kindOf(s))) throw new Error(`Ungültiger Dateiname „${s.exportName}“`);
    const key = s.exportName.toLowerCase();
    if (names.has(key)) throw new Error(`Dateiname „${s.exportName}“ ist doppelt vergeben`);
    names.add(key);
    for (const r of s.removed) if (typeof r?.id !== 'string') throw new Error('Eintrag in der Löschliste ohne ID');
  }
  return ensureDefaults(d);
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

function checkExportName(decisions, exportName, exceptId, kind = 'airspace') {
  if (!isValidExportName(exportName, kind)) {
    throw new Error(`Dateiname muss auf ${(KIND_EXTS[kind] ?? ['txt']).map((e) => `.${e}`).join(' oder ')} enden und darf keine Ordner enthalten.`);
  }
  const clash = decisions.selections.find((s) => s.id !== exceptId && s.exportName.toLowerCase() === exportName.trim().toLowerCase());
  if (clash) throw new Error(`„${exportName}“ wird schon von „${clash.name}“ verwendet.`);
}

/** Neuer Stand: leer (alles enthalten) oder als Kopie eines vorhandenen. */
export function addSelection(decisions, { name, exportName, copyFrom = null, kind = 'airspace', now = new Date() }) {
  const n = String(name ?? '').trim();
  if (!n) throw new Error('Bitte einen Namen angeben.');
  const src = copyFrom ? getSelection(decisions, copyFrom) : null;
  const k = src ? kindOf(src) : kind;
  const file = (exportName ?? exportNameFor(n, k)).trim();
  checkExportName(decisions, file, null, k);
  const sel = makeSelection({ name: n, exportName: file, kind: k, removed: src ? src.removed.map((r) => ({ ...r })) : [], now });
  return { decisions: { ...decisions, updatedAt: now.toISOString(), selections: [...decisions.selections, sel] }, id: sel.id };
}

export function updateSelectionMeta(decisions, id, { name, exportName, exportDir, pictures }, { now = new Date() } = {}) {
  const sel = getSelection(decisions, id);
  const next = { ...sel };
  if (name !== undefined) {
    if (!String(name).trim()) throw new Error('Bitte einen Namen angeben.');
    next.name = String(name).trim();
  }
  if (exportName !== undefined) {
    checkExportName(decisions, exportName, id, kindOf(sel));
    next.exportName = exportName.trim();
  }
  if (pictures === false) delete next.pictures; // Bilder für XCSoar (Details-Datei) mitschreiben
  else if (pictures === true) next.pictures = true;
  if (exportDir === null) delete next.exportDir; // zurück zum Standard
  else if (exportDir !== undefined) next.exportDir = normalizeDir(exportDir);
  return replaceSelection(decisions, next, now);
}

export function deleteSelection(decisions, id, { now = new Date() } = {}) {
  const kind = kindOf(getSelection(decisions, id));
  if (decisions.selections.filter((x) => kindOf(x) === kind).length <= 1) {
    throw new Error(`Der letzte ${kind === 'airport' ? 'Flugplatz' : 'Luftraum'}-Stand kann nicht gelöscht werden.`);
  }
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
    selection: {
      kind: kindOf(selection), name: selection.name, exportName: selection.exportName,
      ...(typeof selection.exportDir === 'string' ? { exportDir: selection.exportDir } : {}),
      removed: selection.removed,
    },
  };
}

/** Freien Dateinamen finden: name.txt → name-2.txt … */
function freeExportName(decisions, wanted) {
  const taken = new Set(decisions.selections.map((s) => s.exportName.toLowerCase()));
  if (!taken.has(wanted.toLowerCase())) return wanted;
  const ext = wanted.match(/\.(\w+)$/)?.[1] ?? 'txt';
  const base = wanted.replace(/\.\w+$/, '');
  for (let n = 2; ; n++) if (!taken.has(`${base}-${n}.${ext}`.toLowerCase())) return `${base}-${n}.${ext}`;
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
  const kind = kindOf(f.selection);
  const wanted = isValidExportName(f.selection.exportName, kind) ? f.selection.exportName.trim() : exportNameFor(name, kind);
  const sel = makeSelection({ name, kind, exportName: freeExportName(decisions, wanted), removed: f.selection.removed, now });
  if (typeof f.selection.exportDir === 'string') sel.exportDir = normalizeDir(f.selection.exportDir);
  return { decisions: { ...decisions, updatedAt: now.toISOString(), selections: [...decisions.selections, sel] }, id: sel.id };
}
