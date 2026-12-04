// Flugplätze aus openAIP: Arten, Pisten, Farben, Filter und SeeYou-Stil für XCSoar.
// Quelle der Aufzählungen: openAIP Core API, airport-schema.json.

import { countriesOf } from './snapshot.js';
import { CUP_STYLES as CUP_STYLE_NAMES, waypointInfo, waypointStyleName } from './custom.js';

/** openAIP-Platzart → Anzeige und Gruppe. */
export const AIRPORT_TYPES = Object.freeze({
  0: { name: 'Flughafen', group: 'airport' },
  1: { name: 'Segelfluggelände', group: 'glider' },
  2: { name: 'Flugplatz (zivil)', group: 'airfield' },
  3: { name: 'Internationaler Flughafen', group: 'airport' },
  4: { name: 'Hubschrauberlandeplatz (militärisch)', group: 'heli' },
  5: { name: 'Militärflugplatz', group: 'military' },
  6: { name: 'UL-Gelände', group: 'ul' },
  7: { name: 'Hubschrauberlandeplatz', group: 'heli' },
  8: { name: 'Flugplatz geschlossen', group: 'closed' },
  9: { name: 'Flughafen/Flugplatz IFR', group: 'airport' },
  10: { name: 'Wasserflugplatz', group: 'water' },
  11: { name: 'Landestreifen', group: 'strip' },
  12: { name: 'Agrar-Landestreifen', group: 'strip' },
  13: { name: 'Altiport', group: 'airfield' },
});

export const AIRPORT_GROUPS = Object.freeze({
  airport: { label: 'Flughäfen', color: '#1e4fc4' },
  airfield: { label: 'Flugplätze', color: '#2e7d32' },
  glider: { label: 'Segelfluggelände', color: '#c9a400' },
  military: { label: 'Militärflugplätze', color: '#6d4c41' },
  ul: { label: 'UL-Gelände', color: '#ef6c00' },
  strip: { label: 'Landestreifen / Agrar', color: '#8d6e63' },
  water: { label: 'Wasserflugplätze', color: '#0097a7' },
  heli: { label: 'Hubschrauberlandeplätze', color: '#8e24aa' },
  closed: { label: 'Geschlossen', color: '#9e9e9e' },
  custom: { label: 'Eigene Wegpunkte (importiert)', color: '#d81b60' },
});

export function airportGroup(a) {
  if (a.custom) return 'custom';
  return AIRPORT_TYPES[a.type]?.group ?? 'airfield';
}

export function describeAirportType(a) {
  if (a.custom) return CUP_STYLE_NAMES[a.custom.style] ?? 'Wegpunkt';
  return AIRPORT_TYPES[a.type]?.name ?? `Art ${a.type}`;
}

const SURFACES = ['Asphalt', 'Beton', 'Gras', 'Sand', 'Wasser', 'Bitumen', 'Ziegel', 'Makadam', 'Stein', 'Korallen',
  'Lehm', 'Laterit', 'Schotter', 'Erde', 'Eis', 'Schnee', 'Gummibelag', 'Metall', 'Landematten', 'Stahlplatten', 'Holz',
  'Mischbelag', 'unbekannt'];
const PAVED = new Set([0, 1, 5, 6, 7, 8, 16, 17, 18, 19, 21]);

export function surfaceName(code) {
  return SURFACES[code] ?? 'unbekannt';
}

/** Befestigt (true), unbefestigt (false) oder unbekannt (null). */
export function isPaved(runway) {
  const c = runway?.surface?.mainComposite;
  if (c === undefined || c === null || c === 22) return null;
  return PAVED.has(c);
}

/**
 * Hauptpiste für XCSoar (nur eine pro Platz möglich):
 * in Betrieb vor geschlossen, als Hauptpiste markiert, dann die längste.
 */
export function mainRunway(a) {
  const list = (a.runways ?? []).filter((r) => r?.operations !== 2);
  if (!list.length) return null;
  const len = (r) => r.dimension?.length?.value ?? 0;
  return [...list].sort((x, y) => (x.operations ?? 0) - (y.operations ?? 0)
    || Number(!!y.mainRunway) - Number(!!x.mainRunway) || len(y) - len(x))[0];
}

/** Längste Piste in Metern (für den Filter „Piste mindestens“). */
export function longestRunwayM(a) {
  return Math.max(0, ...(a.runways ?? []).map((r) => r.dimension?.length?.value ?? 0));
}

/**
 * Pisten gruppiert: Gegenrichtungen (09 + 27) gleicher Maße und gleichen Belags als ein Eintrag.
 * @returns {{ runways: object[], text: string }[]}
 */
export function runwayGroups(a) {
  const groups = [];
  for (const r of a.runways ?? []) {
    const len = r.dimension?.length?.value;
    const wid = r.dimension?.width?.value;
    const key = `${len}|${wid}|${r.surface?.mainComposite}|${r.operations ?? 0}|${Math.round(((r.trueHeading ?? 0) % 180) / 10)}`;
    const partner = groups.find((g) => g.key === key && g.runways.length === 1 && g.runways[0].designator !== r.designator);
    if (partner) partner.runways.push(r);
    else groups.push({ key, runways: [r], len, wid });
  }
  return groups.map(({ runways, len, wid }) => {
    const r = runways[0];
    const des = runways.map((x) => x.designator).join('/');
    const dims = len ? `${len}${wid ? ` × ${wid}` : ''} m` : 'Maße unbekannt';
    const state = r.operations === 2 ? ', geschlossen' : r.operations === 1 ? ', vorübergehend geschlossen' : '';
    return { runways, text: `${des}: ${dims}, ${surfaceName(r.surface?.mainComposite)}${state}` };
  });
}

/** Pisten als Textzeilen (Gegenrichtungen zusammengefasst). */
export function describeRunways(a) {
  return runwayGroups(a).map((g) => g.text);
}

const TOWING = ['Eigenstart', 'Winde', 'F-Schlepp', 'Autoschlepp', 'Gummiseil', 'Schwerkraft'];
export function describeTowing(a) {
  return (a.services?.gliderTowing ?? []).map((t) => TOWING[t] ?? `Art ${t}`);
}

const FREQ_TYPES = ['Approach', 'Vorfeld', 'Arrival', 'Center', 'CTAF', 'Delivery', 'Departure', 'FIS', 'Segelflug',
  'Ground', 'Info', 'Multicom', 'Unicom', 'Radar', 'Turm', 'ATIS', 'Radio', 'Sonstige', 'AIRMET', 'AWOS', 'Befeuerung',
  'VOLMET', 'AFIS', 'ASOS', 'AWIS', 'Notfall', 'Clearance', 'RCO', 'GCO', 'FSS', 'Klasse C', 'Klasse B', 'VFR Advisory', 'TRSA'];
export function frequencyType(f) {
  return FREQ_TYPES[f?.type] ?? '';
}

/** Für Segelflieger ohne Nutzen: Ground, Vorfeld, Delivery, Clearance, Befeuerung. */
const GROUND_FREQ_TYPES = new Set([9, 1, 5, 26, 20]);

/**
 * Weitere Frequenzen für die Beschreibung: ohne Rollverkehr/Freigaben, ohne doppelte Werte
 * und ohne die übergebene (z. B. schon in der freq-Spalte stehende) Frequenz.
 */
export function otherFrequencies(a, skip = null) {
  const seen = new Set(skip ? [String(skip.value)] : []);
  const out = [];
  for (const f of a.frequencies ?? []) {
    const value = String(f?.value ?? '');
    if (!/^\d{3}\.\d{1,3}$/.test(value) || GROUND_FREQ_TYPES.has(f.type) || seen.has(value)) continue;
    seen.add(value);
    out.push(f);
  }
  return out;
}

/** Primäre Frequenz, sonst Turm/Info/Radio/Segelflug, sonst die erste. */
export function primaryFrequency(a) {
  const list = (a.frequencies ?? []).filter((f) => /^\d{3}\.\d{1,3}$/.test(String(f?.value)));
  if (!list.length) return null;
  return list.find((f) => f.primary)
    ?? list.find((f) => [14, 10, 16, 8, 22, 4].includes(f.type))
    ?? list[0];
}

/**
 * SeeYou-Stil für XCSoar: 2 Gras-Flugplatz, 3 Außenlandefeld, 4 Segelfluggelände,
 * 5 befestigter Flugplatz – diese gelten in XCSoar als landbar. 1 = normaler
 * Wegpunkt (Hubschrauber, geschlossen, Wasser: für Segelflugzeuge nicht landbar).
 */
export function cupStyle(a) {
  if (a.custom) return a.custom.style;
  switch (airportGroup(a)) {
    case 'glider': return 4;
    case 'heli': case 'closed': case 'water': return 1;
    default: break;
  }
  if (a.type === 12) return 3;
  const paved = isPaved(mainRunway(a));
  if (paved === null) return airportGroup(a) === 'airport' ? 5 : 2;
  return paved ? 5 : 2;
}

// ---- Filter ------------------------------------------------------------------------

/** Platzarten (ODER-verknüpft). */
export const AIRPORT_TYPE_FILTERS = Object.freeze(Object.entries(AIRPORT_GROUPS).map(([key, g]) => ({
  key, label: g.label, test: (a) => airportGroup(a) === key,
})));

/** Eigenschaften (schränken zusätzlich ein – UND). */
export const AIRPORT_PROP_FILTERS = Object.freeze([
  { key: 'winch', label: 'Windenstart möglich', test: (a) => !!a.winchOnly || (a.services?.gliderTowing ?? []).includes(1) },
  { key: 'tow', label: 'F-Schlepp möglich', test: (a) => (a.services?.gliderTowing ?? []).includes(2) },
  { key: 'soft', label: 'Hauptpiste unbefestigt (Gras …)', test: (a) => isPaved(mainRunway(a)) === false },
  { key: 'paved', label: 'Hauptpiste befestigt', test: (a) => isPaved(mainRunway(a)) === true },
  { key: 'ppr', label: 'PPR (nur mit Genehmigung)', test: (a) => !!a.ppr },
  { key: 'private', label: 'Privat', test: (a) => !!a.private },
]);

/**
 * @param {object[]} airports
 * @param {{ keys?: string[], props?: string[], countries?: string[], minRunwayM?: number|null, text?: string,
 *   cats?: string[], hints?: string[] }} f  cats: Kategorie eigener Wegpunkte, „–“ = Sonstige (alle ohne Kategorie, auch openAIP); hints/styles: nur eigene (styles: Art aus der CUP-Stil-Spalte)
 * @returns {Set<number>|null}
 */
export function highlightAirports(airports, f = {}) {
  const types = AIRPORT_TYPE_FILTERS.filter((x) => f.keys?.includes(x.key)).map((x) => x.test);
  const props = AIRPORT_PROP_FILTERS.filter((x) => f.props?.includes(x.key)).map((x) => x.test);
  const countries = new Set(f.countries ?? []);
  const minLen = Number.isFinite(f.minRunwayM) ? f.minRunwayM : null;
  const text = f.text?.trim().toLowerCase() || '';
  const cats = new Set(f.cats ?? []);
  const hints = new Set(f.hints ?? []);
  const styles = new Set(f.styles ?? []);
  if (!styles.size && !types.length && !props.length && !countries.size && minLen === null && !text && !cats.size && !hints.size) return null;
  const hits = new Set();
  airports.forEach((a, i) => {
    if (types.length && !types.some((t) => t(a))) return;
    if (props.length && !props.every((t) => t(a))) return;
    if (countries.size && !countriesOf(a).some((c) => countries.has(c))) return;
    if (minLen !== null && longestRunwayM(a) < minLen) return;
    if (text && !`${a.name ?? ''} ${a.icaoCode ?? ''}`.toLowerCase().includes(text)) return;
    if (styles.size && (!a.custom || !styles.has(waypointStyleName(a)))) return;
    if (cats.size || hints.size) {
      // „–“ = Sonstige: alles ohne Kategorie, auch openAIP-Flugplätze
      const info = a.custom ? waypointInfo(a) : { category: null, hints: [] };
      if (cats.size && !cats.has(info.category ?? '–')) return;
      if (hints.size && (!a.custom || !info.hints.some((x) => hints.has(x)))) return;
    }
    hits.add(i);
  });
  return hits;
}
