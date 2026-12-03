// Oberfläche der PC-Anwendung. Verbindet Speicher, Kern und Karte.

import { AirspaceMap } from './map.js';
import {
  PATHS, snapshotPath, hasFolderAccess, loadSavedFolder, pickFolder, folderPermission,
  FolderStore, BrowserStore,
} from './storage.js';
import { fetchCountryAirspaces, OpenAipError } from '../core/openaip.js';
import { buildSnapshot, countriesOf } from '../core/snapshot.js';
import { writeOpenAir } from '../core/openair.js';
import { airacCycle, cyclesStartedSince } from '../core/airac.js';
import { EUROPE, STANDARD_COUNTRIES, countryName } from '../core/countries.js';
import {
  DEFAULT_EXPORT, emptyDecisions, parseDecisions, getSelection, addSelection, updateSelectionMeta,
  deleteSelection, removeAirspaces, restoreAirspaces, applySelection, removedIds,
} from '../core/decisions.js';
import {
  CATEGORY_STYLE, ALL_HIGHLIGHT_FILTERS, colorCategory, describeLimit, describeType, describeClass,
  describeHours, describeActivation, highlightMatches, isCtr, limitFeet,
} from '../core/categories.js';

const LIST_LIMIT = 400;

// ---- Zustand ------------------------------------------------------------------

const state = {
  store: null,          // FolderStore | BrowserStore
  snapshot: null,       // { fetchedAt, dataDate, countries, airspaces }
  airspaces: [],        // = snapshot.airspaces (Index = Feature-ID auf der Karte)
  decisions: emptyDecisions(),
  activeId: null,       // ID des aktiven Bearbeitungsstands (je Gerät gemerkt)
  removed: new Set(),   // openAIP-IDs, die im aktiven Stand entfernt sind
  hits: null,           // Set<number> | null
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
  const warnings = [];

  if (store.kind === 'folder' && !(await store.looksLikeXcsoar())) {
    warnings.push(`„${store.label}“ sieht nicht wie ein XCSoar-Ordner aus (kein airspace/, profiles/ …). Bitte prüfen.`);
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

  const conflicts = [
    ...(await store.list(PATHS.toolDir)).map((n) => `${PATHS.toolDir}/${n}`),
    ...(await store.list(PATHS.airspaceDir)).map((n) => `${PATHS.airspaceDir}/${n}`),
  ].filter((n) => n.includes('.sync-conflict'));
  if (conflicts.length) {
    warnings.push(`Syncthing-Konflikt: ${conflicts.join(', ')}. PC und Handy haben gleichzeitig geändert – bitte prüfen und die Konfliktdatei danach löschen.`);
  }
  banner(warnings.join('\n') || null);

  renderSelectionBar();
  const snaps = (await store.list(PATHS.toolDir)).filter((n) => /^snapshot-\d{4}-\d{2}-\d{2}\.json$/.test(n));
  if (snaps.length) {
    const name = snaps[snaps.length - 1];
    setStatus($('fetch-status'), `Lese ${name} …`);
    const text = await store.readText(`${PATHS.toolDir}/${name}`);
    await setSnapshot(JSON.parse(text), { zoom: true });
    setStatus($('fetch-status'), `Geladen: ${name}`);
  } else {
    setStatus($('fetch-status'), 'Noch kein Snapshot im Ordner – Länder wählen und „Karten von openAIP laden“.');
  }
  renderAll();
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
  state.airspaces = snapshot.airspaces ?? [];
  await redrawMap();
  if (zoom) map.zoomToAll();
  renderAll();
}

/** Karte komplett neu befüllen (nach Wechsel des Stands oder Sammelaktionen). */
async function redrawMap() {
  state.removed = removedIds(activeSel());
  map.closePopup();
  await map.setAirspaces(state.airspaces, state.removed);
  state.hits = highlightMatches(state.airspaces, currentFilter());
  map.setHighlight(state.hits);
}

function renderAll() {
  renderSnapshotInfo();
  renderSelectionBar();
  renderRemoved();
  renderHighlightList();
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
  $('snap-count').textContent = `${state.airspaces.length} aus ${Object.keys(s.countries ?? {}).join(', ')}`;
}

// ---- Bearbeitungsstände ----------------------------------------------------------

function renderSelectionBar() {
  const sel = activeSel();
  $('sel-select').replaceChildren(...state.decisions.selections.map((s) =>
    h('option', { value: s.id, selected: s.id === sel.id }, `${s.name}  →  ${s.exportName}`)));
  $('sel-delete').disabled = state.decisions.selections.length <= 1;
  const removedHere = state.airspaces.filter((a) => state.removed.has(a._id)).length;
  $('sel-summary').textContent = state.snapshot
    ? `${state.airspaces.length - removedHere} von ${state.airspaces.length} Lufträumen enthalten, ${removedHere} entfernt.`
    : '';
  if (document.activeElement !== $('export-name')) $('export-name').value = sel.exportName;
}

async function switchSelection(id) {
  state.activeId = getSelection(state.decisions, id).id;
  settings.set('activeSelection', state.activeId);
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
  const name = prompt(copy ? `Name für die Kopie von „${src.name}“:` : 'Name des neuen Bearbeitungsstands (anfangs sind alle Lufträume enthalten):',
    copy ? `${src.name} (Kopie)` : '');
  if (!name?.trim()) return;
  let id = null;
  if (tryDecisions(() => {
    const r = addSelection(state.decisions, { name, copyFrom: copy ? src.id : null });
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
    + `Die Datei airspace/${sel.exportName} bleibt bestehen und muss ggf. von Hand gelöscht werden.`)) return;
  if (tryDecisions(() => deleteSelection(state.decisions, sel.id))) await switchSelection(state.decisions.selections[0].id);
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

async function fetchFromOpenAip() {
  const apiKey = $('api-key').value.trim();
  const countries = selectedCountries();
  const status = $('fetch-status');
  if (!state.store) return setStatus(status, 'Bitte zuerst den XCSoar-Ordner wählen.', true);
  if (!apiKey) return setStatus(status, 'Bitte zuerst den openAIP-API-Schlüssel eintragen (siehe „?“).', true);
  if (!countries.length) return setStatus(status, 'Bitte mindestens ein Land wählen.', true);

  $('btn-fetch').disabled = true;
  try {
    const results = [];
    const failed = [];
    for (const [n, c] of countries.entries()) {
      try {
        results.push(await fetchCountryAirspaces(c, {
          apiKey, pageDelayMs: 300,
          onProgress: ({ page, totalPages, loaded }) =>
            setStatus(status, `${countryName(c)}: Seite ${page}/${totalPages ?? '?'} – ${loaded} Lufträume\n(${n + 1} von ${countries.length} Ländern)`),
        }));
      } catch (err) {
        // Schlüsselproblem betrifft alle Länder → sofort abbrechen
        if (err instanceof OpenAipError && (err.status === 401 || err.status === 403)) throw err;
        failed.push(`${countryName(c)} (${err.message})`);
      }
    }
    if (!results.length) throw new Error(`Kein Land konnte geladen werden: ${failed.join('; ')}`);
    if (failed.length && !confirm(`Nicht geladen: ${failed.join('; ')}.\n\nMit den übrigen ${results.length} Ländern weitermachen?`)) {
      setStatus(status, 'Abgebrochen – bisheriger Stand bleibt.');
      return;
    }
    const snapshot = buildSnapshot(results);
    const path = snapshotPath(snapshot.fetchedAt.slice(0, 10));
    const where = await state.store.writeText(path, JSON.stringify(snapshot));
    await setSnapshot(snapshot, { zoom: true });
    setStatus(status, [
      `${snapshot.airspaces.length} Lufträume geladen.`,
      failed.length ? `Fehlend: ${failed.join('; ')}` : '',
      where ? `Gespeichert: ${where}` : 'Ohne Ordner nicht gespeichert.',
    ].filter(Boolean).join('\n'));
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

const byLower = (x, y) => limitFeet(state.airspaces[x].lowerLimit) - limitFeet(state.airspaces[y].lowerLimit);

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
      h('div', {}, 'Hier ist kein hervorgehobener Luftraum.'),
      h('button', { class: 'link more', type: 'button', onclick: () => showPick(indices, lngLat, 0) },
        `Trotzdem alle ${indices.length} hier zeigen`)));
    return;
  }
  if (shown.length === 1) return showInfo(shown[0], lngLat, hidden ? indices : null);
  showPick(shown, lngLat, hidden, indices);
}

function showPick(list, lngLat, hidden, all = null) {
  const el = h('div', { class: 'pick' },
    h('h3', {}, `${plural(list.length, 'Luftraum', 'Lufträume')} an dieser Stelle`),
    h('ul', {}, [...list].sort(byLower).map((i) => {
      const a = state.airspaces[i];
      return h('li', {},
        h('button', { class: 'link', type: 'button', onclick: () => showInfo(i, lngLat) }, swatch(a), a.name),
        h('span', { class: 'meta' }, `${describeType(a)} · ${limitsText(a)}${state.removed.has(a._id) ? ' · entfernt' : ''}`));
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
  rows.push(['Geändert', fmtDate(a.updatedAt)], ['openAIP-ID', a._id]);
  return rows;
}

function showInfo(index, lngLat, others = null) {
  const a = state.airspaces[index];
  const removed = state.removed.has(a._id);
  const el = h('div', { class: 'info' },
    h('h3', {}, swatch(a), a.name, isCtr(a) ? h('span', { class: 'tag' }, 'geschützt') : null,
      removed ? h('span', { class: 'tag removed' }, 'entfernt') : null),
    h('table', {}, detailRows(a).map(([k, v, cls]) => h('tr', {}, h('td', {}, k), h('td', { class: cls }, v)))),
    a.remarks ? h('div', { class: 'remarks' }, a.remarks) : null,
    h('div', { class: 'actions' },
      removed
        ? h('button', { type: 'button', onclick: () => restore(index, lngLat) }, 'Wiederherstellen')
        : h('button', { type: 'button', class: 'danger', onclick: () => remove(index, lngLat) }, 'Entfernen'),
      h('button', { type: 'button', onclick: () => map.zoomTo(index) }, 'Hinzoomen')),
    others ? h('button', { class: 'link more', type: 'button', onclick: () => showPick(others, lngLat, 0) },
      `Alle ${others.length} Lufträume an dieser Stelle zeigen`) : null);
  map.popup(lngLat, el);
  map.select(index);
}

// ---- Entfernen / Wiederherstellen ------------------------------------------------

function remove(index, lngLat) {
  const a = state.airspaces[index];
  if (isCtr(a) && !confirm(`„${a.name}“ ist eine Kontrollzone (CTR).\n\nWirklich aus „${activeSel().name}“ entfernen?`)) return;
  setDecisions(removeAirspaces(state.decisions, state.activeId, [a]));
  state.removed.add(a._id);
  map.setRemoved(index, true);
  afterChange();
  if (lngLat) showInfo(index, lngLat);
}

function restore(index, lngLat) {
  const a = state.airspaces[index];
  setDecisions(restoreAirspaces(state.decisions, state.activeId, [a._id]));
  state.removed.delete(a._id);
  map.setRemoved(index, false);
  afterChange();
  if (lngLat) showInfo(index, lngLat);
}

function afterChange() {
  renderSelectionBar();
  renderRemoved();
  renderHighlightList();
}

async function bulk(action) {
  if (!state.hits) return;
  const sel = activeSel();
  const hit = (i) => state.hits.has(i);
  let targets;
  if (action === 'remove') targets = state.airspaces.filter((a, i) => hit(i) && !state.removed.has(a._id));
  else if (action === 'keep') targets = state.airspaces.filter((a, i) => !hit(i) && !state.removed.has(a._id));
  else targets = state.airspaces.filter((a, i) => hit(i) && state.removed.has(a._id));
  if (!targets.length) return alert('Dafür gibt es nichts zu tun.');

  const ctr = targets.filter(isCtr).length;
  const ctrNote = ctr ? `\n\nDarunter ${plural(ctr, 'Kontrollzone', 'Kontrollzonen')} (CTR)!` : '';
  const text = {
    remove: `${plural(targets.length, 'hervorgehobenen Luftraum', 'hervorgehobene Lufträume')} aus „${sel.name}“ entfernen?${ctrNote}`,
    keep: `Nur die Hervorgehobenen behalten: ${plural(targets.length, 'anderer Luftraum wird', 'andere Lufträume werden')} aus „${sel.name}“ entfernt.${ctrNote}`,
    restore: `${plural(targets.length, 'Luftraum', 'Lufträume')} in „${sel.name}“ zurückholen?`,
  }[action];
  if (!confirm(text)) return;

  setDecisions(action === 'restore'
    ? restoreAirspaces(state.decisions, sel.id, targets.map((a) => a._id))
    : removeAirspaces(state.decisions, sel.id, targets, { reason: action === 'keep' ? 'nicht hervorgehoben' : 'hervorgehoben' }));
  await redrawMap();
  renderAll();
}

function renderRemoved() {
  const byId = new Map(state.airspaces.map((a, i) => [a._id, i]));
  const sel = activeSel();
  const shown = sel.removed.slice(0, LIST_LIMIT);
  const items = shown.map((r) => {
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
  if (sel.removed.length > LIST_LIMIT) items.push(h('li', { class: 'more' }, `… ${sel.removed.length - LIST_LIMIT} weitere`));
  $('removed-list').replaceChildren(...items);
  $('removed-count').textContent = sel.removed.length ? `(${sel.removed.length})` : '';
}

function focus(index) {
  const ring = state.airspaces[index].geometry.coordinates[0];
  map.zoomTo(index);
  showInfo(index, { lng: ring[0][0], lat: ring[0][1] });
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
  map.closePopup();
  renderHighlightList();
}

function renderHighlightList() {
  const list = $('hl-list');
  $('bulk').hidden = !state.hits;
  if (!state.hits) {
    list.replaceChildren();
    $('hl-count').textContent = '';
    return;
  }
  const showRemoved = $('show-removed').checked;
  const idx = [...state.hits].filter((i) => showRemoved || !state.removed.has(state.airspaces[i]._id));
  idx.sort((x, y) => state.airspaces[x].name.localeCompare(state.airspaces[y].name, 'de'));
  const removedHits = state.hits.size - [...state.hits].filter((i) => !state.removed.has(state.airspaces[i]._id)).length;
  $('hl-count').textContent = `(${state.hits.size}${removedHits ? `, davon ${removedHits} entfernt` : ''})`;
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

/** Einen Stand schreiben. @returns {Promise<string|null>} Statuszeile oder null bei Abbruch */
async function exportSelection(sel) {
  const path = `${PATHS.airspaceDir}/${sel.exportName}`;
  const existing = await state.store.readText(path);
  if (existing !== null && !existing.includes('erzeugt von luftraum-tool')
      && !confirm(`airspace/${sel.exportName} existiert schon und stammt nicht von diesem Tool.\n\nÜberschreiben?`)) return null;

  const { kept, removed } = applySelection(state.airspaces, sel);
  const { text, written, skipped } = writeOpenAir(kept, {
    dataDate: state.snapshot.dataDate,
    fetchedAt: state.snapshot.fetchedAt,
    countries: Object.keys(state.snapshot.countries ?? {}),
    note: `Bearbeitungsstand: ${sel.name} - ${removed.length} Luftraeume entfernt`,
  });
  const where = await state.store.writeText(path, text);
  return `„${sel.name}“: ${written} Lufträume → ${where}`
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
    const names = (all ? state.decisions.selections : [activeSel()]).map((s) => `„${s.exportName}“`).join(', ');
    lines.push(`In XCSoar einmalig unter Konfiguration → Lufträume ${names} eintragen.`);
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

  const savedFilter = settings.get('filter', { keys: [] });
  $('filters').replaceChildren(...ALL_HIGHLIGHT_FILTERS.map((f) =>
    h('label', {}, h('input', { type: 'checkbox', value: f.key, checked: savedFilter.keys.includes(f.key), onchange: applyHighlight }), f.label)));

  $('legend').replaceChildren(...Object.values(CATEGORY_STYLE).map((c) =>
    h('span', {}, h('i', { style: `background:${c.color}` }), c.label)));

  $('api-key').value = settings.get('apiKey', '');
  $('api-key').addEventListener('change', () => settings.set('apiKey', $('api-key').value.trim()));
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
  $('btn-hl-clear').addEventListener('click', () => {
    for (const i of document.querySelectorAll('#filters input')) i.checked = false;
    $('max-lower').value = '';
    $('name-search').value = '';
    applyHighlight();
  });
  $('bulk-remove').addEventListener('click', () => bulk('remove'));
  $('bulk-keep').addEventListener('click', () => bulk('keep'));
  $('bulk-restore').addEventListener('click', () => bulk('restore'));

  $('sel-select').addEventListener('change', (e) => switchSelection(e.target.value));
  $('sel-new').addEventListener('click', () => newSelection(false));
  $('sel-copy').addEventListener('click', () => newSelection(true));
  $('sel-rename').addEventListener('click', renameSelection);
  $('sel-delete').addEventListener('click', removeSelection);
  $('export-name').addEventListener('change', changeExportName);

  $('btn-fetch').addEventListener('click', fetchFromOpenAip);
  $('btn-export').addEventListener('click', () => exportOpenAir(false));
  $('btn-export-all').addEventListener('click', () => exportOpenAir(true));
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
    banner('Dieser Browser kann nicht direkt in Ordner schreiben (z. B. Firefox). Bitte Chrome/Chromium verwenden – '
      + 'sonst wird die Datei nur heruntergeladen und der Snapshot nicht gespeichert.');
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
