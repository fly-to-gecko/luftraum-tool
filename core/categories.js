// Einordnung von Lufträumen für Farben, Filter und Anzeige.

import { typeInfo, classLetter, UNIT, DATUM, TYPE_CTR, TYPE_MCTR } from './enums.js';
import { countriesOf } from './snapshot.js';

const M_TO_FT = 1 / 0.3048;

export function isCtr(as) {
  return as.type === TYPE_CTR || as.type === TYPE_MCTR;
}

/** Farbgruppe: zuerst besondere Typen, sonst ICAO-Klasse. */
export function colorCategory(as) {
  switch (as.type) {
    case 4: case 36: return 'ctr';
    case 3: return 'prohibited';
    case 1: return 'restricted';
    case 2: case 17: case 18: return 'danger';
    case 8: case 9: case 25: case 31: return 'tra';
    case 5: return 'tmz';
    case 6: return 'rmz';
    case 21: return 'gliding';
    default: break;
  }
  switch (as.icaoClass) {
    case 0: case 1: case 2: return 'classC';
    case 3: return 'classD';
    case 4: return 'classE';
    case 5: case 6: return 'classG';
    default: return 'other';
  }
}

export const CATEGORY_STYLE = Object.freeze({
  ctr: { label: 'CTR', color: '#d7263d' },
  prohibited: { label: 'Verbotszone (P)', color: '#7a0019' },
  restricted: { label: 'Sperrgebiet (R)', color: '#e4572e' },
  danger: { label: 'Gefahrengebiet (D/Q)', color: '#f29e4c' },
  tra: { label: 'TRA / TSA / MTA', color: '#9c27b0' },
  tmz: { label: 'TMZ', color: '#5e35b1' },
  rmz: { label: 'RMZ', color: '#00897b' },
  gliding: { label: 'Segelfluggebiet', color: '#9aa700' },
  classC: { label: 'Klasse A/B/C', color: '#1e4fc4' },
  classD: { label: 'Klasse D', color: '#2a9df4' },
  classE: { label: 'Klasse E', color: '#43a047' },
  classG: { label: 'Klasse F/G', color: '#8d8d8d' },
  other: { label: 'Sonstige', color: '#607d8b' },
});

/**
 * Hervorhebungs-Filter (ODER-verknüpft). Sie löschen nie etwas.
 * Schweizer LS-R/LS-D: openAIP führt sie als Typ Restricted/Danger mit Land CH.
 */
export const HIGHLIGHT_FILTERS = Object.freeze([
  { key: 'classC', label: 'Luftraum C', test: (a) => a.icaoClass === 2 },
  { key: 'classD', label: 'Luftraum D', test: (a) => a.icaoClass === 3 },
  { key: 'classE', label: 'Luftraum E', test: (a) => a.icaoClass === 4 },
  { key: 'classG', label: 'Luftraum G', test: (a) => a.icaoClass === 6 },
  { key: 'ctr', label: 'Kontrollzonen (CTR)', test: isCtr },
  { key: 'tma', label: 'TMA', test: (a) => a.type === 7 },
  { key: 'tmz', label: 'TMZ', test: (a) => a.type === 5 },
  { key: 'rmz', label: 'RMZ', test: (a) => a.type === 6 },
  { key: 'gliding', label: 'Segelfluggebiete', test: (a) => a.type === 21 },
  { key: 'lsr', label: 'Schweiz LS-R', test: (a) => a.type === 1 && countriesOf(a).includes('CH') },
  { key: 'lsd', label: 'Schweiz LS-D', test: (a) => a.type === 2 && countriesOf(a).includes('CH') },
  { key: 'rdp', label: 'Restricted / Danger / Prohibited (alle)', test: (a) => [1, 2, 3, 17, 18].includes(a.type) },
  { key: 'tra', label: 'TRA / TSA / MTA', test: (a) => [8, 9, 25, 31].includes(a.type) },
]);

/** Alles, was in keine der Kategorien oben fällt (FIR, FIS, CTA ohne Klasse, ATZ …). */
export const MISC_FILTER = Object.freeze({
  key: 'misc',
  label: 'Verschiedenes (sonst nicht erfasst)',
  test: (a) => !HIGHLIGHT_FILTERS.some((f) => f.test(a)),
});

export const ALL_HIGHLIGHT_FILTERS = Object.freeze([...HIGHLIGHT_FILTERS, MISC_FILTER]);

const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

/**
 * Betriebszeiten kurz. openAIP: dayOfWeek 0 = Montag; 00:00–00:00 = ganztägig.
 * @returns {string|null} z. B. "H24", "Mo–Fr 06:00–18:00 UTC", null wenn nichts angegeben
 */
export function describeHours(hoo) {
  const list = hoo?.operatingHours ?? [];
  if (!list.length) return hoo?.remarks || null;
  const fmt = (o) => {
    if (o.byNotam) return 'NOTAM';
    const s = o.sunrise ? 'SR' : o.startTime;
    const e = o.sunset ? 'SS' : o.endTime;
    return s === '00:00' && e === '00:00' ? 'ganztägig' : `${s}–${e}`;
  };
  const byText = new Map();
  for (const o of [...list].sort((x, y) => x.dayOfWeek - y.dayOfWeek)) {
    const t = fmt(o) + (o.publicHolidaysExcluded ? ' (nicht an Feiertagen)' : '');
    if (!byText.has(t)) byText.set(t, []);
    byText.get(t).push(o.dayOfWeek);
  }
  let text;
  if (byText.size === 1 && list.length === 7) {
    const t = [...byText.keys()][0];
    text = t === 'ganztägig' ? 'H24' : `täglich ${t}`;
  } else {
    text = [...byText.entries()].map(([t, days]) => `${dayRanges(days)} ${t}`).join(', ');
  }
  // Zeitzone gibt openAIP nicht an – daher bewusst ohne „UTC“.
  return hoo.remarks ? `${text} – ${hoo.remarks}` : text;
}

function dayRanges(days) {
  const out = [];
  for (let i = 0; i < days.length; i++) {
    let j = i;
    while (j + 1 < days.length && days[j + 1] === days[j] + 1) j++;
    out.push(j - i >= 2 ? `${DAYS[days[i]]}–${DAYS[days[j]]}` : days.slice(i, j + 1).map((d) => DAYS[d]).join(', '));
    i = j;
  }
  return out.join(', ');
}

/** Aktivierungshinweise als Liste kurzer Texte. */
export function describeActivation(a) {
  const t = [];
  if (a.byNotam) t.push('per NOTAM');
  if (a.onDemand) t.push('auf Anforderung (on demand)');
  if (a.onRequest) t.push('auf Anfrage (on request)');
  if (a.specialAgreement) t.push('Sondervereinbarung');
  if (a.activeFrom || a.activeUntil) {
    const d = (s) => (s ? new Date(s).toLocaleDateString('de-DE') : '…');
    t.push(`gültig ${d(a.activeFrom)} – ${d(a.activeUntil)}`);
  }
  return t;
}

/**
 * Ungefähre Höhe in Fuß für Filter. FL → ×100 (Standardatmosphäre),
 * AGL wird wie MSL gezählt (Geländehöhe unbekannt) – nur für die Auswahl.
 */
export function limitFeet(limit) {
  if (!limit) return 0;
  const { value = 0, unit = UNIT.FEET } = limit;
  if (unit === UNIT.FLIGHT_LEVEL) return value * 100;
  if (unit === UNIT.METER) return Math.round(value * M_TO_FT);
  return value;
}

/** Höhe lesbar für die Oberfläche, z. B. "FL 95", "4500 ft MSL", "GND". */
export function describeLimit(limit) {
  if (!limit) return '–';
  const { value = 0, unit = UNIT.FEET, referenceDatum = DATUM.MSL } = limit;
  if (unit === UNIT.FLIGHT_LEVEL) return `FL ${value}`;
  const u = unit === UNIT.METER ? 'm' : 'ft';
  if (referenceDatum === DATUM.GND) return value === 0 ? 'GND' : `${value} ${u} AGL`;
  if (referenceDatum === DATUM.STD) return `${value} ${u} STD`;
  return `${value} ${u} MSL`;
}

export function describeType(as) {
  return typeInfo(as.type).name;
}

export function describeClass(as) {
  const c = classLetter(as.icaoClass);
  return c === 'UNC' ? 'nicht klassifiziert' : c;
}

/**
 * Hervorhebung berechnen.
 * @param {object[]} airspaces
 * Typ-Filter sind untereinander ODER-verknüpft; Länder, Höhe und Name schränken zusätzlich ein (UND).
 * @param {{ keys?: string[], countries?: string[], maxLowerFt?: number|null, text?: string }} f
 * @returns {Set<number>|null} Indizes der Treffer, oder null wenn kein Filter aktiv
 */
export function highlightMatches(airspaces, f = {}) {
  const tests = ALL_HIGHLIGHT_FILTERS.filter((h) => f.keys?.includes(h.key)).map((h) => h.test);
  const countries = new Set(f.countries ?? []);
  const maxLower = Number.isFinite(f.maxLowerFt) ? f.maxLowerFt : null;
  const text = f.text?.trim().toLowerCase() || '';
  if (!tests.length && !countries.size && maxLower === null && !text) return null;
  const hits = new Set();
  airspaces.forEach((a, i) => {
    if (tests.length && !tests.some((t) => t(a))) return;
    if (countries.size && !countriesOf(a).some((c) => countries.has(c))) return;
    if (maxLower !== null && limitFeet(a.lowerLimit) > maxLower) return;
    if (text && !String(a.name ?? '').toLowerCase().includes(text)) return;
    hits.add(i);
  });
  return hits;
}
