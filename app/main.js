// Oberfläche der PC-Anwendung. Verbindet Speicher, Kern und Karte.

import { AirspaceMap } from './map.js';
import { APP_VERSION, APP_STAGE } from './version.js';
import {
  PATHS, snapshotPath, hasFolderAccess, loadSavedFolder, pickFolder, folderPermission,
  FolderStore, BrowserStore, saveFileAs, loadExternalDir, saveExternalDir, pickAnyFolder,
  saveRootFolder, isXcsoarSubfolder,
} from './storage.js';
import { fetchCountryAirspaces, fetchCountryAirports, checkCountry, OpenAipError } from '../core/openaip.js';
import { mergeSnapshot, countryFetchedAt, countriesOf, hasAirports } from '../core/snapshot.js';
import { writeCup, writeCupx, writeWaypointDetails } from '../core/cup.js';
import { readZipIndex, entryData } from '../core/zip.js';
import {
  AIRPORT_GROUPS, AIRPORT_TYPE_FILTERS, AIRPORT_PROP_FILTERS, airportGroup, describeAirportType, describeRunways,
  describeTowing, frequencyType, highlightAirports,
} from '../core/airports.js';
import { fingerprint } from '../core/fingerprint.js';
import { findMatches } from '../core/match.js';
import { diffItems, mergeChanges, countChanges, CHANGES_FORMAT } from '../core/diff.js';
import { writeOpenAir } from '../core/openair.js';
import {
  CUSTOM_COUNTRY, emptyCustom, parseCustom, customItems, addImport, removeImport, parseOpenAir, parseCup, parseCupx, picNames, findPic, waypointFacets, categoryLabel,
} from '../core/custom.js';
import { airacCycle, cyclesStartedSince } from '../core/airac.js';
import { circleArea, parseArea, describeArea, itemsInArea } from '../core/area.js';
import { EUROPE, STANDARD_COUNTRIES, countryName } from '../core/countries.js';
import {
  DEFAULT_EXPORT, emptyDecisions, parseDecisions, getSelection, addSelection, updateSelectionMeta,
  deleteSelection, removeAirspaces, restoreAirspaces, applySelection, removedIds,
  relinkEntry, selectionToFile, selectionFromFile, exportNameFor, kindOf, exportDirOf,
} from '../core/decisions.js';
import {
  CATEGORY_STYLE, ALL_HIGHLIGHT_FILTERS, colorCategory, describeLimit, describeType, describeClass,
  describeHours, describeActivation, highlightMatches, isCtr, limitFeet,
} from '../core/categories.js';

const LIST_LIMIT = 400;
const KEEP_SNAPSHOTS = 3;

// ---- Zustand ------------------------------------------------------------------

const state = {
  store: null,          // FolderStore | BrowserStore
  snapshot: null,       // { fetchedAt, dataDate, countries, airspaces }
  airspaces: [],        // = snapshot.airspaces (Index = Feature-ID auf der Karte)
  airports: [],         // = snapshot.airports
  apFps: [],            // Fingerabdrücke der Flugplätze
  decisions: emptyDecisions(),
  activeId: null,       // ID des aktiven Bearbeitungsstands (je Gerät gemerkt)
  removed: new Set(),   // openAIP-IDs, die im aktiven Stand entfernt sind
  hits: null,           // Set<number> | null
  fps: [],              // Fingerabdrücke der Lufträume (gleiche Reihenfolge)
  suggestions: { matches: [], unmatched: [], notLoaded: 0 },
  review: false,        // „Entfernte prüfen“ aktiv
  hlCountries: new Set(), // Länderfilter beim Hervorheben (leer = alle)
  area: null,             // gezeichnetes Gebiet (Kreis/Rechteck) als Filter, gilt für beide Arten
  areaCache: null,        // { key, hits } – Treffer im Gebiet für die aktive Art
  filterUi: {},         // gemerkte Filtereinstellungen je Art (airspace/airport)
  uiKind: 'airspace',   // Art, für die die Filter-Oberfläche gerade aufgebaut ist
  extDirs: new Map(),   // Stand-ID → Ordner außerhalb des XCSoar-Ordners (nur dieser Browser)
  idIndex: { airspace: new Map(), airport: new Map() }, // openAIP-ID → Index
  changes: null,        // Änderungen seit dem vorigen Datenstand (luftraum-tool/changes.json)
  changeHl: null,       // 'added' | 'changed' | null – nur diese hervorheben
  custom: emptyCustom(), // eigene importierte Lufträume/Wegpunkte (luftraum-tool/custom.json)
  archives: new Map(), // abgelegte CUPX-Dateien: Pfad → { bytes, index } (Bilder)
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
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** Ländercodes für Listen; eigene Einträge als „eigen“. */
const countryCodes = (a) => countriesOf(a).map((c) => (c === CUSTOM_COUNTRY ? 'eigen' : c)).join('/');

function setStatus(el, text, isError = false) {
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function banner(text) {
  const b = $('banner');
  b.hidden = !text;
  b.textContent = text ?? '';
}

const activeSel = () => getSelection(state.decisions, state.activeId);
/** Art des aktiven Stands: 'airspace' (Lufträume) oder 'airport' (Flugplätze). */
const kind = () => kindOf(activeSel());
const itemsOf = (k) => (k === 'airport' ? state.airports : state.airspaces);
const items = () => itemsOf(kind());
const fpsOf = () => (kind() === 'airport' ? state.apFps : state.fps);

/** Was je Art unterschiedlich ist. */
const KIND = {
  airspace: {
    one: 'Luftraum', many: 'Lufträume', dir: PATHS.airspaceDir,
    color: (a) => CATEGORY_STYLE[colorCategory(a)].color,
    isProtected: isCtr, protectedText: 'eine Kontrollzone (CTR)',
    sortValue: (a) => limitFeet(a.lowerLimit),
    meta: (a) => `${describeType(a)} · ${limitsText(a)}`,
    highlight: (list, f) => highlightMatches(list, { ...f, maxLowerFt: f.num }),
    numLabel: 'Untergrenze höchstens (ft, FL × 100)', numStep: 500,
    textLabel: 'Name enthält', textPlaceholder: 'z. B. LSR, Zürich',
    xcsoar: 'Konfiguration → System → Standortdateien als Luftraumdatei',
  },
  airport: {
    one: 'Flugplatz', many: 'Flugplätze', dir: PATHS.waypointDir,
    color: (a) => AIRPORT_GROUPS[airportGroup(a)].color,
    isProtected: () => false, protectedText: '',
    sortValue: (a) => a.name ?? '',
    meta: (a) => `${describeAirportType(a)}${a.icaoCode ? ` · ${a.icaoCode}` : ''}`,
    highlight: (list, f) => highlightAirports(list, { ...f, minRunwayM: f.num }),
    numLabel: 'Piste mindestens (m)', numStep: 100,
    textLabel: 'Name oder ICAO enthält', textPlaceholder: 'z. B. Amlikon, LSPA',
    xcsoar: 'Konfiguration → System → Standortdateien als Wegpunktdatei',
  },
};
const K = () => KIND[kind()];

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
  state.archives.clear();
  $('folder-label').textContent = store.label;
  $('btn-reconnect').hidden = true;
  const warnings = [];

  if (store.kind === 'folder' && isXcsoarSubfolder(store.label)) {
    warnings.push(`Als XCSoar-Ordner ist „${store.label}“ gewählt – das ist ein Unterordner. Die Dateien landen dadurch `
      + `an der falschen Stelle. Bitte „XCSoar-Hauptordner wählen“ und den übergeordneten Ordner nehmen (bei dir xcsoar-sync).`);
  } else if (store.kind === 'folder' && !(await store.looksLikeXcsoar())) {
    warnings.push(`In „${store.label}“ fehlen die üblichen XCSoar-Unterordner (airspace/, waypoints/, profiles/). `
      + `Ist das wirklich der XCSoar-Ordner? Wenn ja, kannst du diesen Hinweis ignorieren.`);
  }

  const decText = await store.readText(PATHS.decisions);
  try {
    state.decisions = decText
      ? parseDecisions(decText, { exportName: settings.get('exportName', DEFAULT_EXPORT) })
      : emptyDecisions({ exportName: settings.get('exportName', DEFAULT_EXPORT) });
  } catch (err) {
    state.decisions = emptyDecisions();
    warnings.push(`Löschliste konnte nicht gelesen werden: ${err.message}. Sie wird erst überschrieben, wenn du etwas änderst.`);
  }
  state.activeId = getSelection(state.decisions, settings.get('activeSelection', null)).id;
  if (kind() !== state.uiKind) switchFilterUi(kind());
  state.extDirs = new Map();
  for (const s of state.decisions.selections) {
    const hd = await loadExternalDir(s.id);
    if (!hd) continue;
    // Liegt ein „externer“ Zielordner doch im XCSoar-Ordner (z. B. nach Neuwahl des Hauptordners),
    // wird er zum normalen relativen Zielordner.
    const rel = store.kind === 'folder' ? await store.root.resolve(hd).catch(() => null) : null;
    if (rel) {
      await saveExternalDir(s.id, null);
      setDecisions(updateSelectionMeta(state.decisions, s.id, { exportDir: rel.join('/') }));
    } else {
      state.extDirs.set(s.id, hd);
    }
  }

  const conflicts = [
    ...(await store.list(PATHS.toolDir)).map((n) => `${PATHS.toolDir}/${n}`),
    ...(await store.list(PATHS.airspaceDir)).map((n) => `${PATHS.airspaceDir}/${n}`),
    ...(await store.list(PATHS.waypointDir)).map((n) => `${PATHS.waypointDir}/${n}`),
  ].filter((n) => n.includes('.sync-conflict'));
  if (conflicts.length) {
    warnings.push(`Syncthing-Konflikt: ${conflicts.join(', ')}. PC und Handy haben gleichzeitig geändert – bitte prüfen und die Konfliktdatei danach löschen.`);
  }
  banner(warnings.join('\n') || null);

  state.custom = emptyCustom();
  try {
    const customText = await store.readText(PATHS.custom);
    if (customText) state.custom = parseCustom(customText);
  } catch (err) {
    warnings.push(`Eigene Lufträume/Wegpunkte (custom.json) konnten nicht gelesen werden: ${err.message}`);
    banner(warnings.join('\n'));
  }

  renderSelectionBar();
  const snaps = (await store.list(PATHS.toolDir)).filter((n) => /^snapshot-\d{4}-\d{2}-\d{2}\.json$/.test(n));
  if (snaps.length) {
    const name = snaps[snaps.length - 1];
    setStatus($('fetch-status'), `Lese ${name} …`);
    const text = await store.readText(`${PATHS.toolDir}/${name}`);
    await setSnapshot(JSON.parse(text), { zoom: true });
    setStatus($('fetch-status'), `Geladen: ${name}`);
    await initChanges(store, snaps).catch((err) => console.warn('Änderungen:', err));
  } else {
    setStatus($('fetch-status'), 'Noch kein Snapshot im Ordner – Länder wählen und „Karten von openAIP laden“.');
  }
  renderAll();
  checkForNewMaps({ auto: true });
}

// ---- Hinweis auf neue Karten bei openAIP ----------------------------------------

let checking = false;

/**
 * Lufträume UND Flugplätze eines Landes prüfen (je 2 kleine Anfragen).
 * Fehlen im Snapshot die Flugplätze (älterer Stand), gilt das Land als geändert.
 */
async function checkBoth(c, snap, apiKey) {
  const since = countryFetchedAt(snap, c);
  const asp = await checkCountry(c, { apiKey, since, knownCount: snap.countries[c].count });
  if (!hasAirports(snap, c)) return { changed: true, updated: asp.updated, diff: asp.totalCount - snap.countries[c].count, apMissing: true };
  const apt = await checkCountry(c, { apiKey, since, knownCount: snap.countries[c].airportCount, endpoint: 'airports' });
  return {
    changed: asp.changed || apt.changed,
    updated: asp.updated + apt.updated,
    diff: (asp.totalCount - snap.countries[c].count) + (apt.totalCount - snap.countries[c].airportCount),
  };
}
const localDay = (d) => new Date(d).toLocaleDateString('sv-SE'); // JJJJ-MM-TT in Ortszeit

/**
 * Fragt je Land kurz bei openAIP nach (2 kleine Anfragen), ob es seit dem
 * eigenen Datenstand Änderungen gibt. Lädt nichts herunter.
 * auto: beim Start – höchstens einmal pro Kalendertag; wurde heute schon
 * geprüft, wird nur das gespeicherte Ergebnis angezeigt.
 * Knopf „Auf neue Karten prüfen“: fragt immer neu nach und meldet das Ergebnis sichtbar.
 */
async function checkForNewMaps({ auto = false } = {}) {
  const snap = state.snapshot;
  const apiKey = $('api-key').value.trim();
  if (!snap || checking) return;
  if (!apiKey) {
    if (!auto) $('remote-status').textContent = 'Prüfen braucht den API-Schlüssel.';
    return;
  }
  const cached = settings.get('remoteCheck', null);
  if (auto && cached?.snapshotFetchedAt === snap.fetchedAt && localDay(cached.checkedAt) === localDay(Date.now())) {
    showMapsHint(cached, { quiet: true });
    return;
  }
  checking = true;
  $('btn-check').disabled = true;
  const countries = Object.keys(snap.countries ?? {});
  const changed = [];
  const failed = [];
  try {
    for (const [n, c] of countries.entries()) {
      $('remote-status').textContent = `prüfe ${countryName(c)} … (${n + 1}/${countries.length})`;
      try {
        const r = await checkBoth(c, snap, apiKey);
        if (r.changed) changed.push({ country: c, updated: r.updated, diff: r.diff, apMissing: r.apMissing });
      } catch (err) {
        if (err instanceof OpenAipError && (err.status === 401 || err.status === 403)) throw err;
        failed.push(c);
      }
    }
    const result = { checkedAt: new Date().toISOString(), snapshotFetchedAt: snap.fetchedAt, changed, failed };
    settings.set('remoteCheck', result);
    if (state.snapshot === snap) showMapsHint(result, { quiet: auto });
  } catch (err) {
    $('remote-status').textContent = `Prüfung fehlgeschlagen: ${err.message}`;
  } finally {
    checking = false;
    $('btn-check').disabled = false;
  }
}

/** quiet: „aktuell“ nur in der Statuszeile; sonst (Knopf) auch als sichtbarer Hinweis oben. */
function showMapsHint(result, { quiet = false } = {}) {
  const time = new Date(result.checkedAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const day = new Date(result.checkedAt).toLocaleDateString('de-DE');
  const failed = result.failed?.length ? ` (nicht prüfbar: ${result.failed.map(countryName).join(', ')})` : '';
  const since = cyclesStartedSince(state.snapshot.fetchedAt);
  const airac = since
    ? ` Seit deinem Datenstand ${since === 1 ? 'hat ein neuer AIRAC-Zyklus' : `haben ${since} neue AIRAC-Zyklen`} begonnen (jetzt ${airacCycle().id}).`
    : '';
  const hint = $('maps-hint');
  if (!result.changed.length) {
    $('remote-status').textContent = `aktuell (geprüft ${day} ${time})${failed}`;
    hint.hidden = quiet && !airac;
    hint.replaceChildren(
      h('b', {}, 'Deine Karten sind aktuell'), ` – openAIP meldet keine Änderungen (geprüft ${day} ${time}).${failed}`,
      airac ? `${airac} openAIP ist community-gepflegt und nicht direkt an das AIP gekoppelt.` : '', ' ',
      h('button', { type: 'button', onclick: () => { hint.hidden = true; } }, 'OK'));
    return;
  }
  const detail = (x) => {
    const parts = [];
    if (x.updated) parts.push(`${x.updated} geändert`);
    if (x.diff > 0) parts.push(`${x.diff} neu`);
    if (x.diff < 0) parts.push(`${-x.diff} weggefallen`);
    if (x.apMissing) parts.push('Flugplätze noch nicht geladen');
    return `${countryName(x.country)}${parts.length ? ` (${parts.join(', ')})` : ''}`;
  };
  $('remote-status').textContent = `${plural(result.changed.length, 'Land', 'Länder')} mit neuen Daten (geprüft ${day} ${time})${failed}`;
  hint.hidden = false;
  hint.replaceChildren(
    h('b', {}, 'Neue Karten bei openAIP: '), result.changed.map(detail).join(', '), '.', airac, ' ',
    h('button', { type: 'button', class: 'primary', onclick: () => loadMaps(false) }, 'Geänderte Länder laden'));
}

async function connectFolder(handle, request) {
  const hint = $('folder-hint');
  if (!(await folderPermission(handle, request))) {
    $('folder-label').textContent = `${handle.name} (Zugriff nicht erteilt)`;
    $('btn-reconnect').hidden = false;
    // Chrome nimmt die Ordnerfreigabe nach einem Neustart zurück; ohne sie lassen sich
    // Snapshot und Bearbeitungsstände nicht lesen – deshalb gut sichtbar oben.
    hint.hidden = false;
    hint.replaceChildren(
      h('b', {}, 'Ordner freigeben: '),
      `Chrome braucht nach dem Neustart wieder deine Erlaubnis für „${handle.name}“. Erst dann werden Karten und `
        + 'Bearbeitungsstände von dort gelesen (nichts wird neu heruntergeladen). Tipp: Im Chrome-Dialog '
        + '„Bei jedem Besuch zulassen“ wählen, dann entfällt das künftig.',
      h('button', { type: 'button', class: 'primary', onclick: () => connectFolder(handle, true).catch((e) => banner(e.message)) },
        `„${handle.name}“ freigeben und Daten laden`));
    return;
  }
  hint.hidden = true;
  await useStore(new FolderStore(handle));
}

let saveTimer = null;
function setDecisions(next) {
  if (next === state.decisions) return;
  state.decisions = next;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await state.store?.writeText(PATHS.decisions, JSON.stringify(state.decisions, null, 1));
    } catch (err) {
      banner(`Löschliste konnte nicht gespeichert werden: ${err.message}`);
    }
  }, 400);
}

async function setSnapshot(snapshot, { zoom = false } = {}) {
  state.snapshot = snapshot;
  // Eigene Einträge hinten anhängen: sie verhalten sich wie openAIP-Einträge (Entfernen je Stand)
  state.airspaces = [...(snapshot.airspaces ?? []), ...customItems(state.custom, 'airspace')];
  state.fps = state.airspaces.map(fingerprint);
  state.airports = [...(snapshot.airports ?? []), ...customItems(state.custom, 'airport')];
  state.apFps = state.airports.map(fingerprint);
  state.idIndex = {
    airspace: new Map(state.airspaces.map((a, i) => [a._id, i])),
    airport: new Map(state.airports.map((a, i) => [a._id, i])),
  };
  // Kategorien/Hinweise eigener Wegpunkte hängen an den Daten → Flugplatz-Filter neu aufbauen
  if (state.uiKind === 'airport') {
    rememberFilterUi();
    buildFilterUi('airport');
  }
  await redrawMap();
  if (zoom) map.zoomToAll();
  renderAll();
}

/** Karte komplett neu befüllen (nach Wechsel des Stands oder Sammelaktionen). */
async function redrawMap() {
  const k = kind();
  state.removed = removedIds(activeSel());
  map.closePopup();
  await map.setKind(k);
  // Die jeweils andere Art wird ohne Entfernt-Markierung (blass bzw. gar nicht) gezeigt
  await map.setAirspaces(state.airspaces, k === 'airspace' ? state.removed : new Set());
  await map.setAirports(state.airports, k === 'airport' ? state.removed : new Set());
  computeHits();
  map.showRemoved(state.review || $('show-removed').checked);
  map.setHighlight(state.hits);
  computeSuggestions();
}

function renderAll() {
  renderSnapshotInfo();
  renderSelectionBar();
  renderRemoved();
  renderHighlightList();
  renderSuggestions();
  renderCountryFilter();
  renderChanges();
  renderCustom();
}

/** Aufklappmenü „Länder“ beim Hervorheben: nur Länder, die im Snapshot sind, mit Anzahl. */
function renderCountryFilter() {
  const counts = new Map();
  for (const a of items()) for (const c of countriesOf(a)) counts.set(c, (counts.get(c) ?? 0) + 1);
  for (const c of [...state.hlCountries]) if (!counts.has(c)) state.hlCountries.delete(c);
  const codes = [...counts.keys()].sort((x, y) => countryName(x).localeCompare(countryName(y), 'de'));
  $('hl-country-list').replaceChildren(...codes.map((c) =>
    h('label', {}, h('input', {
      type: 'checkbox', value: c, checked: state.hlCountries.has(c),
      onchange: (e) => {
        if (e.target.checked) state.hlCountries.add(c); else state.hlCountries.delete(c);
        updateCountryButton();
        applyHighlight();
        toggleCountryMenu(false); // nach der Auswahl sofort zuklappen – für weitere Länder erneut öffnen
      },
    }), `${countryName(c)} `, h('span', { class: 'meta' }, `(${counts.get(c)})`))));
  updateCountryButton();
}

function updateCountryButton() {
  const sel = [...state.hlCountries].map(countryName).sort((x, y) => x.localeCompare(y, 'de'));
  const label = !sel.length ? 'alle' : sel.length <= 2 ? sel.join(', ') : `${sel.length} gewählt`;
  $('hl-country-btn').textContent = `Länder: ${label} ▾`;
  $('hl-country-btn').classList.toggle('active', sel.length > 0);
}

function toggleCountryMenu(open) {
  const menu = $('hl-country-menu');
  menu.hidden = open === undefined ? !menu.hidden : !open;
  $('hl-country-btn').setAttribute('aria-expanded', String(!menu.hidden));
}

function renderSnapshotInfo() {
  const s = state.snapshot;
  if (!s) return;
  $('snap-date').textContent = fmtDate(s.dataDate);
  $('snap-fetched').textContent = fmtDate(s.fetchedAt);
  const now = airacCycle();
  const since = cyclesStartedSince(s.fetchedAt);
  $('snap-airac').textContent = since
    ? `${airacCycle(s.fetchedAt).id} → jetzt ${now.id} (${plural(since, 'neuer Zyklus', 'neue Zyklen')})`
    : `${now.id} (aktuell)`;
  const own = (k) => customItems(state.custom, k).length;
  $('snap-count').textContent = `${s.airspaces.length} Lufträume, ${(s.airports ?? []).length} Flugplätze `
    + `aus ${Object.keys(s.countries ?? {}).join(', ')}`
    + (own('airspace') + own('airport') ? ` + ${own('airspace')} eigene Lufträume, ${own('airport')} eigene Wegpunkte` : '');
}

// ---- Bearbeitungsstände ----------------------------------------------------------

function renderSelectionBar() {
  const sel = activeSel();
  const group = (k, label) => h('optgroup', { label }, state.decisions.selections.filter((s) => kindOf(s) === k).map((s) =>
    h('option', { value: s.id, selected: s.id === sel.id }, `${s.name}  →  ${targetPath(s)}`)));
  $('sel-select').replaceChildren(group('airspace', 'Lufträume (OpenAir)'), group('airport', 'Flugplätze (Wegpunkte .cup)'));
  $('sel-delete').disabled = state.decisions.selections.filter((s) => kindOf(s) === kind()).length <= 1;
  const list = items();
  const removedHere = list.filter((a) => state.removed.has(a._id)).length;
  $('sel-summary').textContent = state.snapshot
    ? `${list.length - removedHere} von ${list.length} ${K().many}n enthalten, ${removedHere} entfernt.`
    : '';
  if (document.activeElement !== $('export-name')) $('export-name').value = sel.exportName;
  $('export-format-row').hidden = kindOf(sel) !== 'airport';
  $('export-format').value = /\.cupx$/i.test(sel.exportName) ? 'cupx' : 'cup';
  $('export-pictures-row').hidden = kindOf(sel) !== 'airport' || /\.cupx$/i.test(sel.exportName);
  $('export-pictures').checked = !!sel.pictures;
  const ext = state.extDirs.get(sel.id);
  $('export-dir').textContent = ext
    ? `${ext.name} (außerhalb des XCSoar-Ordners, nur in diesem Browser gemerkt)`
    : `${state.store?.label ?? 'XCSoar-Ordner'}/${exportDirOf(sel)}${exportDirOf(sel) ? '/' : ''}`;
  const folderMode = state.store?.kind === 'folder';
  $('btn-dir').disabled = !folderMode;
  $('btn-dir-reset').disabled = !folderMode || (!ext && typeof sel.exportDir !== 'string');
}

async function switchSelection(id) {
  const before = kind();
  state.activeId = getSelection(state.decisions, id).id;
  settings.set('activeSelection', state.activeId);
  if (kind() !== before) { switchFilterUi(kind()); renderArea(); }
  await redrawMap();
  renderAll();
  setStatus($('export-status'), '');
}

function tryDecisions(fn) {
  try {
    setDecisions(fn());
    return true;
  } catch (err) {
    alert(err.message);
    return false;
  }
}

async function newSelection(copy) {
  const src = activeSel();
  const name = prompt(copy ? `Name für die Kopie von „${src.name}“:`
    : `Name des neuen Bearbeitungsstands für ${K().many} (anfangs sind alle ${K().many} enthalten):`,
  copy ? `${src.name} (Kopie)` : '');
  if (!name?.trim()) return;
  let id = null;
  if (tryDecisions(() => {
    const r = addSelection(state.decisions, { name, copyFrom: copy ? src.id : null, kind: kind() });
    id = r.id;
    return r.decisions;
  })) await switchSelection(id);
}

function renameSelection() {
  const sel = activeSel();
  const name = prompt('Neuer Name:', sel.name);
  if (!name?.trim() || name.trim() === sel.name) return;
  if (tryDecisions(() => updateSelectionMeta(state.decisions, sel.id, { name }))) renderSelectionBar();
}

async function removeSelection() {
  const sel = activeSel();
  if (!confirm(`Bearbeitungsstand „${sel.name}“ mit seiner Löschliste (${sel.removed.length} Einträge) löschen?\n\n`
    + `Die Datei ${targetPath(sel)} bleibt bestehen und muss ggf. von Hand gelöscht werden.`)) return;
  const k = kind();
  if (tryDecisions(() => deleteSelection(state.decisions, sel.id))) {
    await switchSelection(state.decisions.selections.find((x) => kindOf(x) === k).id);
  }
}

/** Anzeige des Ziels: „waypoints/x.cup“ bzw. „[Ordner] x.cup“ außerhalb. */
function targetPath(sel) {
  const ext = state.extDirs.get(sel.id);
  if (ext) return `[${ext.name}] ${sel.exportName}`;
  const dir = exportDirOf(sel);
  return dir ? `${dir}/${sel.exportName}` : sel.exportName;
}

/** Zielordner wählen: innerhalb des XCSoar-Ordners → relativer Pfad (gilt überall), sonst nur hier gemerkt. */
async function changeExportDir() {
  const sel = activeSel();
  if (state.store?.kind !== 'folder') return;
  let handle;
  try {
    handle = await pickAnyFolder(state.store.root);
  } catch (err) {
    if (err.name !== 'AbortError') alert(`Ordner konnte nicht gewählt werden: ${err.message}`);
    return;
  }
  const rel = await state.store.root.resolve(handle); // Pfadteile oder null (außerhalb)
  if (rel) {
    await saveExternalDir(sel.id, null);
    state.extDirs.delete(sel.id);
    tryDecisions(() => updateSelectionMeta(state.decisions, sel.id, { exportDir: rel.join('/') }));
  } else {
    await saveExternalDir(sel.id, handle);
    state.extDirs.set(sel.id, handle);
  }
  renderSelectionBar();
  setStatus($('export-status'), rel
    ? `Zielordner: ${targetPath(activeSel())}`
    : `Zielordner außerhalb des XCSoar-Ordners: ${handle.name}. XCSoar sieht die Datei nur, wenn sie im XCSoar-Verzeichnis liegt.`);
}

async function resetExportDir() {
  const sel = activeSel();
  await saveExternalDir(sel.id, null);
  state.extDirs.delete(sel.id);
  tryDecisions(() => updateSelectionMeta(state.decisions, sel.id, { exportDir: null }));
  renderSelectionBar();
  setStatus($('export-status'), `Zielordner: ${targetPath(activeSel())} (Standard)`);
}

/** Bilder für XCSoar (Details-Datei) je Stand ein/aus. */
function changeExportPictures() {
  const on = $('export-pictures').checked;
  tryDecisions(() => updateSelectionMeta(state.decisions, activeSel().id, { pictures: on }));
  const { details, picDir } = detailsPaths(activeSel());
  setStatus($('export-status'), on
    ? `Beim Schreiben kommen dazu: ${details} und die Bilder in ${picDir}/. In XCSoar einmalig unter Konfiguration → System → Standortdateien bei `
      + `„WPT A/F-Details“ die Datei „${details.split('/').pop()}“ eintragen.`
    : '');
  renderSelectionBar();
}

/** Pfade der XCSoar-Details-Datei und des Bilderordners eines Stands (relativ zum XCSoar-Ordner). */
function detailsPaths(sel) {
  const dir = exportDirOf(sel);
  const base = sel.exportName.replace(/\.cupx?$/i, '');
  const pre = dir ? `${dir}/` : '';
  return { details: `${pre}${base}-details.txt`, picDir: `${pre}${base}-bilder` };
}

/** Details-Datei und Bilder für XCSoar schreiben; Bilder, die nicht mehr gebraucht werden, löschen. */
async function exportPictures(sel, kept) {
  if (state.extDirs.get(sel.id)) return '   Bilder für XCSoar nur im XCSoar-Ordner möglich (Zielordner liegt außerhalb) – übersprungen.';
  if (state.store?.kind !== 'folder') return '   Bilder für XCSoar brauchen den XCSoar-Ordner – übersprungen.';
  for (const a of kept) if (picNames(a).length) await loadArchive(a);
  const { details, picDir } = detailsPaths(sel);
  const r = writeWaypointDetails(kept, (a) => state.archives.get(importOf(a)?.archive) ?? null, picDir);
  const want = new Set(r.pictures.map((p) => p.file));
  let written = 0;
  for (const p of r.pictures) {
    const have = await state.store.readFile(`${picDir}/${p.file}`);
    if (have && have.size === p.entry.size) continue; // schon da
    await state.store.writeBytes(`${picDir}/${p.file}`, await entryData(p.archive.bytes, p.entry));
    written++;
  }
  let deleted = 0;
  for (const name of await state.store.list(picDir)) {
    if (!want.has(name)) { await state.store.remove(`${picDir}/${name}`); deleted++; }
  }
  await state.store.writeText(details, r.text);
  return `   Bilder für XCSoar: ${r.waypoints} Wegpunkte mit ${r.pictures.length} Bildern → ${details}`
    + ` (${written} Bilder neu geschrieben${deleted ? `, ${deleted} alte gelöscht` : ''})`
    + (r.missing ? `, ${r.missing} Bilder nicht gefunden (CUPX neu importieren)` : '')
    + `\n   In XCSoar einmalig unter Konfiguration → System → Standortdateien bei „WPT A/F-Details“ „${details.split("/").pop()}“ eintragen.`;
}

/** Format CUP/CUPX: tauscht die Endung des Dateinamens. */
function changeExportFormat() {
  const sel = activeSel();
  const ext = $('export-format').value;
  const name = sel.exportName.replace(/\.cupx?$/i, '') + `.${ext}`;
  try {
    setDecisions(updateSelectionMeta(state.decisions, sel.id, { exportName: name }));
    setStatus($('export-status'), ext === 'cupx'
      ? 'CUPX enthält die Bilder der importierten CUPX-Wegpunkte (z. B. für LX9000 oder SeeYou). XCSoar kann CUPX nicht lesen – '
        + 'für XCSoar einen eigenen Stand mit CUP behalten; für CUPX am besten einen Zielordner außerhalb wählen.'
      : '');
  } catch (err) {
    setStatus($('export-status'), err.message, true);
  }
  renderSelectionBar();
}

function changeExportName() {
  const sel = activeSel();
  const name = $('export-name').value.trim();
  if (name === sel.exportName) return;
  try {
    setDecisions(updateSelectionMeta(state.decisions, sel.id, { exportName: name }));
    setStatus($('export-status'), '');
    renderSelectionBar();
  } catch (err) {
    setStatus($('export-status'), err.message, true);
    $('export-name').value = sel.exportName;
  }
}

// ---- openAIP-Abruf ------------------------------------------------------------

function selectedCountries() {
  return [...document.querySelectorAll('#countries input:checked')].map((i) => i.value);
}

/** Alte Snapshots im Ordner aufräumen (die neuesten KEEP_SNAPSHOTS bleiben für Vergleiche). */
async function pruneSnapshots() {
  const snaps = (await state.store.list(PATHS.toolDir)).filter((n) => /^snapshot-\d{4}-\d{2}-\d{2}\.json$/.test(n));
  for (const name of snaps.slice(0, Math.max(0, snaps.length - KEEP_SNAPSHOTS))) {
    await state.store.remove(`${PATHS.toolDir}/${name}`);
  }
}

/**
 * Karten laden. Normal: nur Länder, die fehlen oder sich bei openAIP geändert
 * haben (kurze Prüfung je Land). force: alle gewählten Länder komplett neu.
 */
async function loadMaps(force) {
  const apiKey = $('api-key').value.trim();
  const selected = selectedCountries();
  const status = $('fetch-status');
  if (!state.store) return setStatus(status, 'Bitte zuerst den XCSoar-Ordner wählen.', true);
  if (!apiKey) return setStatus(status, 'Bitte zuerst den openAIP-API-Schlüssel eintragen (siehe „?“).', true);
  if (!selected.length) return setStatus(status, 'Bitte mindestens ein Land wählen.', true);

  const prev = state.snapshot;
  const present = Object.keys(prev?.countries ?? {});
  const missing = selected.filter((c) => !present.includes(c));
  const dropped = present.filter((c) => !selected.includes(c));
  const failed = [];
  let toFetch = force ? [...selected] : [...missing];
  const unchanged = [];

  for (const b of [$('btn-fetch'), $('btn-fetch-force')]) b.disabled = true;
  try {
    if (!force) {
      // Länder ohne Flugplätze im Snapshot (ältere Stände) müssen ganz geladen werden
      for (const c of selected) if (present.includes(c) && !hasAirports(prev, c)) toFetch.push(c);
      const toCheck = selected.filter((c) => present.includes(c) && hasAirports(prev, c));
      for (const [n, c] of toCheck.entries()) {
        setStatus(status, `Prüfe ${countryName(c)} auf Änderungen … (${n + 1}/${toCheck.length})`);
        try {
          const r = await checkBoth(c, prev, apiKey);
          (r.changed ? toFetch : unchanged).push(c);
        } catch (err) {
          if (err instanceof OpenAipError && (err.status === 401 || err.status === 403)) throw err;
          failed.push(`${countryName(c)} (Prüfung: ${err.message})`);
          unchanged.push(c);
        }
      }
    }

    if (!toFetch.length && !dropped.length) {
      const ok = { checkedAt: new Date().toISOString(), snapshotFetchedAt: prev.fetchedAt, changed: [], failed: [] };
      settings.set('remoteCheck', ok);
      showMapsHint(ok);
      setStatus(status, [`Alle ${plural(selected.length, 'Land ist', 'Länder sind')} aktuell – nichts neu geladen.`,
        failed.length ? `Nicht prüfbar: ${failed.join('; ')}` : '',
        'Zum vollständigen Neuladen: „Karten neu laden erzwingen“.'].filter(Boolean).join('\n'));
      return;
    }

    const results = [];
    for (const [n, c] of toFetch.entries()) {
      try {
        const progress = (what) => ({ page, totalPages, loaded }) =>
          setStatus(status, `${countryName(c)}: ${what} Seite ${page}/${totalPages ?? '?'} – ${loaded}\n(${n + 1} von ${toFetch.length} Ländern)`);
        const asp = await fetchCountryAirspaces(c, { apiKey, pageDelayMs: 300, onProgress: progress('Lufträume') });
        const apt = await fetchCountryAirports(c, { apiKey, pageDelayMs: 300, onProgress: progress('Flugplätze') });
        results.push({ country: c, items: asp.items, airports: apt.items });
      } catch (err) {
        if (err instanceof OpenAipError && (err.status === 401 || err.status === 403)) throw err;
        failed.push(`${countryName(c)} (${err.message})`);
      }
    }
    const loaded = new Set(results.map((r) => r.country));
    // Länder, deren Neuladen scheiterte, behalten ihre alten Daten
    const keep = selected.filter((c) => present.includes(c) && !loaded.has(c));
    if (!results.length && !dropped.length) throw new Error(`Nichts geladen: ${failed.join('; ')}`);
    if (failed.length && !confirm(`Nicht geladen: ${failed.join('; ')}.\n\nMit dem Rest weitermachen?`)) {
      setStatus(status, 'Abgebrochen – bisheriger Stand bleibt.');
      return;
    }

    const snapshot = mergeSnapshot(prev, keep, results);
    if (prev) {
      state.changes = buildChanges(prev, snapshot, state.changes);
      await saveChanges();
    }
    const where = await state.store.writeText(snapshotPath(snapshot.fetchedAt.slice(0, 10)), JSON.stringify(snapshot));
    await pruneSnapshots().catch((err) => console.warn('Aufräumen alter Snapshots:', err));
    await setSnapshot(snapshot, { zoom: !prev });
    // Frisch geladen → Hinweis zurücksetzen, nicht geladene Länder bleiben „geändert“
    const still = (settings.get('remoteCheck', null)?.changed ?? []).filter((x) => !loaded.has(x.country) && snapshot.countries[x.country]);
    const fresh = { checkedAt: new Date().toISOString(), snapshotFetchedAt: snapshot.fetchedAt, changed: still, failed: [] };
    settings.set('remoteCheck', fresh);
    showMapsHint(fresh, { quiet: true });
    const names = (list) => list.map(countryName).join(', ');
    setStatus(status, [
      results.length ? `Neu geladen: ${names([...loaded])}` : '',
      keep.length ? `Unverändert übernommen: ${names(keep)}` : '',
      dropped.length ? `Abgewählt und entfernt: ${names(dropped)}` : '',
      failed.length ? `Fehler: ${failed.join('; ')}` : '',
      `${snapshot.airspaces.length} Lufträume, ${snapshot.airports.length} Flugplätze. ${where ? `Gespeichert: ${where}` : 'Ohne Ordner nicht gespeichert.'}`,
      prev && countChanges(state.changes?.[kind()]) ? `Änderungen: ${changesSummary(state.changes[kind()])} – siehe „Änderungen“.` : '',
      state.suggestions.matches.length ? `${plural(state.suggestions.matches.length, 'Vorschlag', 'Vorschläge')} zu früher entfernten ${K().many}n – siehe „Vorschläge“.` : '',
    ].filter(Boolean).join('\n'));
  } catch (err) {
    setStatus(status, `Fehler: ${err.message}`, true);
  } finally {
    for (const b of [$('btn-fetch'), $('btn-fetch-force')]) b.disabled = false;
  }
}

// ---- Änderungen seit dem vorigen Datenstand ------------------------------------

/**
 * Alter → neuer Snapshot vergleichen. Noch nicht abgehakte Änderungen, die auf genau
 * dem alten Stand aufbauen, bleiben erhalten (z. B. heute DE, morgen FR geladen).
 */
function buildChanges(prev, next, old) {
  const out = { format: CHANGES_FORMAT, snapshot: next.fetchedAt };
  const both = Object.keys(prev.countries ?? {}).filter((c) => next.countries?.[c]);
  const continues = old?.snapshot === prev.fetchedAt;
  for (const k of ['airspace', 'airport']) {
    const countries = k === 'airspace' ? both : both.filter((c) => hasAirports(prev, c) && hasAirports(next, c));
    const prevItems = (k === 'airspace' ? prev.airspaces : prev.airports) ?? [];
    const nextItems = (k === 'airspace' ? next.airspaces : next.airports) ?? [];
    const fresh = diffItems(prevItems, nextItems, { kind: k, countries });
    const oldK = continues && countChanges(old[k]) ? old[k] : undefined;
    out[k] = { base: oldK?.base ?? prev.fetchedAt, ...mergeChanges(oldK, fresh, new Set(nextItems.map((a) => a._id))) };
  }
  return out;
}

async function saveChanges() {
  if (state.changes) await state.store?.writeText(PATHS.changes, JSON.stringify(state.changes));
}

/** Beim Start: gespeicherte Änderungen lesen oder – nach einem Update ohne Vergleich – mit dem vorigen Snapshot vergleichen. */
async function initChanges(store, snaps) {
  let saved = null;
  try { saved = JSON.parse((await store.readText(PATHS.changes)) ?? 'null'); } catch { saved = null; }
  const cur = state.snapshot;
  if (saved?.snapshot === cur?.fetchedAt) {
    state.changes = saved;
  } else if (cur && snaps.length >= 2) {
    const prev = JSON.parse(await store.readText(`${PATHS.toolDir}/${snaps[snaps.length - 2]}`));
    if (prev.fetchedAt === cur.fetchedAt) return;
    state.changes = buildChanges(prev, cur, saved);
    await saveChanges();
  }
  renderChanges();
}

const changesSummary = (c) => `${c.added.length} neu, ${c.changed.length} geändert, ${c.removed.length} weggefallen`;

/** Indizes der neuen bzw. geänderten Einträge, wenn danach hervorgehoben wird. */
function changeSet() {
  const c = state.changes?.[kind()];
  if (!state.changeHl || !c) return null;
  const ids = state.changeHl === 'added' ? c.added : c.changed.map((x) => x.id);
  const idx = state.idIndex[kind()];
  return new Set(ids.map((id) => idx.get(id)).filter((i) => i !== undefined));
}

function toggleChangeHighlight(which) {
  state.changeHl = state.changeHl === which ? null : which;
  renderChanges();
  applyHighlight();
  if (state.changeHl) {
    $('hl-section').open = true;
    $('bulk').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

async function acknowledgeChanges() {
  const c = state.changes?.[kind()];
  if (!c) return;
  if (!confirm(`Die Liste der Änderungen (${changesSummary(c)}) leeren?\n\nAn deinen Bearbeitungsständen ändert sich nichts.`)) return;
  state.changes[kind()] = { base: null, added: [], changed: [], removed: [] };
  state.changeHl = null;
  await saveChanges();
  renderChanges();
  applyHighlight();
}

function renderChanges() {
  const sec = $('changes-section');
  const c = state.changes?.[kind()];
  const n = countChanges(c);
  sec.hidden = !n;
  const hint = $('changes-hint');
  hint.hidden = !n;
  if (n) {
    hint.replaceChildren(h('b', {}, `Neue Daten – ${K().many}: `), `${changesSummary(c)}.`,
      h('button', { type: 'button', onclick: () => { sec.open = true; sec.scrollIntoView({ behavior: 'smooth' }); } }, 'Anzeigen'));
  }
  if (!n) {
    if (state.changeHl) { state.changeHl = null; computeHits(); }
    return;
  }
  if (sec.dataset.seen !== `${state.changes.snapshot}|${kind()}`) {
    sec.open = true;
    sec.dataset.seen = `${state.changes.snapshot}|${kind()}`;
  }
  $('changes-count').textContent = `(${n})`;
  $('changes-since').textContent = `${K().many} seit dem Datenstand vom ${fmtDate(c.base)}: ${changesSummary(c)}.`;
  $('changes-hl-added').setAttribute('aria-pressed', String(state.changeHl === 'added'));
  $('changes-hl-changed').setAttribute('aria-pressed', String(state.changeHl === 'changed'));
  $('changes-hl-added').disabled = !c.added.length;
  $('changes-hl-changed').disabled = !c.changed.length;

  const list = items();
  const idx = state.idIndex[kind()];
  const byName = (x, y) => String(list[x.i].name).localeCompare(String(list[y.i].name), 'de');
  const rows = (entries) => {
    const found = entries.map((e) => ({ ...e, i: idx.get(e.id) })).filter((e) => e.i !== undefined).sort(byName);
    const out = found.slice(0, LIST_LIMIT).map(({ i, fields }) => {
      const a = list[i];
      const removed = state.removed.has(a._id);
      return h('li', {},
        swatch(a),
        h('button', { class: 'link name', type: 'button', title: `${a.name}\n${K().meta(a)}${fields ? `\nGeändert: ${fields.join(', ')}` : ''}`, onclick: () => focus(i) }, a.name),
        fields ? h('span', { class: 'meta fields' }, fields.join(', ')) : null,
        h('span', { class: 'meta' }, countryCodes(a)),
        removed
          ? h('button', { type: 'button', title: 'Ist im aktuellen Stand entfernt – zurückholen', onclick: () => restore(i) }, 'Zurück')
          : h('button', { type: 'button', class: 'danger', title: 'Aus dem aktuellen Stand entfernen', onclick: () => remove(i) }, '✕'));
    });
    if (found.length > LIST_LIMIT) out.push(h('li', { class: 'more' }, `… ${found.length - LIST_LIMIT} weitere`));
    return out;
  };
  const head = (id, text, count) => { $(id).hidden = !count; $(id).textContent = `${text} (${count})`; };
  head('changes-added-head', 'Neu', c.added.length);
  $('changes-added').replaceChildren(...rows(c.added.map((id) => ({ id }))));
  head('changes-changed-head', 'Geändert', c.changed.length);
  $('changes-changed').replaceChildren(...rows(c.changed));
  head('changes-removed-head', 'Weggefallen (nicht mehr bei openAIP)', c.removed.length);
  $('changes-removed').replaceChildren(...c.removed.slice(0, LIST_LIMIT)
    .sort((x, y) => String(x.name).localeCompare(String(y.name), 'de'))
    .map((r) => h('li', {}, h('span', { class: 'name', title: r.name }, r.name), h('span', { class: 'meta' }, (r.country ?? []).join('/')))));
}

// ---- Vorschläge (gemerkte Löschungen in neuen Daten) ----------------------------

function computeSuggestions() {
  const sel = activeSel();
  if (!state.snapshot) {
    state.suggestions = { matches: [], unmatched: [], notLoaded: 0 };
    return;
  }
  const present = new Set(items().map((a) => a._id));
  const loaded = new Set(Object.keys(state.snapshot.countries ?? {})
    .filter((c) => kind() === 'airspace' || hasAirports(state.snapshot, c)));
  loaded.add(CUSTOM_COUNTRY);
  const orphans = sel.removed.filter((r) => !present.has(r.id));
  const inLoaded = orphans.filter((r) => !r.country?.length || r.country.some((c) => loaded.has(c)));
  const { matches, unmatched } = findMatches(inLoaded, items(), { fingerprints: fpsOf(), exclude: state.removed });
  state.suggestions = { matches, unmatched, notLoaded: orphans.length - inLoaded.length };
}

function acceptSuggestion(m) {
  setDecisions(relinkEntry(state.decisions, state.activeId, m.entry.id, items()[m.index]));
}

async function acceptSafe() {
  const safe = state.suggestions.matches.filter((m) => m.quality === 'sicher');
  if (!safe.length) return alert('Keine sicheren Vorschläge offen.');
  if (!confirm(`${plural(safe.length, 'sicheren Vorschlag', 'sichere Vorschläge')} übernehmen? Diese ${K().many} werden dann wieder entfernt.`)) return;
  for (const m of safe) acceptSuggestion(m);
  await redrawMap();
  renderAll();
}

function renderSuggestions() {
  const { matches, unmatched, notLoaded } = state.suggestions;
  const open = matches.length + unmatched.length;
  $('suggest-section').hidden = !open;
  if (open && !$('suggest-section').dataset.seen) {
    $('suggest-section').open = true;
    $('suggest-section').dataset.seen = '1';
  }
  $('suggest-count').textContent = open ? `(${open}${notLoaded ? `, ${notLoaded} aus nicht geladenen Ländern` : ''})` : '';
  $('suggest-accept-safe').disabled = !matches.some((m) => m.quality === 'sicher');

  const sorted = [...matches].sort((a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name, 'de'));
  const rows = sorted.slice(0, LIST_LIMIT).map((m) => {
    const a = items()[m.index];
    const renamed = a.name !== m.entry.name;
    return h('li', { title: m.reason },
      h('span', { class: `q ${m.quality}` }, m.quality),
      h('button', { class: 'link name', type: 'button', onclick: () => focus(m.index) },
        renamed ? `${m.entry.name} → ${a.name}` : a.name),
      h('button', { type: 'button', class: 'danger', title: `Übernehmen: ${K().one} wieder entfernen`,
        onclick: async () => { acceptSuggestion(m); map.setRemoved(m.index, true); state.removed.add(a._id); afterChange(); } }, 'Entfernen'),
      h('button', { type: 'button', title: `Verwerfen: ${K().one} bleibt in der Datei, alter Eintrag wird gelöscht`,
        onclick: () => { setDecisions(restoreAirspaces(state.decisions, state.activeId, [m.entry.id])); afterChange(); } }, 'Behalten'));
  });
  $('suggest-list').replaceChildren(...rows);

  $('gone-head').hidden = !unmatched.length;
  $('gone-list').replaceChildren(...unmatched.slice(0, LIST_LIMIT).map((e) =>
    h('li', {},
      h('span', { class: 'name', title: `${e.name} (${(e.country ?? []).join('/')})` }, e.name),
      h('button', { type: 'button', title: 'Eintrag aus der Löschliste streichen',
        onclick: () => { setDecisions(restoreAirspaces(state.decisions, state.activeId, [e.id])); afterChange(); } }, 'Aus Liste streichen'))));
}

// ---- Stand sichern / laden ---------------------------------------------------------

async function saveStand() {
  const sel = activeSel();
  const text = JSON.stringify(selectionToFile(sel, { snapshot: state.snapshot }), null, 1);
  const name = `bearbeitungsstand-${exportNameFor(sel.name).replace(/\.\w+$/, '')}-${new Date().toISOString().slice(0, 10)}.json`;
  try {
    const where = await saveFileAs(name, text);
    $('sel-summary').textContent = `„${sel.name}“ gesichert: ${where}`;
  } catch (err) {
    if (err.name !== 'AbortError') alert(`Sichern fehlgeschlagen: ${err.message}`);
  }
}

async function loadStand(file) {
  try {
    const r = selectionFromFile(state.decisions, await file.text());
    setDecisions(r.decisions);
    await switchSelection(r.id);
    const sel = activeSel();
    const present = new Set(items().map((a) => a._id));
    const direct = sel.removed.filter((e) => present.has(e.id)).length;
    $('sel-summary').textContent = `Geladen als „${sel.name}“ (${sel.exportName}): ${sel.removed.length} Einträge, `
      + `${direct} direkt zugeordnet, ${plural(state.suggestions.matches.length, 'Vorschlag', 'Vorschläge')}, `
      + `${state.suggestions.unmatched.length} nicht gefunden.`;
  } catch (err) {
    alert(`Laden fehlgeschlagen: ${err.message}`);
  }
}

// ---- Eigene Lufträume und Wegpunkte (Import) ---------------------------------------

async function saveCustom() {
  await state.store.writeText(PATHS.custom, JSON.stringify(state.custom));
}

/** Fragt, in welche Stände neue eigene Einträge sollen. @returns {Promise<Set<string>|null>} IDs der Stände */
/** „3 Lufträume“ / „1 Wegpunkt“ – importierte Punkte sind nicht immer Flugplätze. */
const ownCount = (k, n) => (k === 'airport' ? plural(n, 'Wegpunkt', 'Wegpunkte') : plural(n, 'Luftraum', 'Lufträume'));

function askStands(k, count, file) {
  const sels = state.decisions.selections.filter((s) => kindOf(s) === k);
  if (sels.length <= 1) return Promise.resolve(new Set(sels.map((s) => s.id)));
  return new Promise((resolve) => {
    const boxes = sels.map((s) => h('input', { type: 'checkbox', value: s.id, checked: true }));
    const dlg = h('dialog', { class: 'import-dialog' },
      h('h3', {}, `${ownCount(k, count).replace(/^(\d+) /, (_, n) => `${n} ${count === 1 ? 'neuer' : 'neue'} `)} aus „${file}“`),
      h('p', {}, 'In welche Bearbeitungsstände sollen sie? In den anderen werden sie gleich als entfernt markiert '
        + '(dort jederzeit wiederherstellbar).'),
      h('div', { class: 'checks' }, sels.map((s, i) => h('label', {}, boxes[i], ` ${s.name} → ${targetPath(s)}`))),
      h('div', { class: 'row buttons' },
        h('button', { type: 'button', class: 'primary', onclick: () => { dlg.close('ok'); } }, 'Übernehmen'),
        h('button', { type: 'button', onclick: () => dlg.close('cancel') }, 'Abbrechen')));
    dlg.addEventListener('close', () => {
      dlg.remove();
      resolve(dlg.returnValue === 'ok' ? new Set(boxes.filter((b) => b.checked).map((b) => b.value)) : null);
    });
    document.body.append(dlg);
    dlg.showModal();
  });
}

async function importCustom(file) {
  const status = $('custom-status');
  if (!state.store) return setStatus(status, 'Bitte zuerst den XCSoar-Ordner wählen.', true);
  if (!state.snapshot) return setStatus(status, 'Bitte zuerst Karten von openAIP laden.', true);
  const cupx = /\.cupx$/i.test(file.name);
  const k = /\.cupx?$/i.test(file.name) ? 'airport' : 'airspace';
  let bytes = null;
  let pictures = 0;
  let parsed;
  let errors;
  if (cupx) {
    bytes = new Uint8Array(await file.arrayBuffer());
    try {
      ({ items: parsed, errors, pictures } = await parseCupx(bytes, { file: file.name }));
    } catch (err) {
      return setStatus(status, `„${file.name}“: ${err.message}`, true);
    }
  } else {
    ({ items: parsed, errors } = (k === 'airport' ? parseCup : parseOpenAir)(await file.text(), { file: file.name }));
  }
  if (!parsed.length) {
    return setStatus(status, `In „${file.name}“ nichts gefunden${errors.length ? ` (${errors.length} fehlerhaft: ${errors.slice(0, 3).map((e) => `${e.name}: ${e.error}`).join('; ')})` : ''}. `
      + 'Erwartet: OpenAir (.txt) oder SeeYou-Wegpunkte (.cup, .cupx).', true);
  }
  const before = new Set(customItems(state.custom, k).map((a) => a._id));
  // CUPX: Originaldatei (mit Bildern) im Tool-Ordner ablegen; Bilder werden daraus gelesen
  const archive = cupx ? `${PATHS.pictures}/${file.name.replace(/[^\w.\- ]+/g, '_')}` : null;
  const { custom, replaced } = addImport(state.custom, { file: file.name, kind: k, items: parsed, archive });
  const fresh = parsed.filter((a) => !before.has(a._id));
  const stands = fresh.length ? await askStands(k, fresh.length, file.name) : new Set();
  if (!stands) return setStatus(status, 'Import abgebrochen.');

  // Weggefallene Einträge der ersetzten Datei aus allen Löschlisten streichen
  const now = new Set(customItems(custom, k).map((a) => a._id));
  const gone = (replaced?.items ?? []).map((a) => a._id).filter((id) => !now.has(id));
  let d = state.decisions;
  for (const s of d.selections.filter((x) => kindOf(x) === k)) {
    if (gone.length) d = restoreAirspaces(d, s.id, gone);
    if (fresh.length && !stands.has(s.id)) d = removeAirspaces(d, s.id, fresh, { reason: 'eigener Import' });
  }
  if (archive) {
    await state.store.writeBytes(archive, bytes);
    state.archives.set(archive, { bytes, index: readZipIndex(bytes) });
  }
  if (replaced?.archive && replaced.archive !== archive) {
    await state.store.remove(replaced.archive);
    state.archives.delete(replaced.archive);
  }
  state.custom = custom;
  await saveCustom();
  setDecisions(d);
  await setSnapshot(state.snapshot);
  const same = parsed.length - fresh.length;
  setStatus(status, [
    `„${file.name}“: ${ownCount(k, parsed.length)}${cupx ? ` mit ${pictures} Bildern` : ''} importiert`
      + (replaced ? ` (ersetzt den früheren Import; ${same} unverändert, ${fresh.length} neu, ${gone.length} weggefallen)` : '') + '.',
    errors.length ? `${errors.length} übersprungen: ${errors.slice(0, 5).map((e) => `${e.name} (Zeile ${e.line}: ${e.error})`).join('; ')}${errors.length > 5 ? ' …' : ''}` : '',
    kind() === k ? '' : `Zum Ansehen oben einen ${k === 'airport' ? 'Flugplatz' : 'Luftraum'}-Stand wählen (Wegpunkte erscheinen bei den Flugplätzen).`,
  ].filter(Boolean).join('\n'), errors.length > 0);
}

async function deleteImport(imp) {
  if (!confirm(`Import „${imp.file}“ (${ownCount(imp.kind, imp.items.length)}) löschen?\n\n`
    + 'Die Einträge verschwinden aus allen Bearbeitungsständen und beim nächsten Schreiben aus den Dateien. '
    + 'Die Originaldatei auf deinem PC bleibt unberührt.')) return;
  const ids = imp.items.map((a) => a._id);
  let d = state.decisions;
  for (const s of d.selections) d = restoreAirspaces(d, s.id, ids);
  state.custom = removeImport(state.custom, imp.id);
  if (imp.archive) {
    await state.store?.remove(imp.archive);
    state.archives.delete(imp.archive);
  }
  await saveCustom();
  setDecisions(d);
  await setSnapshot(state.snapshot);
  setStatus($('custom-status'), `Import „${imp.file}“ gelöscht.`);
}

function renderCustom() {
  const list = state.custom.imports;
  $('custom-count').textContent = list.length ? String(list.reduce((n, i) => n + i.items.length, 0)) : '';
  $('custom-list').replaceChildren(...[...list].sort((a, b) => a.kind.localeCompare(b.kind) || a.file.localeCompare(b.file, 'de')).map((imp) =>
    h('li', {},
      h('span', { class: 'name', title: `importiert ${fmtDate(imp.importedAt)}` }, imp.file),
      h('span', { class: 'meta' }, ownCount(imp.kind, imp.items.length) + (imp.archive ? ' + Bilder' : '')),
      h('button', { type: 'button', class: 'danger', title: 'Import löschen', onclick: () => deleteImport(imp).catch((e) => setStatus($('custom-status'), e.message, true)) }, 'Löschen'))));
}

// ---- Bilder aus importierten CUPX-Dateien ---------------------------------------

/** Import, aus dem ein eigener Wegpunkt stammt. */
function importOf(a) {
  const f = a.custom?.file?.toLowerCase();
  return state.custom.imports.find((i) => i.kind === 'airport' && i.file.toLowerCase() === f) ?? null;
}

/** Abgelegte CUPX eines Wegpunkts laden (einmal je Datei, dann im Speicher). */
async function loadArchive(a) {
  const path = importOf(a)?.archive;
  if (!path) return null;
  if (!state.archives.has(path)) {
    const file = await state.store?.readFile(path);
    if (!file) return null;
    const bytes = new Uint8Array(await file.arrayBuffer());
    state.archives.set(path, { bytes, index: readZipIndex(bytes) });
  }
  return state.archives.get(path);
}

const picUrls = new Map(); // "Pfad|Bild" → Blob-URL (bleibt für die Sitzung)

/** Bilder eines Wegpunkts ins Info-Fenster nachladen. */
async function showPictures(a, box) {
  const names = picNames(a);
  if (!names.length) return;
  box.textContent = names.length > 1 ? `${names.length} Bilder werden geladen …` : 'Bild wird geladen …';
  try {
    const arch = await loadArchive(a);
    if (!arch) {
      box.textContent = 'Bilder nicht gefunden – CUPX-Datei neu importieren.';
      return;
    }
    const imgs = [];
    for (const n of names) {
      const e = findPic(arch.index, n);
      if (!e) continue;
      const key = `${importOf(a).archive}|${n}`;
      if (!picUrls.has(key)) picUrls.set(key, URL.createObjectURL(new Blob([await entryData(arch.bytes, e)], { type: 'image/jpeg' })));
      const url = picUrls.get(key);
      imgs.push(h('img', { src: url, alt: n, title: 'Anklicken für große Ansicht', onclick: () => showPictureLarge(url, a.name) }));
    }
    box.replaceChildren(...imgs);
  } catch (err) {
    box.textContent = `Bilder konnten nicht geladen werden: ${err.message}`;
  }
}

function showPictureLarge(url, title) {
  const dlg = h('dialog', { class: 'picture-dialog', onclick: () => dlg.close(), onclose: () => dlg.remove() },
    h('img', { src: url, alt: title }), h('div', { class: 'meta' }, `${title} – Klick schließt`));
  document.body.append(dlg);
  dlg.showModal();
}

// ---- Klick-Info ----------------------------------------------------------------

function swatch(a) {
  return h('span', { class: 'swatch', style: `background:${K().color(a)}` });
}

function limitsText(a) {
  return `${describeLimit(a.lowerLimit)} – ${describeLimit(a.upperLimit)}`;
}

const byLower = (x, y) => {
  const a = K().sortValue(items()[x]);
  const b = K().sortValue(items()[y]);
  return typeof a === 'string' ? a.localeCompare(b, 'de') : a - b;
};

/**
 * Klick auf die Karte. Ist ein Filter aktiv, erscheinen nur die hervorgehobenen
 * Lufträume; die übrigen lassen sich per Knopf dazuholen.
 */
function showAt(indices, lngLat) {
  if (!indices.length) return map.closePopup();
  const shown = state.hits ? indices.filter((i) => state.hits.has(i)) : indices;
  const hidden = indices.length - shown.length;

  if (!shown.length) {
    map.select(null);
    map.popup(lngLat, h('div', { class: 'pick' },
      h('div', {}, `Hier ist kein hervorgehobener ${K().one}.`),
      h('button', { class: 'link more', type: 'button', onclick: () => showPick(indices, lngLat, 0) },
        `Trotzdem alle ${indices.length} hier zeigen`)));
    return;
  }
  if (shown.length === 1) return showInfo(shown[0], lngLat, hidden ? indices : null);
  showPick(shown, lngLat, hidden, indices);
}

function showPick(list, lngLat, hidden, all = null) {
  const el = h('div', { class: 'pick' },
    h('h3', {}, `${plural(list.length, K().one, K().many)} an dieser Stelle`),
    h('ul', {}, [...list].sort(byLower).map((i) => {
      const a = items()[i];
      return h('li', {},
        h('button', { class: 'link', type: 'button', onclick: () => showInfo(i, lngLat) }, swatch(a), a.name),
        h('span', { class: 'meta' }, `${K().meta(a)}${state.removed.has(a._id) ? ' · entfernt' : ''}`));
    })),
    hidden ? h('button', { class: 'link more', type: 'button', onclick: () => showPick(all, lngLat, 0) },
      `+ ${plural(hidden, 'weiterer', 'weitere')} (nicht hervorgehoben) zeigen`) : null);
  map.select(null);
  map.popup(lngLat, el);
}

function detailRows(a) {
  const rows = [
    ['Typ', describeType(a)],
    ['Klasse', describeClass(a)],
    ['Untergrenze', describeLimit(a.lowerLimit)],
    a.lowerLimitMin && ['Untergrenze min.', describeLimit(a.lowerLimitMin)],
    ['Obergrenze', describeLimit(a.upperLimit)],
    a.upperLimitMax && ['Obergrenze max.', describeLimit(a.upperLimitMax)],
    ['Land', countriesOf(a).map(countryName).join(', ') || '–'],
  ].filter(Boolean);
  // openAIP enthält manchmal dieselbe Frequenz doppelt – nur einmal zeigen, primäre zuerst
  const seen = new Set();
  const freqs = [...(a.frequencies ?? [])].sort((x, y) => (y.primary ? 1 : 0) - (x.primary ? 1 : 0));
  for (const f of freqs) {
    const text = `${f.value} MHz${f.name ? ` – ${f.name}` : ''}${f.remarks ? ` (${f.remarks})` : ''}`;
    if (seen.has(text) || seen.has(`${f.value} MHz`)) continue;
    rows.push([seen.size ? 'Frequenz (weitere)' : 'Frequenz', text, 'mono']);
    seen.add(text);
    seen.add(`${f.value} MHz`);
  }
  for (const x of a.transponderSettings ?? []) {
    rows.push(['Transponder', `${x.code}${x.remarks ? ` – ${x.remarks}` : ''}`, 'mono']);
  }
  const act = describeActivation(a);
  if (act.length) rows.push(['Aktivierung', act.join(', ')]);
  const hours = describeHours(a.hoursOfOperation);
  // „H24“ ist bei openAIP der Standardwert – neben NOTAM/Anforderung eher irreführend
  if (hours && !(hours === 'H24' && (a.byNotam || a.onDemand || a.onRequest))) rows.push(['Betriebszeit', hours]);
  if (a.custom) rows.push(['Quelle', `eigene Datei „${a.custom.file}“`]);
  else rows.push(['Geändert', fmtDate(a.updatedAt)], ['openAIP-ID', a._id]);
  return rows;
}

/** Details eines Flugplatzes für das Info-Fenster. */
function airportRows(a) {
  const elev = a.elevation?.value;
  const rows = [
    ['Art', describeAirportType(a)],
    a.icaoCode && ['ICAO', a.icaoCode],
    Number.isFinite(elev) && ['Höhe', `${Math.round(elev)} m / ${Math.round(elev / 0.3048)} ft MSL`],
  ].filter(Boolean);
  for (const [n, r] of describeRunways(a).entries()) rows.push([n ? 'Piste (weitere)' : 'Piste', r]);
  const seen = new Set();
  for (const f of [...(a.frequencies ?? [])].sort((x, y) => (y.primary ? 1 : 0) - (x.primary ? 1 : 0))) {
    const text = `${f.value} MHz – ${f.name || frequencyType(f)}${f.remarks ? ` (${f.remarks})` : ''}`;
    if (seen.has(text)) continue;
    rows.push([seen.size ? 'Frequenz (weitere)' : 'Frequenz', text, 'mono']);
    seen.add(text);
  }
  const tow = describeTowing(a);
  if (tow.length) rows.push(['Startarten', tow.join(', ')]);
  const flags = [a.ppr && 'PPR', a.private && 'privat', a.skydiveActivity && 'Fallschirmsprung', a.winchOnly && 'nur Windenstart'].filter(Boolean);
  if (flags.length) rows.push(['Hinweise', flags.join(', ')]);
  const hours = describeHours(a.hoursOfOperation);
  if (hours) rows.push(['Betriebszeit', hours]);
  if (a.custom) rows.push(['Quelle', `eigene Datei „${a.custom.file}“`]);
  else rows.push(['Land', countriesOf(a).map(countryName).join(', ') || '–'], ['Geändert', fmtDate(a.updatedAt)], ['openAIP-ID', a._id]);
  return rows;
}

function showInfo(index, lngLat, others = null) {
  const a = items()[index];
  const removed = state.removed.has(a._id);
  const rows = kind() === 'airport' ? airportRows(a) : detailRows(a);
  const pics = picNames(a).length ? h('div', { class: 'pictures' }) : null;
  const el = h('div', { class: 'info' },
    h('h3', {}, swatch(a), a.name, K().isProtected(a) ? h('span', { class: 'tag' }, 'geschützt') : null,
      removed ? h('span', { class: 'tag removed' }, 'entfernt') : null),
    h('table', {}, rows.map(([k, v, cls]) => h('tr', {}, h('td', {}, k), h('td', { class: cls }, v)))),
    a.remarks ? h('div', { class: 'remarks' }, a.remarks) : null,
    pics,
    h('div', { class: 'actions' },
      removed
        ? h('button', { type: 'button', onclick: () => restore(index, lngLat) }, 'Wiederherstellen')
        : h('button', { type: 'button', class: 'danger', onclick: () => remove(index, lngLat) }, 'Entfernen'),
      h('button', { type: 'button', onclick: () => map.zoomTo(index) }, 'Hinzoomen')),
    others ? h('button', { class: 'link more', type: 'button', onclick: () => showPick(others, lngLat, 0) },
      `Alle ${others.length} ${K().many} an dieser Stelle zeigen`) : null);
  map.popup(lngLat, el);
  map.select(index);
  if (pics) showPictures(a, pics);
}

// ---- Entfernen / Wiederherstellen ------------------------------------------------

function remove(index, lngLat) {
  const a = items()[index];
  if (K().isProtected(a) && !confirm(`„${a.name}“ ist ${K().protectedText}.\n\nWirklich aus „${activeSel().name}“ entfernen?`)) return;
  setDecisions(removeAirspaces(state.decisions, state.activeId, [a]));
  state.removed.add(a._id);
  map.setRemoved(index, true);
  afterChange();
  if (lngLat) showInfo(index, lngLat);
}

function restore(index, lngLat) {
  const a = items()[index];
  setDecisions(restoreAirspaces(state.decisions, state.activeId, [a._id]));
  state.removed.delete(a._id);
  map.setRemoved(index, false);
  afterChange();
  if (lngLat) showInfo(index, lngLat);
}

function afterChange() {
  renderChanges();
  computeSuggestions();
  renderSelectionBar();
  renderRemoved();
  renderHighlightList();
  renderSuggestions();
}

async function bulk(action) {
  if (!state.hits) return;
  const sel = activeSel();
  const hit = (i) => state.hits.has(i);
  let targets;
  const list = items();
  const k = K();
  if (action === 'remove') targets = list.filter((a, i) => hit(i) && !state.removed.has(a._id));
  else if (action === 'keep') targets = list.filter((a, i) => !hit(i) && !state.removed.has(a._id));
  else targets = list.filter((a, i) => hit(i) && state.removed.has(a._id));
  if (!targets.length) return alert('Dafür gibt es nichts zu tun.');

  const ctr = targets.filter(k.isProtected).length;
  const ctrNote = ctr ? `\n\nDarunter ${plural(ctr, 'Kontrollzone', 'Kontrollzonen')} (CTR)!` : '';
  const text = {
    remove: `${plural(targets.length, `hervorgehobenen ${k.one}`, `hervorgehobene ${k.many}`)} aus „${sel.name}“ entfernen?${ctrNote}`,
    keep: `Nur die Hervorgehobenen behalten: ${plural(targets.length, `anderer ${k.one} wird`, `andere ${k.many} werden`)} aus „${sel.name}“ entfernt.${ctrNote}`,
    restore: `${plural(targets.length, k.one, k.many)} in „${sel.name}“ zurückholen?`,
  }[action];
  if (!confirm(text)) return;

  setDecisions(action === 'restore'
    ? restoreAirspaces(state.decisions, sel.id, targets.map((a) => a._id))
    : removeAirspaces(state.decisions, sel.id, targets, { reason: action === 'keep' ? 'nicht hervorgehoben' : 'hervorgehoben' }));
  await redrawMap();
  renderAll();
}

function renderRemoved() {
  const byId = new Map(items().map((a, i) => [a._id, i]));
  const sel = activeSel();
  const shown = sel.removed.slice(0, LIST_LIMIT);
  const rows = shown.map((r) => {
    const i = byId.get(r.id);
    const inData = i !== undefined;
    return h('li', {},
      h('button', { class: 'link name', type: 'button', title: r.name, disabled: !inData, onclick: () => focus(i) }, r.name),
      h('span', { class: 'meta' }, inData ? '' : 'nicht im Datensatz'),
      h('button', {
        type: 'button',
        onclick: () => {
          if (inData) restore(i);
          else { setDecisions(restoreAirspaces(state.decisions, sel.id, [r.id])); afterChange(); }
        },
      }, 'Zurückholen'));
  });
  if (sel.removed.length > LIST_LIMIT) rows.push(h('li', { class: 'more' }, `… ${sel.removed.length - LIST_LIMIT} weitere`));
  $('removed-list').replaceChildren(...rows);
  $('removed-count').textContent = sel.removed.length ? `(${sel.removed.length})` : '';
}

function focus(index) {
  const g = items()[index].geometry;
  const [lng, lat] = g.type === 'Point' ? g.coordinates : g.coordinates[0][0];
  map.zoomTo(index);
  showInfo(index, { lng, lat });
}

// ---- Hervorheben ---------------------------------------------------------------

function currentFilter() {
  const num = $('max-lower').value.trim();
  return {
    keys: [...document.querySelectorAll('#filters input[data-group=type]:checked')].map((i) => i.value),
    props: [...document.querySelectorAll('#filters input[data-group=prop]:checked')].map((i) => i.value),
    cats: [...document.querySelectorAll('#filters input[data-group=cat]:checked')].map((i) => i.value),
    styles: [...document.querySelectorAll('#filters input[data-group=style]:checked')].map((i) => i.value),
    countries: [...state.hlCountries],
    num: num === '' ? null : Number(num),
    text: $('name-search').value,
  };
}

/** Filter-Oberfläche für eine Art aufbauen (Typ-Filter, Zahlen- und Textfeld, Legende). */
function buildFilterUi(k) {
  const saved = state.filterUi[k] ?? (k === 'airspace' ? { keys: settings.get('filter', { keys: [] }).keys } : {});
  const savedOf = { prop: saved.props, cat: saved.cats, style: saved.styles };
  const box = (f, group) => h('label', {}, h('input', {
    type: 'checkbox', value: f.key, 'data-group': group, checked: (savedOf[group] ?? saved.keys)?.includes(f.key),
    onchange: applyHighlight,
  }), f.label);
  if (k === 'airport') {
    // Eigene Wegpunkte (z. B. Außenlandefeld-Kataloge): Kategorie aus dem Namen, Art aus der Stil-Spalte
    const { categories, styles } = waypointFacets(state.airports);
    const count = (label, n) => [label, ' ', h('span', { class: 'meta' }, `(${n})`)];
    $('filters').replaceChildren(...[
      h('div', { class: 'group-head' }, 'Platzarten (eine davon)'), ...AIRPORT_TYPE_FILTERS.map((f) => box(f, 'type')),
      h('div', { class: 'group-head' }, 'Eigenschaften (alle angehakten)'), ...AIRPORT_PROP_FILTERS.map((f) => box(f, 'prop')),
      categories.length ? h('div', { class: 'group-head' }, 'Kategorie (eine davon)') : null,
      ...categories.map(([c, n]) => box({ key: c, label: count(categoryLabel(c), n) }, 'cat')),
      // Art eigener Wegpunkte (Wendepunkt, Berggipfel, Meldepunkt …), nur wenn es mehr als eine gibt
      styles.length > 1 ? h('div', { class: 'group-head' }, 'Eigene Wegpunkte: Art (eine davon)') : null,
      ...(styles.length > 1 ? styles : []).map(([x, n]) => box({ key: x, label: count(x, n) }, 'style')),
    ].filter(Boolean)); // replaceChildren würde null als Text „null“ einfügen
    $('legend').replaceChildren(...Object.values(AIRPORT_GROUPS).map((c) =>
      h('span', {}, h('i', { style: `background:${c.color};border-radius:50%;width:10px` }), c.label)));
  } else {
    $('filters').replaceChildren(...ALL_HIGHLIGHT_FILTERS.map((f) => box(f, 'type')));
    $('legend').replaceChildren(...Object.values(CATEGORY_STYLE).map((c) =>
      h('span', {}, h('i', { style: `background:${c.color}` }), c.label)));
  }
  $('num-filter-label').textContent = KIND[k].numLabel;
  $('max-lower').step = KIND[k].numStep;
  $('max-lower').value = saved.num ?? '';
  $('text-filter-label').textContent = KIND[k].textLabel;
  $('name-search').placeholder = KIND[k].textPlaceholder;
  $('name-search').value = saved.text ?? '';
  state.hlCountries = new Set(saved.countries ?? []);
  state.uiKind = k;
}

/** Beim Wechsel zwischen Luftraum- und Flugplatz-Stand: Filter je Art merken und tauschen. */
function rememberFilterUi() {
  const f = currentFilter();
  state.filterUi[state.uiKind] = { keys: f.keys, props: f.props, cats: f.cats, styles: f.styles, num: f.num, text: f.text, countries: f.countries };
}

function switchFilterUi(k) {
  rememberFilterUi();
  if (state.review) toggleReview({ silent: true });
  state.changeHl = null;
  buildFilterUi(k);
  renderCountryFilter();
}

/** Treffer berechnen: normale Filter oder – bei „Entfernte prüfen“ – alle entfernten. */
/** Einträge der aktiven Art im gezeichneten Gebiet (zwischengespeichert). */
function areaHits() {
  if (!state.area) return null;
  const list = items();
  const key = `${kind()}|${list.length}|${JSON.stringify(state.area)}`;
  if (state.areaCache?.key !== key) state.areaCache = { key, hits: itemsInArea(list, state.area) };
  return state.areaCache.hits;
}

function computeHits() {
  let filtered = K().highlight(items(), currentFilter());
  const inArea = areaHits();
  if (inArea) filtered = filtered ? new Set([...filtered].filter((i) => inArea.has(i))) : inArea;
  const only = changeSet();
  if (only) filtered = filtered ? new Set([...filtered].filter((i) => only.has(i))) : only;
  if (state.review) {
    // Prüfmodus: alle entfernten – aktive Filter grenzen sie weiter ein
    state.hits = new Set();
    items().forEach((a, i) => {
      if (state.removed.has(a._id) && (!filtered || filtered.has(i))) state.hits.add(i);
    });
  } else {
    state.hits = filtered;
  }
}

// ---- Gebiet (Kreis/Rechteck) ----------------------------------------------------

function renderArea() {
  const a = state.area;
  map.showArea(a);
  $('area-clear').hidden = !a;
  $('area-actions').hidden = !a;
  $('area-radius-row').hidden = a?.type !== 'circle';
  if (a?.type === 'circle' && document.activeElement !== $('area-radius')) $('area-radius').value = a.radiusKm;
  if (!$('area-info').dataset.drawing) {
    $('area-info').textContent = a
      ? `${describeArea(a)}. ${K().many} darin sind hervorgehoben (zusammen mit den übrigen Filtern).`
      : 'Z. B. Kreis um den Heimatflugplatz: Mittelpunkt drücken, Radius ziehen.';
  }
}

function setArea(area) {
  state.area = area;
  settings.set('area', area);
  renderArea();
  applyHighlight();
}

function drawArea(shape) {
  const btn = $(shape === 'circle' ? 'area-circle' : 'area-rect');
  if (btn.getAttribute('aria-pressed') === 'true') { map.stopDraw(); return; }
  for (const b of ['area-circle', 'area-rect']) $(b).setAttribute('aria-pressed', String($(b) === btn));
  const info = $('area-info');
  info.dataset.drawing = '1';
  info.textContent = shape === 'circle'
    ? 'Auf der Karte den Mittelpunkt drücken und mit gedrückter Maustaste den Radius ziehen. Esc bricht ab.'
    : 'Auf der Karte eine Ecke drücken und mit gedrückter Maustaste zur Gegenecke ziehen. Esc bricht ab.';
  map.startDraw(shape, {
    onDone: (area) => {
      for (const b of ['area-circle', 'area-rect']) $(b).setAttribute('aria-pressed', 'false');
      delete info.dataset.drawing;
      if (area) setArea(area);
      else renderArea(); // abgebrochen: altes Gebiet wieder zeigen
    },
  });
}

function applyHighlight() {
  if (kind() === 'airspace') settings.set('filter', { keys: currentFilter().keys });
  computeHits();
  map.showRemoved(state.review || $('show-removed').checked);
  map.setHighlight(state.hits);
  map.closePopup();
  renderHighlightList();
}

function toggleReview({ silent = false } = {}) {
  state.review = !state.review;
  const b = $('btn-review');
  b.setAttribute('aria-pressed', String(state.review));
  b.textContent = state.review ? 'Prüfen beenden' : 'Entfernte prüfen';
  $('review-hint').hidden = !state.review;
  // Im Prüfmodus sind nur „Alle zurückholen“ sinnvoll – „Nur diese behalten“ würde alles andere entfernen
  $('bulk-remove').disabled = state.review;
  $('bulk-keep').disabled = state.review;
  $('area-keep').disabled = state.review;
  $('area-remove').disabled = state.review;
  toggleCountryMenu(false);
  if (!silent) applyHighlight();
}

function renderHighlightList() {
  $('bulk').hidden = !state.hits;
  if (!state.hits) {
    $('hl-list').replaceChildren();
    $('hl-count').textContent = '';
    return;
  }
  const showRemoved = state.review || $('show-removed').checked;
  const list = items();
  const idx = [...state.hits].filter((i) => showRemoved || !state.removed.has(list[i]._id));
  idx.sort((x, y) => String(list[x].name).localeCompare(String(list[y].name), 'de'));
  const removedHits = state.hits.size - [...state.hits].filter((i) => !state.removed.has(list[i]._id)).length;
  $('hl-count').textContent = `(${state.hits.size}${removedHits ? `, davon ${removedHits} entfernt` : ''})`;
  const rows = idx.slice(0, LIST_LIMIT).map((i) => {
    const a = list[i];
    const removed = state.removed.has(a._id);
    return h('li', {},
      swatch(a),
      h('button', { class: 'link name', type: 'button', title: `${a.name}\n${K().meta(a)}`, onclick: () => focus(i) }, a.name),
      h('span', { class: 'meta' }, countryCodes(a)),
      removed
        ? h('button', { type: 'button', onclick: () => restore(i) }, 'Zurück')
        : h('button', { type: 'button', class: 'danger', title: 'Entfernen', onclick: () => remove(i) }, '✕'));
  });
  if (idx.length > LIST_LIMIT) rows.push(h('li', { class: 'more' }, `… ${idx.length - LIST_LIMIT} weitere – Filter enger stellen`));
  $('hl-list').replaceChildren(...rows);
}

// ---- Export ----------------------------------------------------------------------

/** Einen Stand schreiben. @returns {Promise<string|null>} Statuszeile oder null bei Abbruch */
async function exportSelection(sel) {
  const k = kindOf(sel);
  const ext = state.extDirs.get(sel.id);
  if (ext && !(await folderPermission(ext, true))) throw new Error(`Kein Schreibzugriff auf ${ext.name}`);
  const store = ext ? new FolderStore(ext) : state.store;
  const dir = ext ? '' : exportDirOf(sel);
  const path = dir ? `${dir}/${sel.exportName}` : sel.exportName;
  const key = ext ? `[${ext.name}]/${sel.exportName}` : path; // für „stammt von diesem Tool“
  const written_ = new Set(settings.get('writtenFiles', []));
  const existing = /\.cupx$/i.test(path) ? ((await store.readFile?.(path)) ? '' : null) : await store.readText(path);
  // OpenAir trägt eine Herkunftszeile; CUP kennt keine Kommentare → gemerkte eigene Dateien
  const ours = existing !== null && (existing.includes('erzeugt von luftraum-tool') || written_.has(key));
  if (existing !== null && !ours
      && !confirm(`${targetPath(sel)} existiert schon und stammt nicht von diesem Tool.\n\nÜberschreiben?`)) return null;

  const { kept, removed } = applySelection(itemsOf(k), sel);
  if (k === 'airport' && /\.cupx$/i.test(sel.exportName)) {
    for (const a of kept) if (picNames(a).length) await loadArchive(a);
    const r = writeCupx(kept, (a) => state.archives.get(importOf(a)?.archive) ?? null);
    const whereX = await store.writeBytes(path, r.bytes);
    written_.add(key);
    settings.set('writtenFiles', [...written_]);
    return `„${sel.name}“: ${r.written} ${KIND[k].many} mit ${r.pictures} Bildern → ${whereX}`
      + (r.missing ? `\n   ${r.missing} Bilder nicht gefunden (CUPX neu importieren)` : '')
      + (r.skipped.length ? `\n   ${r.skipped.length} übersprungen: ${r.skipped.map((s) => s.name).join(', ')}` : '');
  }
  const { text, written, skipped } = k === 'airport' ? writeCup(kept) : writeOpenAir(kept, {
    dataDate: state.snapshot.dataDate,
    fetchedAt: state.snapshot.fetchedAt,
    countries: Object.keys(state.snapshot.countries ?? {}),
    note: `Bearbeitungsstand: ${sel.name} - ${removed.length} Luftraeume entfernt`,
    version: `${APP_VERSION} (${APP_STAGE})`,
  });
  const where = await store.writeText(path, text);
  written_.add(key);
  settings.set('writtenFiles', [...written_]);
  const pics = k === 'airport' && sel.pictures ? `\n${await exportPictures(sel, kept)}` : '';
  return `„${sel.name}“: ${written} ${KIND[k].many} → ${where}${pics}`
    + (skipped.length ? `\n   ${skipped.length} übersprungen (fehlerhafte Geometrie): ${skipped.map((s) => s.name).join(', ')}` : '');
}

async function exportOpenAir(all) {
  const status = $('export-status');
  if (!state.snapshot) return setStatus(status, 'Noch keine Daten geladen.', true);
  if (!state.store) return setStatus(status, 'Bitte zuerst den XCSoar-Ordner wählen.', true);
  changeExportName();
  const lines = [];
  try {
    for (const sel of all ? state.decisions.selections : [activeSel()]) {
      lines.push((await exportSelection(sel)) ?? `„${sel.name}“: übersprungen`);
    }
    for (const k of ['airspace', 'airport']) {
      const names = (all ? state.decisions.selections : [activeSel()]).filter((s) => kindOf(s) === k && !/\.cupx$/i.test(s.exportName)).map((s) => `„${s.exportName}“`);
      if (names.length) lines.push(`In XCSoar einmalig unter ${KIND[k].xcsoar} ${names.join(', ')} eintragen.`);
    }
    setStatus(status, lines.join('\n'));
  } catch (err) {
    setStatus(status, `${lines.join('\n')}\nFehler beim Schreiben: ${err.message}`, true);
  }
}

// ---- Aufbau ----------------------------------------------------------------------

function buildCountries() {
  const saved = new Set(settings.get('countries', STANDARD_COUNTRIES));
  const update = () => {
    const sel = selectedCountries();
    settings.set('countries', sel);
    $('country-count').textContent = `(${sel.length} gewählt)`;
  };
  $('countries').replaceChildren(...EUROPE.map((c) =>
    h('label', { title: c.code }, h('input', { type: 'checkbox', value: c.code, checked: saved.has(c.code), onchange: update }), c.name)));
  const setAll = (fn) => {
    for (const i of document.querySelectorAll('#countries input')) i.checked = fn(i.value);
    update();
  };
  $('c-std').addEventListener('click', () => setAll((c) => STANDARD_COUNTRIES.includes(c)));
  $('c-all').addEventListener('click', () => setAll(() => true));
  $('c-none').addEventListener('click', () => setAll(() => false));
  update();
}

function buildControls() {
  buildCountries();

  buildFilterUi('airspace');

  $('api-key').value = settings.get('apiKey', '');
  $('api-key').addEventListener('change', () => settings.set('apiKey', $('api-key').value.trim()));
  // Haftungshinweis: beim ersten Start (und nach inhaltlicher Änderung) bestätigen lassen
  const DISCLAIMER_VERSION = 1;
  const disclaimer = $('disclaimer');
  // Derselbe Text steht auch in der Anleitung
  document.querySelector('#guide .liability-text').replaceChildren(
    disclaimer.querySelector('.liability-text ul').cloneNode(true));
  const showDisclaimer = () => { if (!disclaimer.open) disclaimer.showModal(); };
  $('btn-disclaimer-ok').addEventListener('click', () => {
    settings.set('disclaimerAccepted', DISCLAIMER_VERSION);
    disclaimer.close();
  });
  disclaimer.addEventListener('cancel', (e) => {
    if (settings.get('disclaimerAccepted', 0) < DISCLAIMER_VERSION) e.preventDefault();
  });
  disclaimer.addEventListener('close', () => {
    if (settings.get('disclaimerAccepted', 0) < DISCLAIMER_VERSION) queueMicrotask(showDisclaimer);
  });
  disclaimer.addEventListener('click', (e) => {
    if (e.target === disclaimer && settings.get('disclaimerAccepted', 0) >= DISCLAIMER_VERSION) disclaimer.close();
  });
  $('link-disclaimer').addEventListener('click', (e) => { e.preventDefault(); showDisclaimer(); });
  if (settings.get('disclaimerAccepted', 0) < DISCLAIMER_VERSION) showDisclaimer();

  const guide = $('guide');
  $('btn-guide').addEventListener('click', () => guide.showModal());
  $('btn-handbook').addEventListener('click', () => window.open('handbuch/', '_blank', 'noopener'));
  guide.addEventListener('click', (e) => {
    // Klick auf ✕ oder auf den abgedunkelten Rand schließt
    if (e.target.closest('[data-close]') || e.target === guide) guide.close();
  });

  $('key-help-btn').addEventListener('click', () => {
    const help = $('key-help');
    help.hidden = !help.hidden;
    $('key-help-btn').setAttribute('aria-expanded', String(!help.hidden));
  });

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
  $('btn-review').addEventListener('click', toggleReview);
  $('hl-country-btn').addEventListener('click', (e) => { e.stopPropagation(); toggleCountryMenu(); });
  $('hl-country-menu').addEventListener('click', (e) => e.stopPropagation());
  // Menü klappt von selbst wieder zu, sobald die Maus es verlässt – so deckt es nichts dauerhaft ab
  let closeTimer = null;
  const dd = $('hl-country-btn').parentElement;
  dd.addEventListener('mouseleave', () => { closeTimer = setTimeout(() => toggleCountryMenu(false), 350); });
  dd.addEventListener('mouseenter', () => clearTimeout(closeTimer));
  $('hl-c-done').addEventListener('click', () => toggleCountryMenu(false));
  document.addEventListener('click', () => toggleCountryMenu(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleCountryMenu(false); });
  $('hl-c-clear').addEventListener('click', () => {
    state.hlCountries.clear();
    renderCountryFilter();
    applyHighlight();
    toggleCountryMenu(false);
  });
  $('suggest-accept-safe').addEventListener('click', acceptSafe);
  $('sel-save').addEventListener('click', saveStand);
  $('sel-load').addEventListener('click', () => $('sel-file').click());
  $('export-format').addEventListener('change', changeExportFormat);
  $('export-pictures').addEventListener('change', changeExportPictures);
  $('custom-import').addEventListener('click', () => $('custom-file').click());
  $('custom-file').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    for (const f of files) await importCustom(f).catch((err) => setStatus($('custom-status'), `Import fehlgeschlagen: ${err.message}`, true));
  });
  $('sel-file').addEventListener('change', (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (f) loadStand(f);
  });
  $('area-circle').addEventListener('click', () => drawArea('circle'));
  $('area-rect').addEventListener('click', () => drawArea('rect'));
  $('area-clear').addEventListener('click', () => setArea(null));
  $('area-radius').addEventListener('change', () => {
    const r = Number($('area-radius').value);
    if (state.area?.type === 'circle' && r > 0) setArea(circleArea(state.area.center, r));
  });
  $('area-keep').addEventListener('click', () => bulk('keep'));
  $('area-remove').addEventListener('click', () => bulk('remove'));
  state.area = parseArea(settings.get('area', null));
  map.ready.then(renderArea);
  $('btn-hl-clear').addEventListener('click', () => {
    if (state.area) { state.area = null; settings.set('area', null); renderArea(); }
    for (const i of document.querySelectorAll('#filters input')) i.checked = false;
    $('max-lower').value = '';
    $('name-search').value = '';
    state.hlCountries.clear();
    state.changeHl = null;
    renderCountryFilter();
    renderChanges();
    applyHighlight();
  });
  $('changes-hl-added').addEventListener('click', () => toggleChangeHighlight('added'));
  $('changes-hl-changed').addEventListener('click', () => toggleChangeHighlight('changed'));
  $('changes-ack').addEventListener('click', acknowledgeChanges);
  $('bulk-remove').addEventListener('click', () => bulk('remove'));
  $('bulk-keep').addEventListener('click', () => bulk('keep'));
  $('bulk-restore').addEventListener('click', () => bulk('restore'));

  $('sel-select').addEventListener('change', (e) => switchSelection(e.target.value));
  $('sel-new').addEventListener('click', () => newSelection(false));
  $('sel-copy').addEventListener('click', () => newSelection(true));
  $('sel-rename').addEventListener('click', renameSelection);
  $('sel-delete').addEventListener('click', removeSelection);
  $('export-name').addEventListener('change', changeExportName);
  $('btn-dir').addEventListener('click', changeExportDir);
  $('btn-dir-reset').addEventListener('click', resetExportDir);

  $('btn-fetch').addEventListener('click', () => loadMaps(false));
  $('btn-check').addEventListener('click', () => checkForNewMaps());
  $('btn-fetch-force').addEventListener('click', () => {
    if (confirm('Alle gewählten Länder komplett neu von openAIP laden?')) loadMaps(true);
  });
  $('btn-export').addEventListener('click', () => exportOpenAir(false));
  $('btn-export-all').addEventListener('click', () => exportOpenAir(true));
  $('btn-folder').addEventListener('click', async () => {
    try {
      const handle = await pickFolder();
      if (isXcsoarSubfolder(handle.name) && !confirm(`„${handle.name}“ ist ein Unterordner des XCSoar-Ordners.\n\n`
        + 'Bitte den übergeordneten Ordner wählen (bei dir xcsoar-sync), sonst landen Arbeitsdaten und Dateien an der falschen Stelle.\n\n'
        + `Trotzdem „${handle.name}“ verwenden?`)) return;
      await saveRootFolder(handle);
      await connectFolder(handle, true);
    } catch (err) {
      if (err.name !== 'AbortError') banner(`Ordner konnte nicht geöffnet werden: ${err.message}`);
    }
  });
}

/**
 * Eigener Service Worker (sw.js) holt jede Programmdatei frisch vom Server.
 * Zusätzlich: Steht auf dem Server schon eine neuere Version, als hier läuft,
 * gibt es einen Hinweis mit Knopf zum Neuladen.
 */
async function setupUpdates() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service Worker:', err));
  }
  try {
    const res = await fetch(`./app/version.js?t=${Date.now()}`, { cache: 'no-store' });
    const remote = (await res.text()).match(/APP_VERSION = '([^']+)'/)?.[1];
    if (remote && remote !== APP_VERSION) {
      const b = $('update-hint');
      b.hidden = false;
      b.replaceChildren(`Neue Version ${remote} verfügbar (hier läuft noch ${APP_VERSION}). `,
        h('button', { type: 'button', class: 'primary', onclick: () => location.reload() }, 'Jetzt neu laden'));
    }
  } catch { /* offline – kein Hinweis */ }
}

async function start() {
  $('app-version').textContent = `${APP_STAGE} ${APP_VERSION}`;
  setupUpdates();
  buildControls();
  renderSelectionBar();

  // Entwicklungsmodus: ?snapshot=data/xyz.json lädt einen Snapshot ohne Ordner.
  const devSnapshot = new URLSearchParams(location.search).get('snapshot');
  if (devSnapshot) {
    await useStore(new BrowserStore());
    const res = await fetch(devSnapshot);
    await setSnapshot(await res.json(), { zoom: true });
    setStatus($('fetch-status'), `Entwicklungsmodus: ${devSnapshot}`);
    return;
  }

  if (!hasFolderAccess()) {
    $('btn-folder').hidden = true;
    await useStore(new BrowserStore());
    banner('Dieser Browser kann nicht direkt in Ordner schreiben – das betrifft Firefox und Safari '
      + '(bei Brave ist es standardmäßig abgeschaltet).\n'
      + 'Bitte Google Chrome oder Microsoft Edge verwenden (auch Chromium, Opera oder Vivaldi gehen). '
      + 'Hier werden die Dateien nur heruntergeladen, der Snapshot wird nicht gespeichert und Bearbeitungsstände '
      + 'bleiben nur in diesem Browser.');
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
window.__luftraum = { state, map, setSnapshot, loadStand, checkForNewMaps, useStore };
