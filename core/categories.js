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
 * @param {{ keys?: string[], maxLowerFt?: number|null, text?: string }} f
 * @returns {Set<number>|null} Indizes der Treffer, oder null wenn kein Filter aktiv
 */
export function highlightMatches(airspaces, f = {}) {
  const tests = HIGHLIGHT_FILTERS.filter((h) => f.keys?.includes(h.key)).map((h) => h.test);
  const maxLower = Number.isFinite(f.maxLowerFt) ? f.maxLowerFt : null;
  const text = f.text?.trim().toLowerCase() || '';
  if (!tests.length && maxLower === null && !text) return null;
  const hits = new Set();
  airspaces.forEach((a, i) => {
    if (tests.length && !tests.some((t) => t(a))) return;
    if (maxLower !== null && limitFeet(a.lowerLimit) > maxLower) return;
    if (text && !String(a.name ?? '').toLowerCase().includes(text)) return;
    hits.add(i);
  });
  return hits;
}
