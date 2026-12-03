// Oberfläche der PC-Anwendung (Phase 1). Verbindet Speicher, Kern und Karte.

import { AirspaceMap } from './map.js';
import {
  PATHS, snapshotPath, hasFolderAccess, loadSavedFolder, pickFolder, folderPermission,
  FolderStore, BrowserStore,
} from './storage.js';
import { fetchCountryAirspaces } from '../core/openaip.js';
import { buildSnapshot, countriesOf } from '../core/snapshot.js';
import { writeOpenAir } from '../core/openair.js';
import { airacCycle, cyclesStartedSince } from '../core/airac.js';
import {
  emptyDecisions, parseDecisions, removeAirspace, restoreAirspace, applyDecisions, removedIds,
} from '../core/decisions.js';
import {
  CATEGORY_STYLE, HIGHLIGHT_FILTERS, colorCategory, describeLimit, describeType, describeClass,
  highlightMatches, isCtr, limitFeet,
} from '../core/categories.js';

const COUNTRIES = [
  ['DE', 'Deutschland', true], ['AT', 'Österreich', true], ['CH', 'Schweiz', true],
  ['FR', 'Frankreich', true], ['IT', 'Italien', true], ['CZ', 'Tschechien', true],
  ['PL', 'Polen', true], ['NL', 'Niederlande', true], ['BE', 'Belgien', true],
  ['LU', 'Luxemburg', true], ['DK', 'Dänemark', false],
];
const DEFAULT_EXPORT = 'openaip-auswahl.txt';
const LIST_LIMIT = 400;

// ---- Zustand ------------------------------------------------------------------

const state = {
  store: null,          // FolderStore | BrowserStore
  snapshot: null,       // { fetchedAt, dataDate, countries, airspaces }
  airspaces: [],        // = snapshot.airspaces (Index = Feature-ID auf der Karte)
  decisions: emptyDecisions(),
  removed: new Set(),   // openAIP-IDs
  hits: null,           // Set<number> | null
  conflicts: [],
};

const $ = (id) => document.getElementById(id);

/** Kleiner DOM-Helfer; Texte werden nie als HTML interpretiert. */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const settings = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(`luftraum-tool.${key}`)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) { localStorage.setItem(`luftraum-tool.${key}`, JSON.stringify(value)); },
};

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) : '–');

function setStatus(el, text, isError = false) {
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function banner(text) {
  const b = $('banner');
  b.hidden = !text;
  b.textContent = text ?? '';
}

// ---- Karte --------------------------------------------------------------------

let map;
try {
  map = new AirspaceMap($('map'), {
    basemap: settings.get('basemap', 'topo'),
    onClick: (indices, lngLat) => showAt(indices, lngLat),
  });
  map.onPopupClose(() => map.select(null));
} catch (err) {
  // Ohne WebGL2 keine Karte – Laden, Listen, Filter und Export gehen trotzdem.
  console.error(err);
  map = new Proxy({}, { get: (_, k) => (k === 'ready' ? Promise.resolve() : () => {}) });
  queueMicrotask(() => banner('Die Karte kann hier nicht angezeigt werden (kein WebGL2). '
    + 'Laden, Listen, Filter und Export funktionieren trotzdem.'));
}

// ---- Laden & Speichern ------------------------------------------------------------

async function useStore(store) {
  state.store = store;
  $('folder-label').textContent = store.label;
  $('btn-reconnect').hidden = true;

  if (store.kind === 'folder' && !(await store.looksLikeXcsoar())) {
    banner(`„${store.label}“ sieht nicht wie ein XCSoar-Ordner aus (kein airspace/, profiles/ …). Bitte prüfen.`);
  }

  const decText = await store.readText(PATHS.decisions);
  try {
    state.decisions = decText ? parseDecisions(decText) : emptyDecisions();
  } catch (err) {
    state.decisions = emptyDecisions();
    banner(`Löschliste konnte nicht gelesen werden: ${err.message}. Es wird nichts überschrieben, bis du etwas änderst.`);
  }

  state.conflicts = [
    ...(await store.list(PATHS.toolDir)).map((n) => `${PATHS.toolDir}/${n}`),
    ...(await store.list(PATHS.airspaceDir)).map((n) => `${PATHS.airspaceDir}/${n}`),
  ].filter((n) => n.includes('.sync-conflict'));
  if (state.conflicts.length) {
    banner(`Syncthing-Konflikt: ${state.conflicts.join(', ')}. PC und Handy haben gleichzeitig geändert – bitte prüfen und die Konfliktdatei danach löschen.`);
  }

  const snaps = (await store.list(PATHS.toolDir)).filter((n) => /^snapshot-\d{4}-\d{2}-\d{2}\.json$/.test(n));
  if (snaps.length) {
    const name = snaps[snaps.length - 1];
    setStatus($('fetch-status'), `Lese ${name} …`);
    const text = await store.readText(`${PATHS.toolDir}/${name}`);
    await setSnapshot(JSON.parse(text));
    setStatus($('fetch-status'), `Geladen: ${name}`);
  } else {
    setStatus($('fetch-status'), 'Noch kein Snapshot im Ordner – Länder wählen und „Von openAIP laden“.');
  }
  renderRemoved();
}

async function connectFolder(handle, request) {
  if (!(await folderPermission(handle, request))) {
    $('folder-label').textContent = `${handle.name} (Zugriff nicht erteilt)`;
    $('btn-reconnect').hidden = false;
    return;
  }
  await useStore(new FolderStore(handle));
}

let saveTimer = null;
function saveDecisionsSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await state.store.writeText(PATHS.decisions, JSON.stringify(state.decisions, null, 1));
    } catch (err) {
      banner(`Löschliste konnte nicht gespeichert werden: ${err.message}`);
    }
  }, 400);
}

async function setSnapshot(snapshot) {
  state.snapshot = snapshot;
  state.airspaces = snapshot.airspaces ?? [];
  state.removed = removedIds(state.decisions);
  map.closePopup();
  await map.setAirspaces(state.airspaces, state.removed);
  map.zoomToAll();
  renderSnapshotInfo();
  applyHighlight();
  renderRemoved();
}

function renderSnapshotInfo() {
  const s = state.snapshot;
  if (!s) return;
  $('snap-date').textContent = fmtDate(s.dataDate);
  $('snap-fetched').textContent = fmtDate(s.fetchedAt);
  const now = airacCycle();
  const since = cyclesStartedSince(s.fetchedAt);
  $('snap-airac').textContent = since
    ? `${airacCycle(s.fetchedAt).id} → jetzt ${now.id} (${since} neue${since > 1 ? '' : 'r'} Zyklus/Zyklen)`
    : `${now.id} (aktuell)`;
  const removed = state.airspaces.filter((a) => state.removed.has(a._id)).length;
  $('snap-count').textContent = `${state.airspaces.length} (${Object.keys(s.countries ?? {}).join(', ')}), ${removed} entfernt`;
}

// ---- openAIP-Abruf ------------------------------------------------------------

async function fetchFromOpenAip() {
  const apiKey = $('api-key').value.trim();
  const countries = [...document.querySelectorAll('#countries input:checked')].map((i) => i.value);
  const status = $('fetch-status');
  if (!state.store) return setStatus(status, 'Bitte zuerst den XCSoar-Ordner wählen.', true);
  if (!apiKey) return setStatus(status, 'Bitte zuerst den openAIP-API-Schlüssel eintragen.', true);
  if (!countries.length) return setStatus(status, 'Bitte mindestens ein Land wählen.', true);

  $('btn-fetch').disabled = true;
  try {
    const results = [];
    for (const c of countries) {
      results.push(await fetchCountryAirspaces(c, {
        apiKey, pageDelayMs: 300,
        onProgress: ({ page, totalPages, loaded }) =>
          setStatus(status, `${c}: Seite ${page}/${totalPages ?? '?'} – ${loaded} Lufträume\n(${results.length + 1} von ${countries.length} Ländern)`),
      }));
    }
    const snapshot = buildSnapshot(results);
    const path = snapshotPath(snapshot.fetchedAt.slice(0, 10));
    const where = await state.store.writeText(path, JSON.stringify(snapshot));
    await setSnapshot(snapshot);
    setStatus(status, `${snapshot.airspaces.length} Lufträume geladen.\n${where ? `Gespeichert: ${where}` : 'Ohne Ordner nicht gespeichert.'}`);
  } catch (err) {
    setStatus(status, `Fehler: ${err.message}`, true);
  } finally {
    $('btn-fetch').disabled = false;
  }
}

// ---- Klick-Info ----------------------------------------------------------------

function swatch(a) {
  return h('span', { class: 'swatch', style: `background:${CATEGORY_STYLE[colorCategory(a)].color}` });
}

function limitsText(a) {
  return `${describeLimit(a.lowerLimit)} – ${describeLimit(a.upperLimit)}`;
}

function showAt(indices, lngLat) {
  if (!indices.length) {
    map.closePopup();
    return;
  }
  if (indices.length === 1) return showInfo(indices[0], lngLat);

  const sorted = [...indices].sort((x, y) => limitFeet(state.airspaces[x].lowerLimit) - limitFeet(state.airspaces[y].lowerLimit));
  const el = h('div', { class: 'pick' },
    h('h3', {}, `${indices.length} Lufträume an dieser Stelle`),
    h('ul', {}, sorted.map((i) => {
      const a = state.airspaces[i];
      return h('li', {},
        h('button', { class: 'link', type: 'button', onclick: () => showInfo(i, lngLat) }, swatch(a), a.name),
        h('span', { class: 'meta' }, `${describeType(a)} · ${limitsText(a)}${state.removed.has(a._id) ? ' · entfernt' : ''}`));
    })));
  map.select(null);
  map.popup(lngLat, el);
}

function showInfo(index, lngLat) {
  const a = state.airspaces[index];
  const removed = state.removed.has(a._id);
  const rows = [
    ['Typ', describeType(a)],
    ['Klasse', describeClass(a)],
    ['Untergrenze', describeLimit(a.lowerLimit)],
    ['Obergrenze', describeLimit(a.upperLimit)],
    ['Land', countriesOf(a).join(', ') || '–'],
    ['Geändert', fmtDate(a.updatedAt)],
    ['openAIP-ID', a._id],
  ];
  const el = h('div', { class: 'info' },
    h('h3', {}, swatch(a), a.name, isCtr(a) ? h('span', { class: 'tag' }, 'geschützt') : null,
      removed ? h('span', { class: 'tag removed' }, 'entfernt') : null),
    h('table', {}, rows.map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v)))),
    h('div', { class: 'actions' },
      removed
        ? h('button', { type: 'button', onclick: () => restore(index, lngLat) }, 'Wiederherstellen')
        : h('button', { type: 'button', class: 'danger', onclick: () => remove(index, lngLat) }, 'Entfernen'),
      h('button', { type: 'button', onclick: () => map.zoomTo(index) }, 'Hinzoomen')));
  map.popup(lngLat, el);
  map.select(index);
}

// ---- Entfernen / Wiederherstellen ------------------------------------------------

function remove(index, lngLat) {
  const a = state.airspaces[index];
  if (isCtr(a) && !confirm(`„${a.name}“ ist eine Kontrollzone (CTR).\n\nWirklich aus der XCSoar-Datei entfernen?`)) return;
  state.decisions = removeAirspace(state.decisions, a);
  state.removed.add(a._id);
  map.setRemoved(index, true);
  afterChange();
  if (lngLat) showInfo(index, lngLat);
}

function restore(index, lngLat) {
  const a = state.airspaces[index];
  state.decisions = restoreAirspace(state.decisions, a._id);
  state.removed.delete(a._id);
  if (index >= 0) map.setRemoved(index, false);
  afterChange();
  if (lngLat && index >= 0) showInfo(index, lngLat);
}

function afterChange() {
  saveDecisionsSoon();
  renderRemoved();
  renderHighlightList();
  renderSnapshotInfo();
}

function renderRemoved() {
  const byId = new Map(state.airspaces.map((a, i) => [a._id, i]));
  const list = $('removed-list');
  list.replaceChildren(...state.decisions.removed.map((r) => {
    const i = byId.get(r.id);
    const inData = i !== undefined;
    return h('li', {},
      h('button', { class: 'link name', type: 'button', title: r.name, disabled: !inData, onclick: () => focus(i) }, r.name),
      h('span', { class: 'meta' }, inData ? '' : 'nicht im Datensatz'),
      h('button', {
        type: 'button',
        onclick: () => {
          if (inData) restore(i);
          else {
            state.decisions = restoreAirspace(state.decisions, r.id);
            state.removed.delete(r.id);
            afterChange();
          }
        },
      }, 'Zurückholen'));
  }));
  $('removed-count').textContent = state.decisions.removed.length ? `(${state.decisions.removed.length})` : '';
}

function focus(index) {
  const a = state.airspaces[index];
  const b = a.geometry.coordinates[0];
  map.zoomTo(index);
  showInfo(index, { lng: b[0][0], lat: b[0][1] });
}

// ---- Hervorheben ---------------------------------------------------------------

function currentFilter() {
  const max = $('max-lower').value.trim();
  return {
    keys: [...document.querySelectorAll('#filters input:checked')].map((i) => i.value),
    maxLowerFt: max === '' ? null : Number(max),
    text: $('name-search').value,
  };
}

function applyHighlight() {
  const f = currentFilter();
  settings.set('filter', { keys: f.keys });
  state.hits = highlightMatches(state.airspaces, f);
  map.setHighlight(state.hits);
  renderHighlightList();
}

function renderHighlightList() {
  const list = $('hl-list');
  if (!state.hits) {
    list.replaceChildren();
    $('hl-count').textContent = '';
    return;
  }
  const idx = [...state.hits].filter((i) => !state.removed.has(state.airspaces[i]._id) || $('show-removed').checked);
  idx.sort((x, y) => state.airspaces[x].name.localeCompare(state.airspaces[y].name, 'de'));
  $('hl-count').textContent = `(${state.hits.size})`;
  const items = idx.slice(0, LIST_LIMIT).map((i) => {
    const a = state.airspaces[i];
    const removed = state.removed.has(a._id);
    return h('li', {},
      swatch(a),
      h('button', { class: 'link name', type: 'button', title: `${a.name}\n${limitsText(a)}`, onclick: () => focus(i) }, a.name),
      h('span', { class: 'meta' }, countriesOf(a).join('/')),
      removed
        ? h('button', { type: 'button', onclick: () => restore(i) }, 'Zurück')
        : h('button', { type: 'button', class: 'danger', title: 'Entfernen', onclick: () => remove(i) }, '✕'));
  });
  if (idx.length > LIST_LIMIT) items.push(h('li', { class: 'more' }, `… ${idx.length - LIST_LIMIT} weitere – Filter enger stellen`));
  list.replaceChildren(...items);
}

// ---- Export ----------------------------------------------------------------------

async function exportOpenAir() {
  const status = $('export-status');
  const name = $('export-name').value.trim();
  if (!/^[\w.\- ]+\.txt$/i.test(name)) return setStatus(status, 'Dateiname muss auf .txt enden und darf keine Ordner enthalten.', true);
  if (!state.snapshot) return setStatus(status, 'Noch keine Daten geladen.', true);
  settings.set('exportName', name);

  const path = `${PATHS.airspaceDir}/${name}`;
  const existing = await state.store.readText(path);
  if (existing !== null && !existing.includes('erzeugt von luftraum-tool')
      && !confirm(`airspace/${name} existiert schon und stammt nicht von diesem Tool.\n\nÜberschreiben?`)) return;

  const { kept, removed } = applyDecisions(state.airspaces, state.decisions);
  const { text, written, skipped } = writeOpenAir(kept, {
    dataDate: state.snapshot.dataDate,
    fetchedAt: state.snapshot.fetchedAt,
    countries: Object.keys(state.snapshot.countries ?? {}),
    note: `Entfernt laut Loeschliste: ${removed.length}`,
  });
  try {
    const where = await state.store.writeText(path, text);
    setStatus(status, [
      `${written} Lufträume geschrieben → ${where}`,
      `${removed.length} entfernt laut Löschliste.`,
      skipped.length ? `${skipped.length} übersprungen (fehlerhafte Geometrie): ${skipped.map((s) => s.name).join(', ')}` : '',
      `In XCSoar einmalig unter Konfiguration → Lufträume „${name}“ eintragen.`,
    ].filter(Boolean).join('\n'));
  } catch (err) {
    setStatus(status, `Fehler beim Schreiben: ${err.message}`, true);
  }
}

// ---- Aufbau ----------------------------------------------------------------------

function buildControls() {
  const saved = settings.get('countries', COUNTRIES.filter((c) => c[2]).map((c) => c[0]));
  $('countries').replaceChildren(...COUNTRIES.map(([code, label]) =>
    h('label', {}, h('input', {
      type: 'checkbox', value: code, checked: saved.includes(code),
      onchange: () => settings.set('countries', [...document.querySelectorAll('#countries input:checked')].map((i) => i.value)),
    }), `${label}`)));

  const savedFilter = settings.get('filter', { keys: [] });
  $('filters').replaceChildren(...HIGHLIGHT_FILTERS.map((f) =>
    h('label', {}, h('input', { type: 'checkbox', value: f.key, checked: savedFilter.keys.includes(f.key), onchange: applyHighlight }), f.label)));

  $('legend').replaceChildren(...Object.values(CATEGORY_STYLE).map((c) =>
    h('span', {}, h('i', { style: `background:${c.color}` }), c.label)));

  $('api-key').value = settings.get('apiKey', '');
  $('api-key').addEventListener('change', () => settings.set('apiKey', $('api-key').value.trim()));
  $('export-name').value = settings.get('exportName', DEFAULT_EXPORT);

  const basemap = settings.get('basemap', 'topo');
  for (const r of document.querySelectorAll('input[name=basemap]')) {
    r.checked = r.value === basemap;
    r.addEventListener('change', () => { map.setBasemap(r.value); settings.set('basemap', r.value); });
  }
  $('show-removed').addEventListener('change', (e) => { map.showRemoved(e.target.checked); renderHighlightList(); });

  let t = null;
  const debounced = () => { clearTimeout(t); t = setTimeout(applyHighlight, 250); };
  $('max-lower').addEventListener('input', debounced);
  $('name-search').addEventListener('input', debounced);
  $('btn-hl-clear').addEventListener('click', () => {
    for (const i of document.querySelectorAll('#filters input')) i.checked = false;
    $('max-lower').value = '';
    $('name-search').value = '';
    applyHighlight();
  });

  $('btn-fetch').addEventListener('click', fetchFromOpenAip);
  $('btn-export').addEventListener('click', exportOpenAir);
  $('btn-folder').addEventListener('click', async () => {
    try {
      await connectFolder(await pickFolder(), true);
    } catch (err) {
      if (err.name !== 'AbortError') banner(`Ordner konnte nicht geöffnet werden: ${err.message}`);
    }
  });
}

async function start() {
  buildControls();

  // Entwicklungsmodus: ?snapshot=data/xyz.json lädt einen Snapshot ohne Ordner.
  const devSnapshot = new URLSearchParams(location.search).get('snapshot');
  if (devSnapshot) {
    await useStore(new BrowserStore());
    const res = await fetch(devSnapshot);
    await setSnapshot(await res.json());
    setStatus($('fetch-status'), `Entwicklungsmodus: ${devSnapshot}`);
    return;
  }

  if (!hasFolderAccess()) {
    $('btn-folder').hidden = true;
    banner('Dieser Browser kann nicht direkt in Ordner schreiben (z. B. Firefox). Bitte Chrome/Chromium verwenden – '
      + 'sonst wird die Datei nur heruntergeladen und der Snapshot nicht gespeichert.');
    await useStore(new BrowserStore());
    return;
  }

  const handle = await loadSavedFolder();
  if (handle) {
    $('btn-reconnect').addEventListener('click', () => connectFolder(handle, true).catch((e) => banner(e.message)));
    await connectFolder(handle, false);
  } else {
    $('folder-label').textContent = 'noch nicht gewählt – bitte ~/xcsoar-sync wählen';
  }
}

start().catch((err) => banner(`Fehler beim Start: ${err.message}`));

// Für Tests in der Browser-Konsole
window.__luftraum = { state, map };
