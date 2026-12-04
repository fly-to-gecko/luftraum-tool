// Eigene Lufträume (OpenAir) und Wegpunkte (SeeYou CUP) aus Dateien importieren.
// Die Einträge werden in openAIP-ähnliche Objekte umgewandelt, damit Karte, Filter,
// Bearbeitungsstände und Info-Fenster sie wie openAIP-Daten behandeln. Für den Export
// bleibt der Originaltext erhalten (OpenAir-Block bzw. CUP-Felder) – Kreisbögen und
// eigene Beschreibungen gehen so nicht verloren.

import { AIRSPACE_TYPES, UNIT, DATUM } from './enums.js';
import { readZipIndex, entryData } from './zip.js';

export const CUSTOM_FORMAT = 1;
/** „Land“ eigener Einträge – erscheint im Länderfilter als „Eigene (importiert)“. */
export const CUSTOM_COUNTRY = 'EIGEN';

const NM_KM = 1.852;
const R_KM = 6371.0088;

/** FNV-1a 32 Bit als Hex – stabile IDs: gleicher Inhalt → gleiche ID, auch nach erneutem Import. */
function fnv(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function uniqueIds(prefix, keys) {
  const seen = new Map();
  return keys.map((k) => {
    const base = `${prefix}-${fnv(k)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  });
}

// ---- Geometrie ---------------------------------------------------------------------

const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/** Punkt in `distKm` Entfernung unter Kurs `bearing` (Grad, 0 = Nord). [lon, lat] */
export function destination([lon, lat], bearing, distKm) {
  const d = distKm / R_KM;
  const b = rad(bearing);
  const p1 = rad(lat);
  const l1 = rad(lon);
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [deg(l2), deg(p2)];
}

function bearingTo([lon1, lat1], [lon2, lat2]) {
  const p1 = rad(lat1);
  const p2 = rad(lat2);
  const dl = rad(lon2 - lon1);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

function distanceKm([lon1, lat1], [lon2, lat2]) {
  const s = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.sqrt(s));
}

/** Bogenpunkte von Kurs `from` nach `to` um `center` (clockwise: Kurs wächst). */
function arcPoints(center, radiusKm, from, to, clockwise, step = 5) {
  const norm = (x) => ((x % 360) + 360) % 360;
  const sweep = to - from === 360 ? 360 : clockwise ? norm(to - from) : -norm(from - to);
  const n = Math.max(1, Math.ceil(Math.abs(sweep) / step));
  const pts = [];
  for (let i = 0; i <= n; i++) pts.push(destination(center, from + (sweep * i) / n, radiusKm));
  return pts;
}

// ---- OpenAir -----------------------------------------------------------------------

/** "48:12:30" / "48:12.5" / "48.2083" → Grad */
function parseDms(text) {
  const parts = text.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return NaN;
  return (parts[0] ?? 0) + (parts[1] ?? 0) / 60 + (parts[2] ?? 0) / 3600;
}

const COORD_RE = /([\d.:]+)\s*([NS])\s*,?\s*([\d.:]+)\s*([EW])/i;

/** OpenAir-Koordinate → [lon, lat]; wirft bei Unlesbarem. */
export function parseOpenAirCoord(text) {
  const m = COORD_RE.exec(text);
  if (!m) throw new Error(`Koordinate nicht lesbar: ${text.trim()}`);
  const lat = parseDms(m[1]) * (m[2].toUpperCase() === 'S' ? -1 : 1);
  const lon = parseDms(m[3]) * (m[4].toUpperCase() === 'W' ? -1 : 1);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new Error(`Koordinate nicht lesbar: ${text.trim()}`);
  }
  return [lon, lat];
}

/**
 * OpenAir-Höhe (AL/AH) → openAIP-Höhenobjekt { value, unit, referenceDatum } oder null.
 * Versteht GND/SFC, FL95, 2500ft MSL, 1500 ft AGL, 1000m, 3500 ALT, UNL.
 */
export function parseOpenAirLimit(text) {
  const t = String(text ?? '').trim().toUpperCase();
  if (!t) return null;
  if (/^(GND|SFC|AGL|ASFC|0)$/.test(t)) return { value: 0, unit: UNIT.FEET, referenceDatum: DATUM.GND };
  if (/^UNL/.test(t)) return { value: 999, unit: UNIT.FLIGHT_LEVEL, referenceDatum: DATUM.STD };
  let m = /^FL\s*(\d+)/.exec(t);
  if (m) return { value: Number(m[1]), unit: UNIT.FLIGHT_LEVEL, referenceDatum: DATUM.STD };
  m = /^(\d+(?:\.\d+)?)\s*(FT|F|M)?\s*(AGL|AGND|GND|SFC|ASFC|MSL|AMSL|ALT|STD)?\b/.exec(t);
  if (!m) return null;
  const ref = m[3] ?? 'MSL';
  return {
    value: Number(m[1]),
    unit: m[2] === 'M' ? UNIT.METER : UNIT.FEET,
    referenceDatum: ['AGL', 'AGND', 'GND', 'SFC', 'ASFC'].includes(ref) ? DATUM.GND : ref === 'STD' ? DATUM.STD : DATUM.MSL,
  };
}

const CLASS_INDEX = { A: 0, B: 1, C: 2, D: 3, E: 4, F: 5, G: 6 };
const AY_ALIASES = {
  R: 1, RESTRICTED: 1, Q: 2, D: 2, DANGER: 2, P: 3, PROHIBITED: 3, CTR: 4, TMZ: 5, RMZ: 6, TMA: 7,
  TRA: 8, TSA: 9, GSEC: 21, GLIDING: 21, W: 0, WAVE: 0, GP: 3, NOGLIDER: 3, UNC: 0, UNCLASSIFIED: 0, ATZ: 13,
};
const AY_INDEX = new Map(Object.entries(AIRSPACE_TYPES).map(([k, v]) => [v.ay, Number(k)]).reverse());

function typeFromAy(ay) {
  const u = String(ay ?? '').trim().toUpperCase();
  if (!u) return null;
  return AY_ALIASES[u] ?? AY_INDEX.get(u) ?? 0;
}

/** Kommentar ab „*“ abschneiden (wie XCSoar). */
function stripComment(line) {
  const i = line.indexOf('*');
  return (i >= 0 ? line.slice(0, i) : line).trim();
}

/**
 * Einen OpenAir-Block (Zeilen ab AC) in einen Luftraum umwandeln.
 * @returns {object} openAIP-ähnlicher Luftraum (ohne _id)
 */
function airspaceFromBlock(lines) {
  let cls = 8;
  let type = 0;
  let ay = null;
  let name = '';
  let lower = null;
  let upper = null;
  let lowerText = '';
  let upperText = '';
  const frequencies = [];
  let station = '';
  const transponderSettings = [];
  let center = null;
  let clockwise = true;
  const ring = [];
  for (const line of lines) {
    const rec = line.slice(0, 2).toUpperCase();
    const rest = line.slice(2).trim();
    switch (rec) {
      case 'AC': {
        const v = rest.toUpperCase();
        if (v in CLASS_INDEX) cls = CLASS_INDEX[v];
        else type = typeFromAy(v);
        break;
      }
      case 'AY': ay = typeFromAy(rest); break;
      case 'AN': name = rest; break;
      case 'AL': lowerText = rest; lower = parseOpenAirLimit(rest); break;
      case 'AH': upperText = rest; upper = parseOpenAirLimit(rest); break;
      case 'AF': if (/^\d{3}\.\d{1,3}$/.test(rest)) frequencies.push({ value: rest, primary: true }); break;
      case 'AG': station = rest; break;
      case 'AX': if (/^[0-7]{4}$/.test(rest)) transponderSettings.push({ code: rest }); break;
      case 'V ': case 'V': {
        const m = /^([XDWZ])\s*=\s*(.+)$/i.exec(line.slice(1).trim());
        if (!m) break;
        if (m[1].toUpperCase() === 'X') center = parseOpenAirCoord(m[2]);
        else if (m[1].toUpperCase() === 'D') clockwise = !m[2].trim().startsWith('-');
        break;
      }
      case 'DP': ring.push(parseOpenAirCoord(rest)); break;
      case 'DC': {
        if (!center) throw new Error('DC ohne Mittelpunkt (V X=)');
        const r = Number(rest.replace(',', '.')) * NM_KM;
        if (!(r > 0)) throw new Error(`Radius nicht lesbar: ${rest}`);
        ring.push(...arcPoints(center, r, 0, 360, true).slice(0, -1));
        break;
      }
      case 'DA': {
        if (!center) throw new Error('DA ohne Mittelpunkt (V X=)');
        const [r, a1, a2] = rest.split(',').map((x) => Number(x.trim()));
        if (![r, a1, a2].every(Number.isFinite)) throw new Error(`DA nicht lesbar: ${rest}`);
        ring.push(...arcPoints(center, r * NM_KM, a1, a2, clockwise));
        break;
      }
      case 'DB': {
        if (!center) throw new Error('DB ohne Mittelpunkt (V X=)');
        const [p1, p2] = rest.split(',').map(parseOpenAirCoord);
        ring.push(...arcPoints(center, distanceKm(center, p1), bearingTo(center, p1), bearingTo(center, p2), clockwise));
        break;
      }
      default: break; // AT, AI, SP, SB, DY … werden für die Anzeige nicht gebraucht
    }
  }
  if (ring.length < 3) throw new Error('weniger als 3 Punkte');
  const closed = [...ring];
  const [f, l] = [closed[0], closed[closed.length - 1]];
  if (f[0] !== l[0] || f[1] !== l[1]) closed.push([...f]);
  if (station && frequencies[0]) frequencies[0].name = station;
  return {
    name: name || 'UNBENANNT',
    type: ay ?? type,
    icaoClass: cls,
    lowerLimit: lower,
    upperLimit: upper,
    frequencies,
    transponderSettings,
    geometry: { type: 'Polygon', coordinates: [closed] },
    country: [CUSTOM_COUNTRY],
    ...((!lower || !upper) ? { remarks: `Höhen laut Datei: ${lowerText || '–'} bis ${upperText || '–'}` } : {}),
  };
}

/**
 * OpenAir-Datei einlesen.
 * @returns {{ items: object[], errors: { name: string, line: number, error: string }[] }}
 */
export function parseOpenAir(text, { file = '' } = {}) {
  const lines = String(text ?? '').replace(/^﻿/, '').split(/\r?\n/);
  const blocks = [];
  let cur = null;
  lines.forEach((raw, i) => {
    const line = stripComment(raw);
    if (!line) return;
    if (/^AC\b/i.test(line)) {
      cur = { start: i + 1, lines: [] };
      blocks.push(cur);
    }
    cur?.lines.push(line);
  });
  const items = [];
  const errors = [];
  const ids = uniqueIds('eigen-as', blocks.map((b) => b.lines.join('\n')));
  blocks.forEach((b, i) => {
    try {
      items.push({ _id: ids[i], ...airspaceFromBlock(b.lines), custom: { file, openair: b.lines } });
    } catch (err) {
      const an = b.lines.find((l) => /^AN\b/i.test(l));
      errors.push({ name: an ? an.slice(2).trim() : `Block ab Zeile ${b.start}`, line: b.start, error: err.message });
    }
  });
  return { items, errors };
}

// ---- SeeYou CUP --------------------------------------------------------------------

/** Eine CSV-Zeile (Felder in "…", "" = Anführungszeichen). */
export function splitCsv(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** "4734.100N" → 47.568…; "00902.800E" → 9.04… */
function cupCoord(text, degDigits) {
  const m = /^(\d+)(\d{2}(?:\.\d+)?)\s*([NSEW])$/i.exec(String(text).trim());
  if (!m || m[1].length !== degDigits) throw new Error(`Koordinate nicht lesbar: ${text}`);
  const v = Number(m[1]) + Number(m[2]) / 60;
  return /[SW]/i.test(m[3]) ? -v : v;
}

/** "403.0m", "1320ft", "0.4nm", "0.5ml" → Meter (leer → null) */
export function cupDistanceM(text) {
  const m = /^(-?\d+(?:\.\d+)?)\s*(m|ft|nm|ml|km)?$/i.exec(String(text ?? '').trim());
  if (!m) return null;
  const f = { m: 1, ft: 0.3048, nm: 1852, ml: 1609.344, km: 1000 }[(m[2] ?? 'm').toLowerCase()];
  return Number(m[1]) * f;
}

/** SeeYou-Wegpunkt-Stile (Anzeige). */
export const CUP_STYLES = Object.freeze({
  0: 'Wegpunkt', 1: 'Wegpunkt', 2: 'Flugplatz (Gras)', 3: 'Außenlandefeld', 4: 'Segelfluggelände',
  5: 'Flugplatz (befestigt)', 6: 'Pass', 7: 'Berggipfel', 8: 'Sendemast', 9: 'VOR', 10: 'NDB', 11: 'Kühlturm',
  12: 'Staudamm', 13: 'Tunnel', 14: 'Brücke', 15: 'Kraftwerk', 16: 'Burg/Schloss', 17: 'Kreuzung', 18: 'Marker',
  19: 'Meldepunkt', 20: 'PG-Startplatz', 21: 'PG-Landeplatz',
});

const OLD_COLUMNS = ['name', 'code', 'country', 'lat', 'lon', 'elev', 'style', 'rwdir', 'rwlen', 'freq', 'desc'];
/** Zusatzspalten der CUPX-Variante (SeeYou): userdata, Bilddateien (mehrere mit „;“). */
const CUPX_FIELDS = ['userdata', 'pics'];
const CUP_FIELDS = ['name', 'code', 'country', 'lat', 'lon', 'elev', 'style', 'rwdir', 'rwlen', 'rwwidth', 'freq', 'desc'];

function airportFromCup(f) {
  const lat = cupCoord(f.lat, 2);
  const lon = cupCoord(f.lon, 3);
  const style = Number.parseInt(f.style, 10) || 0;
  const elev = cupDistanceM(f.elev);
  const len = cupDistanceM(f.rwlen);
  const wid = cupDistanceM(f.rwwidth);
  const dir = Number.parseInt(f.rwdir, 10);
  const runways = [];
  if (len > 0) {
    const des = Number.isFinite(dir) ? [dir, dir + 180].map((d) => String(Math.round((d % 360) / 10) || 36).padStart(2, '0')).join('/') : '?';
    runways.push({
      designator: des, mainRunway: true, operations: 0,
      ...(Number.isFinite(dir) ? { trueHeading: dir } : {}),
      dimension: { length: { value: Math.round(len) }, ...(wid > 0 ? { width: { value: Math.round(wid) } } : {}) },
      surface: { mainComposite: style === 5 ? 0 : [2, 3].includes(style) ? 2 : 22 },
    });
  }
  const code = f.code.trim();
  return {
    name: f.name || 'UNBENANNT',
    ...(/^[A-Z]{4}$/.test(code) && [2, 4, 5].includes(style) ? { icaoCode: code } : {}),
    geometry: { type: 'Point', coordinates: [lon, lat] },
    ...(Number.isFinite(elev) ? { elevation: { value: Math.round(elev), unit: 0 } } : {}),
    runways,
    frequencies: /^\d{3}\.\d{1,3}$/.test(f.freq) ? [{ value: f.freq, primary: true }] : [],
    country: [CUSTOM_COUNTRY],
    ...(f.desc ? { remarks: f.desc } : {}),
  };
}

/**
 * SeeYou-CUP-Datei einlesen (mit oder ohne Kopfzeile, Aufgaben-Teil wird ignoriert).
 * @returns {{ items: object[], errors: { name: string, line: number, error: string }[] }}
 */
export function parseCup(text, { file = '' } = {}) {
  const lines = String(text ?? '').replace(/^﻿/, '').replace(/\x1A/g, '').split(/\r?\n/);
  let columns = OLD_COLUMNS;
  const rows = [];
  for (const [i, line] of lines.entries()) {
    if (/^-{3,}\s*Related Tasks/i.test(line.trim())) break;
    if (!line.trim() || line.trim().startsWith('*')) continue; // Leer- und Kommentarzeilen
    const cells = splitCsv(line);
    if (!rows.length && columns === OLD_COLUMNS && cells.map((c) => c.toLowerCase()).includes('lat')
        && cells.map((c) => c.toLowerCase()).includes('name')) {
      columns = cells.map((c) => c.toLowerCase());
      continue;
    }
    if (cells[columns.indexOf('lat')]?.toLowerCase() === 'lat') continue; // wiederholte Kopfzeile
    const f = Object.fromEntries(CUP_FIELDS.map((k) => [k, cells[columns.indexOf(k)] ?? '']));
    // CUPX-Zusatzspalten nur, wenn belegt (die ID hängt nur an den 12 Grundspalten)
    for (const k of CUPX_FIELDS) if (cells[columns.indexOf(k)] && columns.includes(k)) f[k] = cells[columns.indexOf(k)];
    rows.push({ line: i + 1, f });
  }
  const items = [];
  const errors = [];
  const ids = uniqueIds('eigen-wp', rows.map(({ f }) => CUP_FIELDS.map((k) => f[k]).join('|')));
  rows.forEach(({ line, f }, i) => {
    try {
      items.push({ _id: ids[i], ...airportFromCup(f), custom: { file, cup: f, style: Number.parseInt(f.style, 10) || 0 } });
    } catch (err) {
      errors.push({ name: f.name || `Zeile ${line}`, line, error: err.message });
    }
  });
  return { items, errors };
}

// ---- CUPX (SeeYou-Wegpunkte mit Bildern) ---------------------------------------------

/** Bilddateinamen eines Wegpunkts (Spalte „pics“). */
export function picNames(a) {
  return String(a?.custom?.cup?.pics ?? '').split(';').map((x) => x.trim()).filter(Boolean);
}

/** Bild im ZIP-Inhaltsverzeichnis suchen (Pics/<name>, Groß-/Kleinschreibung egal). */
export function findPic(index, name) {
  const want = String(name).toLowerCase();
  return index.find((e) => e.name.toLowerCase() === `pics/${want}`)
    ?? index.find((e) => e.name.toLowerCase().split('/').pop() === want) ?? null;
}

/** Text einer CUP-Datei: UTF-8, bei ungültigen Zeichen Windows-1252 (ältere SeeYou-Dateien). */
export function decodeCupText(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/**
 * CUPX-Datei lesen: POINTS.CUP auswerten, Bilder nur im Inhaltsverzeichnis merken.
 * @returns {Promise<{ items: object[], errors: object[], index: object[], pictures: number }>}
 */
export async function parseCupx(bytes, { file = '' } = {}) {
  const index = readZipIndex(bytes);
  const points = index.find((e) => e.name.toLowerCase().split('/').pop() === 'points.cup')
    ?? index.find((e) => e.name.toLowerCase().endsWith('.cup'));
  if (!points) throw new Error('Keine POINTS.CUP in der CUPX-Datei gefunden');
  const { items, errors } = parseCup(decodeCupText(await entryData(bytes, points)), { file });
  return { items, errors, index, pictures: index.filter((e) => /^pics\//i.test(e.name)).length };
}

// ---- Ablage (luftraum-tool/custom.json) ----------------------------------------------

export function emptyCustom() {
  return { format: CUSTOM_FORMAT, imports: [] };
}

export function parseCustom(text) {
  const d = JSON.parse(text);
  if (!d || !Array.isArray(d.imports)) throw new Error('custom.json hat ein unbekanntes Format');
  if (d.format > CUSTOM_FORMAT) throw new Error(`custom.json stammt von einer neueren Version (Format ${d.format})`);
  return d;
}

/** Alle eigenen Einträge einer Art ('airspace' | 'airport'). */
export function customItems(custom, kind) {
  return (custom?.imports ?? []).filter((i) => i.kind === kind).flatMap((i) => i.items);
}

/**
 * Import hinzufügen; eine frühere Datei gleichen Namens und gleicher Art wird ersetzt.
 * @returns {{ custom: object, replaced: object|null }}
 */
export function addImport(custom, { file, kind, items, archive = null, now = new Date() }) {
  // „x.cup“ und „x.cupx“ sind dieselbe Liste (mit/ohne Bilder) → ersetzen sich gegenseitig
  const base = (f) => f.toLowerCase().replace(/\.cupx?$/, '.cup');
  const same = (i) => i.kind === kind && base(i.file) === base(file);
  const replaced = custom.imports.find(same) ?? null;
  const entry = { id: replaced?.id ?? `imp-${fnv(`${kind}|${file}|${now.toISOString()}`)}`, file, kind, importedAt: now.toISOString(), items };
  if (archive) entry.archive = archive; // Pfad der abgelegten CUPX-Datei (Bilder)
  return { custom: { ...custom, imports: [...custom.imports.filter((i) => !same(i)), entry] }, replaced };
}

export function removeImport(custom, id) {
  return { ...custom, imports: custom.imports.filter((i) => i.id !== id) };
}

export const isCustom = (a) => !!a?.custom;

// ---- Merkmale eigener Wegpunkte (z. B. Außenlandefeld-Kataloge) ---------------------

/** Bedeutung der Kategorien im Landewiesen-Katalog von streckenflug.at. */
export const CATEGORY_MEANING = { A: 'gute Möglichkeit', B: 'Vorsicht!', C: 'nur für Notfälle!', D: 'nicht mehr landbar' };

/** Beschriftung einer Kategorie für die Filterliste. */
export function categoryLabel(c) {
  if (c === '–') return 'Sonstige (ohne Kategorie: Flugplätze, Wendepunkte, Gipfel …)';
  return CATEGORY_MEANING[c] ? `Kat ${c} – ${CATEGORY_MEANING[c]}` : `Kat ${c}`;
}

const HINT_SKIP = /^(Breite\s*\d+\s*m|\d+(\.\d+)?\s*(m|ft)?)$/i;
/** Mehrzahl zusammenfassen, damit „Feld“ und „Felder“ ein Filter sind. */
const HINT_SAME = { Felder: 'Feld', Wiesen: 'Wiese' };

/**
 * Kategorie, Jahr und Hinweise eines eigenen Wegpunkts.
 * Kategorie/Jahr aus dem Namen („Aarau (Kat A 2022)“), Hinweise aus der Beschreibung
 * („Vorsicht! Wiese, Leitung(en), Unebenheiten“ → Vorsicht!, Wiese, Leitung(en), Unebenheiten).
 * @returns {{ category: string|null, year: number|null, hints: string[] }}
 */
export function waypointInfo(a) {
  const name = String(a?.name ?? '');
  const cat = /\bKat(?:egorie)?\.?\s*([A-Z0-9]{1,2})\b(?:\s+((?:19|20)\d{2}))?/i.exec(name);
  const hints = [];
  for (let part of String(a?.custom?.cup?.desc ?? a?.remarks ?? '').split(/[,;]/)) {
    part = part.trim().replace(/\.$/, '');
    if (/^Vorsicht!?\s*/i.test(part)) {
      hints.push('Vorsicht!');
      part = part.replace(/^Vorsicht!?\s*/i, '');
    }
    if (!part || HINT_SKIP.test(part) || part.length > 40) continue;
    part = part[0].toUpperCase() + part.slice(1);
    hints.push(HINT_SAME[part] ?? part);
  }
  return { category: cat ? cat[1].toUpperCase() : null, year: cat?.[2] ? Number(cat[2]) : null, hints: [...new Set(hints)] };
}

/**
 * Kategorien und häufige Hinweise aller eigenen Wegpunkte (für die Filter-Oberfläche).
 * @returns {{ categories: [string, number][], styles: [string, number][], hints: [string, number][] }} sortiert
 */
/** Art eines eigenen Wegpunkts aus der CUP-Stil-Spalte (z. B. „Berggipfel“, „Meldepunkt“). */
export function waypointStyleName(a) {
  return CUP_STYLES[a?.custom?.style] ?? 'Wegpunkt';
}

export function waypointFacets(items, { minCount = 2, maxHints = 16 } = {}) {
  const cats = new Map();
  const hints = new Map();
  const styles = new Map();
  for (const a of items) {
    if (!a.custom) { // openAIP-Flugplätze zählen zu „Sonstige“
      cats.set('–', (cats.get('–') ?? 0) + 1);
      continue;
    }
    const st = waypointStyleName(a);
    styles.set(st, (styles.get(st) ?? 0) + 1);
    const info = waypointInfo(a);
    const c = info.category ?? '–';
    cats.set(c, (cats.get(c) ?? 0) + 1);
    for (const h of info.hints) hints.set(h, (hints.get(h) ?? 0) + 1);
  }
  const hasCat = [...cats.keys()].some((c) => c !== '–');
  return {
    categories: hasCat ? [...cats].sort(([x], [y]) => (x === '–') - (y === '–') || x.localeCompare(y)) : [],
    styles: [...styles].sort(([x, n], [y, m]) => m - n || x.localeCompare(y, 'de')),
    hints: [...hints].filter(([, n]) => n >= minCount).sort(([x, n], [y, m]) => m - n || x.localeCompare(y, 'de')).slice(0, maxHints),
  };
}
