#!/usr/bin/env node
// Phase-0-Probe: Lufträume einzelner Länder von openAIP laden, als Snapshot
// speichern und als OpenAir-Datei für XCSoar schreiben.
//
//   node tools/probe.mjs LU CH
//   node tools/probe.mjs --airspace-out ~/xcsoar-sync/airspace/luftraum-probe.txt DE
//
// API-Schlüssel: Umgebungsvariable OPENAIP_API_KEY oder Datei
// ~/.config/luftraum-tool/apikey (nur der Schlüssel, chmod 600).

import { readFile, writeFile, mkdir, rename, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fetchCountryAirspaces } from '../core/openaip.js';
import { buildSnapshot } from '../core/snapshot.js';
import { writeOpenAir } from '../core/openair.js';
import { typeInfo } from '../core/enums.js';

const KEY_FILE = path.join(homedir(), '.config', 'luftraum-tool', 'apikey');

function expandHome(p) {
  return p === '~' || p.startsWith('~/') ? path.join(homedir(), p.slice(1)) : p;
}

async function loadApiKey() {
  if (process.env.OPENAIP_API_KEY?.trim()) return process.env.OPENAIP_API_KEY.trim();
  try {
    const st = await stat(KEY_FILE);
    if (st.mode & 0o077) console.warn(`Hinweis: ${KEY_FILE} ist für andere lesbar – besser: chmod 600`);
    return (await readFile(KEY_FILE, 'utf8')).trim();
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/** Erst in Temp-Datei schreiben, dann umbenennen: Syncthing sieht nie eine halbe Datei. */
async function writeAtomic(file, content) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tmp`);
  await writeFile(tmp, content);
  await rename(tmp, file);
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    'airspace-out': { type: 'string', default: '~/xcsoar-sync/airspace/luftraum-probe.txt' },
    'snapshot-dir': { type: 'string', default: 'data' },
  },
});

const countries = positionals.map((c) => c.toUpperCase());
if (!countries.length || countries.some((c) => !/^[A-Z]{2}$/.test(c))) {
  console.error('Aufruf: node tools/probe.mjs [--airspace-out DATEI] [--snapshot-dir ORDNER] LAND...  (z. B. LU CH)');
  process.exit(2);
}

const apiKey = await loadApiKey();
if (!apiKey) {
  console.error(`Kein API-Schlüssel. Setze OPENAIP_API_KEY oder lege ${KEY_FILE} an.`);
  process.exit(2);
}

const results = [];
for (const country of countries) {
  const r = await fetchCountryAirspaces(country, {
    apiKey,
    pageDelayMs: 300,
    onProgress: ({ page, totalPages, loaded }) =>
      process.stdout.write(`\r${country}: Seite ${page}/${totalPages ?? '?'}, ${loaded} Lufträume`),
  });
  process.stdout.write('\n');
  results.push(r);
}

const snapshot = buildSnapshot(results);
const day = snapshot.fetchedAt.slice(0, 10);
const snapFile = path.resolve(expandHome(values['snapshot-dir']), `snapshot-${day}-${countries.join('-')}.json`);
await writeAtomic(snapFile, JSON.stringify(snapshot));

const { text, written, skipped } = writeOpenAir(snapshot.airspaces, {
  dataDate: snapshot.dataDate,
  fetchedAt: snapshot.fetchedAt,
  countries,
  note: 'PROBE - nur zum Testen',
});
const outFile = path.resolve(expandHome(values['airspace-out']));
await writeAtomic(outFile, text);

const byType = {};
for (const a of snapshot.airspaces) {
  const k = `${typeInfo(a.type).name}`;
  byType[k] = (byType[k] ?? 0) + 1;
}
const holes = snapshot.airspaces.filter((a) => a.geometry?.coordinates?.length > 1).length;
const nonPolygon = snapshot.airspaces.filter((a) => a.geometry?.type !== 'Polygon').length;

console.log(`\nSnapshot:   ${snapFile} (${snapshot.airspaces.length} Lufträume, Datenstand ${snapshot.dataDate})`);
console.log(`OpenAir:    ${outFile} (${written} geschrieben, ${skipped.length} übersprungen)`);
console.log(`Geometrie:  ${nonPolygon} ohne Polygon, ${holes} mit Löchern (nur Außenring ausgegeben)`);
console.log('Typen:      ' + Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', '));
for (const s of skipped) console.log(`  übersprungen: ${s.id} ${s.name}: ${s.error}`);
