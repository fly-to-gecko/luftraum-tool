// SeeYou-CUP-Ausgabe (Wegpunkte) für XCSoar, geprüft gegen
// XCSoar WaypointReaderSeeYou.cpp: 12-Spalten-Kopf mit rwwidth,
// Koordinaten DDMM.mmmN / DDDMM.mmmE, Höhe/Längen mit „m“, UTF-8.

import { cupStyle, mainRunway, primaryFrequency, describeAirportType, runwayGroups, describeTowing, otherFrequencies, surfaceName, frequencyType } from './airports.js';
import { countriesOf } from './snapshot.js';
import { writeZip, entryRaw, concatBytes } from './zip.js';
import { picNames, findPic } from './custom.js';

export const CUP_HEADER = 'name,code,country,lat,lon,elev,style,rwdir,rwlen,rwwidth,freq,desc';
/** Kopfzeile der POINTS.CUP in einer CUPX-Datei (SeeYou): zwei Zusatzspalten. */
export const CUPX_HEADER = `${CUP_HEADER},userdata,pics`;

function dm(deg, pos, neg, degWidth) {
  const abs = Math.abs(deg);
  let d = Math.floor(abs);
  let m = Math.round((abs - d) * 60 * 1000) / 1000;
  if (m >= 60) { d += 1; m = 0; }
  return `${String(d).padStart(degWidth, '0')}${m.toFixed(3).padStart(6, '0')}${deg < 0 ? neg : pos}`;
}

export function cupLat(lat) { return dm(lat, 'N', 'S', 2); }
export function cupLon(lon) { return dm(lon, 'E', 'W', 3); }

/** CSV-Feld in Anführungszeichen; doppelte Anführungszeichen werden zu einfachen. */
function q(text) {
  return `"${String(text ?? '').replace(/[\r\n]+/g, ' ').replace(/"/g, "'").trim()}"`;
}

const LANDABLE = new Set([2, 3, 4, 5]);

/**
 * Beschreibung (XCSoar zeigt sie über der Tabelle): genaue Platzart, Hauptpiste mit
 * Kennung/Maßen/Belag, Startarten, PPR/privat, dann die Platzfrequenz mit Rufnamen
 * (die Tabelle zeigt nur die Zahl) und die weiteren Frequenzen (ohne Ground u. Ä.).
 */
export function cupDescription(a) {
  const landable = LANDABLE.has(cupStyle(a));
  const main = landable ? mainRunway(a) : null;
  const surface = main ? surfaceName(main.surface?.mainComposite) : 'unbekannt';
  // Hauptpiste mit Maßen (die Tabelle zeigt sie schlecht lesbar); Nebenpisten bewusst weggelassen,
  // sonst kürzt XCSoar die Frequenzen weg
  const mainGroup = main ? runwayGroups(a).find((g) => g.runways.includes(main)) : null;
  const parts = mainGroup ? [describeAirportType(a), `Piste ${mainGroup.text}`]
    : [surface !== 'unbekannt' ? `${describeAirportType(a)}, ${surface}` : describeAirportType(a)];
  const tow = describeTowing(a);
  if (tow.length) parts.push(`Start: ${tow.join(', ')}`);
  if (a.ppr) parts.push('PPR');
  if (a.private) parts.push('privat');
  // Platzfrequenz mit Rufnamen zuerst (die Tabelle zeigt nur die Zahl), dann die weiteren
  const primary = primaryFrequency(a);
  const freqs = primary ? [primary, ...otherFrequencies(a, primary)] : otherFrequencies(a);
  if (freqs.length) parts.push(freqs.map((f) => `${f.name || frequencyType(f) || 'Frequenz'} ${f.value}`).join(', '));
  return parts.join(' | ');
}

/** Eigener (importierter) Wegpunkt: Felder aus der Originaldatei übernehmen. */
function customLine(f) {
  const plain = (v) => String(v ?? '').replace(/[",\r\n]/g, '').trim();
  return [q(f.name || 'UNBENANNT'), f.code ? q(f.code) : '', plain(f.country), plain(f.lat), plain(f.lon), plain(f.elev),
    plain(f.style), plain(f.rwdir), plain(f.rwlen), plain(f.rwwidth), plain(f.freq), q(f.desc)].join(',');
}

export function airportLine(a) {
  if (a.custom?.cup) return customLine(a.custom.cup);
  const [lon, lat] = a.geometry?.coordinates ?? [];
  if (a.geometry?.type !== 'Point' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error('keine Punktkoordinate');
  }
  const style = cupStyle(a);
  const landable = [2, 3, 4, 5].includes(style);
  const rw = landable ? mainRunway(a) : null;
  const len = rw?.dimension?.length?.value;
  const wid = rw?.dimension?.width?.value;
  const dir = Number.isFinite(rw?.trueHeading) ? String(Math.round(rw.trueHeading) % 360).padStart(3, '0') : '';
  const f = landable ? primaryFrequency(a) : null;
  const elev = a.elevation?.value;
  return [
    q(a.name || 'UNBENANNT'),
    a.icaoCode ? q(a.icaoCode) : '',
    countriesOf(a)[0] ?? '',
    cupLat(lat),
    cupLon(lon),
    Number.isFinite(elev) ? `${elev.toFixed(1)}m` : '',
    String(style),
    dir,
    len ? `${len.toFixed(1)}m` : '',
    wid ? `${wid.toFixed(1)}m` : '',
    f ? Number(f.value).toFixed(3) : '',
    q(cupDescription(a)),
  ].join(',');
}

/**
 * @returns {{ text: string, written: number, skipped: { id: string, name: string, error: string }[] }}
 */
export function writeCup(airports) {
  const lines = [];
  const skipped = [];
  for (const a of airports) {
    try {
      lines.push(airportLine(a));
    } catch (err) {
      skipped.push({ id: a._id, name: a.name, error: err.message });
    }
  }
  // CUP kennt keine Kommentarzeilen; die Kopfzeile muss die erste Zeile sein.
  return { text: `${CUP_HEADER}\n${lines.join('\n')}\n`, written: lines.length, skipped };
}

/** XCSoar zeigt je Wegpunkt höchstens so viele Bilder aus der Details-Datei. */
export const XCSOAR_MAX_IMAGES = 5;

/**
 * XCSoar-Wegpunkt-Details („WPT A/F-Details“, z. B. airfields.txt) mit Bildern.
 * Je Wegpunkt mit Bildern ein Abschnitt „[CODE]“ (XCSoar findet den Wegpunkt über Name oder
 * Kurzname = CUP-Spalte code) und Zeilen „image=<Pfad>“. Die Pfade gelten in XCSoar relativ zum
 * Hauptordner, deshalb picDir relativ dazu (z. B. „waypoints/wiesen-bilder“). Ohne Text: XCSoar zeigt
 * die Beschreibung ohnehin aus der CUP-Datei.
 * @param {(a: object) => { bytes: Uint8Array, index: object[] } | null} archiveOf
 * @returns {{ text: string, pictures: { file: string, archive: object, entry: object }[], waypoints: number, missing: number }}
 */
export function writeWaypointDetails(airports, archiveOf, picDir) {
  const sections = [];
  const pictures = new Map(); // Dateiname (klein) → { file, archive, entry }
  let missing = 0;
  for (const a of airports) {
    const names = picNames(a);
    if (!names.length) continue;
    const arch = archiveOf(a);
    const lines = [];
    for (const n of names) {
      const entry = arch && findPic(arch.index, n);
      if (!entry) { missing++; continue; }
      if (lines.length >= XCSOAR_MAX_IMAGES) break;
      // gleicher Name aus einer anderen Datei mit anderem Inhalt → umbenennen
      let file = n.replace(/[^\w.\-]+/g, '_');
      for (let i = 2; pictures.has(file.toLowerCase()) && pictures.get(file.toLowerCase()).entry.crc !== entry.crc; i++) {
        file = `${i}_${n.replace(/[^\w.\-]+/g, '_')}`;
      }
      pictures.set(file.toLowerCase(), { file, archive: arch, entry });
      lines.push(`image=${picDir}/${file}`);
    }
    if (!lines.length) continue;
    const key = String(a.custom?.cup?.code || a.name || '').replace(/[\]\r\n]/g, '').trim();
    if (key) sections.push(`[${key}]`, ...lines, '');
  }
  return { text: sections.join('\n'), pictures: [...pictures.values()], waypoints: sections.filter((l) => l.startsWith('[')).length, missing };
}

/**
 * SeeYou-CUPX: ZIP mit den Bildern (Pics/…) und dahinter ZIP mit POINTS.CUP (wie SeeYou/streckenflug.at).
 * Die Bilder werden gepackt aus der importierten CUPX übernommen, nur für die enthaltenen Wegpunkte.
 * @param {object[]} airports
 * @param {(a: object) => { bytes: Uint8Array, index: object[] } | null} archiveOf  importierte CUPX eines Wegpunkts
 * @returns {{ bytes: Uint8Array, written: number, pictures: number, missing: number, skipped: object[] }}
 */
export function writeCupx(airports, archiveOf = () => null) {
  const lines = [];
  const skipped = [];
  const pics = new Map(); // Name in Pics/ → Eintrag
  let missing = 0;
  for (const a of airports) {
    let line;
    try {
      line = airportLine(a);
    } catch (err) {
      skipped.push({ id: a._id, name: a.name, error: err.message });
      continue;
    }
    const names = [];
    const arch = picNames(a).length ? archiveOf(a) : null;
    for (const n of picNames(a)) {
      const e = arch && findPic(arch.index, n);
      if (!e) { missing++; continue; }
      names.push(n);
      if (!pics.has(n.toLowerCase())) {
        pics.set(n.toLowerCase(), { name: `Pics/${n}`, raw: entryRaw(arch.bytes, e), method: e.method, crc: e.crc, size: e.size });
      }
    }
    const userdata = String(a.custom?.cup?.userdata ?? '').replace(/[\r\n]+/g, ' ').replace(/"/g, "'");
    lines.push(`${line},${userdata ? `"${userdata}"` : ''},${names.length ? `"${names.join(';')}"` : ''}`);
  }
  const text = `${CUPX_HEADER}\r\n${lines.join('\r\n')}\r\n`;
  const points = writeZip([{ name: 'POINTS.CUP', data: new TextEncoder().encode(text) }]);
  const bytes = pics.size ? concatBytes([writeZip([...pics.values()]), points]) : points;
  return { bytes, written: lines.length, pictures: pics.size, missing, skipped };
}
