// OpenAir-v2-Ausgabe für XCSoar (geprüft gegen XCSoar AirspaceParser.cpp /
// AirspaceAltitude.cpp, Stand 2026). Es werden nur Polygonpunkte (DP)
// geschrieben – openAIP liefert Kreisbögen bereits als Polygone.

import { typeInfo, classLetter, UNIT, DATUM } from './enums.js';
import { airacCycle } from './airac.js';

const M_TO_FT = 1 / 0.3048;

/** Nur ASCII ausgeben: XCSoar und ältere Geräte vertragen das sicher. */
export function toAscii(text) {
  const special = { ß: 'ss', ẞ: 'SS', Ł: 'L', ł: 'l', Ø: 'O', ø: 'o', Æ: 'AE', æ: 'ae',
    Œ: 'OE', œ: 'oe', Đ: 'D', đ: 'd', '–': '-', '—': '-', '’': "'", '‘': "'", '“': '"', '”': '"' };
  return String(text ?? '')
    .replace(/[ßẞŁłØøÆæŒœĐđ–—’‘“”]/g, (c) => special[c])
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[^\x20-\x7e]/g, '?')
    .trim();
}

/** Ein Höhen-Objekt von openAIP als OpenAir-Text (AL/AH). */
export function formatLimit(limit) {
  if (!limit) return 'GND';
  const { value = 0, unit = UNIT.FEET, referenceDatum = DATUM.MSL } = limit;

  if (unit === UNIT.FLIGHT_LEVEL) return `FL${Math.round(value)}`;

  const feet = unit === UNIT.METER ? Math.round(value * M_TO_FT) : Math.round(value);
  switch (referenceDatum) {
    case DATUM.GND:
      return feet === 0 ? 'GND' : `${feet}ft AGL`;
    case DATUM.STD:
      return `FL${Math.round(feet / 100)}`;
    case DATUM.MSL:
    default:
      return `${feet}ft MSL`;
  }
}

function dms(deg, pos, neg, degWidth) {
  const total = Math.round(Math.abs(deg) * 3600);
  const d = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const p2 = (n) => String(n).padStart(2, '0');
  return `${String(d).padStart(degWidth, '0')}:${p2(m)}:${p2(s)} ${deg < 0 ? neg : pos}`;
}

/** GeoJSON-Position [lon, lat] → "47:32:19 N 014:04:58 E" */
export function formatCoord([lon, lat]) {
  return `${dms(lat, 'N', 'S', 2)} ${dms(lon, 'E', 'W', 3)}`;
}

/** Außenring als DP-Zeilen; doppelte Punkte nach Rundung fallen weg. */
export function polygonLines(geometry) {
  if (geometry?.type !== 'Polygon' || !geometry.coordinates?.[0]?.length) {
    throw new Error('Nur GeoJSON-Polygone werden unterstützt');
  }
  const lines = [];
  for (const pos of geometry.coordinates[0]) {
    const line = `DP ${formatCoord(pos)}`;
    if (line !== lines[lines.length - 1]) lines.push(line);
  }
  if (lines.length > 1 && lines[0] === lines[lines.length - 1]) lines.pop();
  if (lines.length < 3) throw new Error('Polygon hat nach Rundung weniger als 3 Punkte');
  return lines;
}

/** Bevorzugt den als „primary“ markierten Eintrag, sonst den ersten. */
function primaryOf(list) {
  if (!Array.isArray(list) || !list.length) return null;
  return list.find((x) => x?.primary) ?? list[0];
}

/**
 * Zusatzzeilen, die XCSoar 7.45 auswertet (je Luftraum nur EIN Wert):
 *   AF Frequenz (MHz), AG Stationsname, AX Transpondercode.
 * '*' leitet in OpenAir einen Kommentar ein und wird daher entfernt.
 */
export function radioLines(as) {
  const lines = [];
  const f = primaryOf(as.frequencies);
  if (f && /^\d{3}\.\d{1,3}$/.test(String(f.value))) {
    lines.push(`AF ${Number(f.value).toFixed(3)}`);
    const station = toAscii(f.name).replace(/\*/g, '');
    if (station) lines.push(`AG ${station}`);
  }
  const x = primaryOf(as.transponderSettings);
  if (x && /^[0-7]{4}$/.test(String(x.code))) lines.push(`AX ${x.code}`);
  return lines;
}

/** Ein openAIP-Luftraum als OpenAir-Block; eigene (importierte) im Originaltext. */
export function airspaceBlock(as) {
  if (as.custom?.openair) {
    return [`* eigene Datei: ${toAscii(as.custom.file)}`, ...as.custom.openair.map(toAscii)].join('\n');
  }
  return [
    `* openaip:${as._id}`,
    `AC ${classLetter(as.icaoClass)}`,
    `AY ${typeInfo(as.type).ay}`,
    `AN ${toAscii(as.name).replace(/\*/g, '') || 'UNBENANNT'}`,
    `AL ${formatLimit(as.lowerLimit)}`,
    `AH ${formatLimit(as.upperLimit)}`,
    ...radioLines(as),
    ...polygonLines(as.geometry),
  ].join('\n');
}

/**
 * Komplette Datei. Fehlerhafte Lufträume werden übersprungen und gemeldet,
 * damit eine einzelne kaputte Geometrie nicht die ganze Datei verhindert.
 * @param {object[]} airspaces
 * @param {{ createdAt?: Date, dataDate?: string, fetchedAt?: string, countries?: string[], note?: string, version?: string }} meta
 * @returns {{ text: string, written: number, skipped: { id: string, name: string, error: string }[] }}
 */
export function writeOpenAir(airspaces, meta = {}) {
  const createdAt = meta.createdAt ?? new Date();
  const blocks = [];
  const skipped = [];
  const own = airspaces.filter((a) => a.custom).length;
  for (const as of airspaces) {
    try {
      blocks.push(airspaceBlock(as));
    } catch (err) {
      skipped.push({ id: as._id, name: as.name, error: err.message });
    }
  }
  const header = [
    '*',
    `* OpenAir v2 fuer XCSoar - erzeugt von luftraum-tool${meta.version ? ` ${toAscii(meta.version)}` : ''}`,
    `* Erstellt:   ${createdAt.toISOString()} (AIRAC ${airacCycle(createdAt).id})`,
    meta.dataDate && `* Datenstand: ${meta.dataDate} (neueste Aenderung bei openAIP)`,
    meta.fetchedAt && `* Abgerufen:  ${meta.fetchedAt}`,
    meta.countries?.length && `* Laender:    ${meta.countries.join(', ')}`,
    `* Luftraeume: ${blocks.length}`,
    meta.note && `* ${toAscii(meta.note)}`,
    own && `* Davon ${own} eigene Luftraeume aus importierten Dateien (Original uebernommen).`,
    '*',
    '* Daten: openAIP (https://www.openaip.net), Lizenz CC BY-NC 4.0.',
    '* openAIP ist community-gepflegt und ersetzt nicht das offizielle AIP.',
    '* KEINE GEWAEHR - nicht zur alleinigen Navigation. Massgeblich sind AIP,',
    '* amtliche ICAO-Karte und NOTAM. Nutzung auf eigene Gefahr.',
    '* Im luftraum-tool entfernte Luftraeume fehlen in dieser Datei.',
    '*',
  ].filter(Boolean);
  const text = header.join('\n') + '\n\n' + blocks.join('\n\n') + '\n';
  return { text, written: blocks.length, skipped };
}
