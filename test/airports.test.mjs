import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cupStyle, mainRunway, describeRunways, highlightAirports, primaryFrequency, longestRunwayM } from '../core/airports.js';
import { writeCup, airportLine, cupLat, cupLon, CUP_HEADER } from '../core/cup.js';
import { fingerprint } from '../core/fingerprint.js';
import { findMatches } from '../core/match.js';
import { buildSnapshot, mergeSnapshot, hasAirports } from '../core/snapshot.js';
import { emptyDecisions, addSelection, getSelection, isValidExportName, exportDirOf, normalizeDir, updateSelectionMeta, selectionToFile, selectionFromFile } from '../core/decisions.js';

const rw = (designator, heading, len, wid, surface, extra = {}) => ({
  designator, trueHeading: heading, operations: 0, mainRunway: true,
  dimension: { length: { value: len, unit: 0 }, width: { value: wid, unit: 0 } }, surface: { mainComposite: surface }, ...extra,
});
const amlikon = {
  _id: 'a1', name: 'AMLIKON "R"', icaoCode: 'LSPA', type: 1, country: 'CH',
  geometry: { type: 'Point', coordinates: [9.0466667, 47.5683333] },
  elevation: { value: 403, unit: 0, referenceDatum: 1 },
  runways: [rw('09', 93, 700, 40, 2), rw('27', 273, 700, 40, 2)],
  frequencies: [{ value: '120.130', unit: 2, type: 16, name: 'AD', primary: true }],
  services: { gliderTowing: [1, 2] },
};
const zurich = {
  _id: 'z1', name: 'ZÜRICH', icaoCode: 'LSZH', type: 3, country: 'CH',
  geometry: { type: 'Point', coordinates: [8.548, 47.458] }, elevation: { value: 432 },
  runways: [rw('16', 156, 3700, 60, 0), rw('28', 278, 2500, 60, 0, { mainRunway: false })],
  frequencies: [{ value: '118.100', type: 14, name: 'TWR' }],
};
const heli = { _id: 'h1', name: 'Spital', type: 7, country: 'CH', geometry: { type: 'Point', coordinates: [8, 47] } };
const ul = { ...amlikon, _id: 'u1', name: 'UL Feld', icaoCode: undefined, type: 6, runways: [rw('05', 50, 300, 20, 1)], services: {} };

test('SeeYou-Stil, Hauptpiste, Pisten', () => {
  assert.equal(cupStyle(amlikon), 4);
  assert.equal(cupStyle(zurich), 5);
  assert.equal(cupStyle(heli), 1);
  assert.equal(cupStyle(ul), 5, 'UL mit Betonpiste');
  assert.equal(mainRunway(zurich).designator, '16');
  assert.equal(longestRunwayM(zurich), 3700);
  assert.deepEqual(describeRunways(amlikon), ['09/27: 700 × 40 m, Gras']);
  assert.equal(primaryFrequency(zurich).value, '118.100');
});

test('CUP-Zeilen wie XCSoar sie erwartet', () => {
  assert.equal(cupLat(47.5683333), '4734.100N');
  assert.equal(cupLon(9.0466667), '00902.800E');
  assert.equal(cupLat(-33.999999), '3400.000S');
  const line = airportLine(amlikon);
  assert.equal(line.split(',').slice(0, 11).join(','),
    "\"AMLIKON 'R'\",\"LSPA\",CH,4734.100N,00902.800E,403.0m,4,093,700.0m,40.0m,120.130");
  assert.match(line, /,"Segelfluggelände, Gras \| Start: Winde, F-Schlepp \| AD 120\.130"$/, 'Hauptpiste steht schon in der Tabelle');
  assert.equal(airportLine(heli), '"Spital",,CH,4700.000N,00800.000E,,1,,,,,"Hubschrauberlandeplatz"');
  const { text, written, skipped } = writeCup([amlikon, heli, { _id: 'x', name: 'kaputt', geometry: null }]);
  assert.ok(text.startsWith(`${CUP_HEADER}\n`));
  assert.equal(written, 2);
  assert.equal(skipped[0].id, 'x');
});

test('CUP-Beschreibung: keine Doppelungen, weitere Pisten und Frequenzen ohne Ground', () => {
  const stGallen = {
    _id: 's1', name: 'ST. GALLEN-ALTENRHEIN', icaoCode: 'LSZR', type: 9, country: 'CH', private: true,
    geometry: { type: 'Point', coordinates: [9.56, 47.485] }, elevation: { value: 387 },
    runways: [rw('10', 99, 1455, 30, 0), rw('28', 279, 1455, 30, 0),
      rw('10', 97, 810, 20, 2, { mainRunway: false }), rw('28', 277, 810, 20, 2, { mainRunway: false })],
    frequencies: [
      { value: '119.925', type: 0, name: 'ALPS RADAR' },
      { value: '135.430', type: 14, name: 'ST. GALLEN TOWER', primary: true },
      { value: '120.180', type: 8, name: 'GLD' },
      { value: '121.805', type: 9, name: 'ST. GALLEN GND' },
      { value: '123.780', type: 15, name: 'ATIS' },
    ],
  };
  assert.deepEqual(describeRunways(stGallen), ['10/28: 1455 × 30 m, Asphalt', '10/28: 810 × 20 m, Gras']);
  const line = airportLine(stGallen);
  assert.match(line, /,099,1455\.0m,30\.0m,135\.430,/);
  assert.match(line, /,"Flughafen\/Flugplatz IFR, Asphalt \| weitere Piste 10\/28: 810 × 20 m, Gras \| privat \| ST\. GALLEN TOWER 135\.430, ALPS RADAR 119\.925, GLD 120\.180, ATIS 123\.780"$/);
  // Nicht landbar (Hubschrauber): keine freq-Spalte, daher alle Frequenzen und Pisten in der Beschreibung
  const h = { ...heli, runways: [rw('01', 10, 30, 30, 0)], frequencies: [{ value: '123.450', type: 14, name: 'TWR', primary: true }] };
  assert.match(airportLine(h), /,"Hubschrauberlandeplatz \| Piste 01: 30 × 30 m, Asphalt \| TWR 123\.450"$/);
});

test('Filter für Flugplätze', () => {
  const all = [amlikon, zurich, heli, ul];
  assert.equal(highlightAirports(all, {}), null);
  assert.deepEqual([...highlightAirports(all, { keys: ['glider', 'ul'] })], [0, 3]);
  assert.deepEqual([...highlightAirports(all, { props: ['winch'] })], [0]);
  assert.deepEqual([...highlightAirports(all, { keys: ['glider', 'airport'], props: ['paved'] })], [1]);
  assert.deepEqual([...highlightAirports(all, { minRunwayM: 1000 })], [1]);
  assert.deepEqual([...highlightAirports(all, { text: 'lszh' })], [1]);
});

test('Flugplatz nach Re-Import über ICAO bzw. Lage wiederfinden', () => {
  const entries = [fingerprint(amlikon), fingerprint(ul)];
  const fresh = [{ ...amlikon, _id: 'neu1', type: 2 }, { ...ul, _id: 'neu2', geometry: { type: 'Point', coordinates: [9.0467, 47.5684] } }];
  const { matches, unmatched } = findMatches(entries, fresh);
  assert.equal(unmatched.length, 0);
  const m = Object.fromEntries(matches.map((x) => [x.entry.id, [fresh[x.index]._id, x.quality]]));
  assert.deepEqual(m.a1, ['neu1', 'sicher'], 'ICAO gleich, Art geändert');
  assert.deepEqual(m.u1, ['neu2', 'sicher'], 'gleicher Name, wenige Meter verschoben');
});

test('Snapshot mit Flugplätzen; alte Snapshots erkennen', () => {
  const s = buildSnapshot([{ country: 'CH', items: [], airports: [amlikon, zurich] }, { country: 'LU', items: [] }]);
  assert.equal(s.airports.length, 2);
  assert.ok(hasAirports(s, 'CH'));
  assert.ok(!hasAirports(s, 'LU'));
  const m = mergeSnapshot(s, ['CH', 'LU'], []);
  assert.equal(m.airports.length, 2);
  assert.ok(hasAirports(m, 'CH') && !hasAirports(m, 'LU'));
});

test('Flugplatz-Stände', () => {
  let d = emptyDecisions();
  const ap = d.selections.find((x) => x.kind === 'airport');
  assert.equal(ap.exportName, 'openaip-flugplaetze.cup');
  const r = addSelection(d, { name: 'Segelflug', kind: 'airport' });
  assert.equal(getSelection(r.decisions, r.id).exportName, 'segelflug.cup');
  assert.throws(() => addSelection(d, { name: 'X', kind: 'airport', exportName: 'x.txt' }), /\.cup/);
  assert.ok(isValidExportName('a b.cup', 'airport') && !isValidExportName('../a.cup', 'airport'));
  const copy = addSelection(r.decisions, { name: 'Kopie', copyFrom: r.id });
  assert.equal(getSelection(copy.decisions, copy.id).kind, 'airport');
});

test('Zielordner je Stand', () => {
  let d = emptyDecisions();
  const [asp, apt] = d.selections;
  assert.equal(exportDirOf(asp), 'airspace');
  assert.equal(exportDirOf(apt), 'waypoints');
  d = updateSelectionMeta(d, apt.id, { exportDir: '/waypoints\\openaip/' });
  assert.equal(exportDirOf(getSelection(d, apt.id)), 'waypoints/openaip');
  d = updateSelectionMeta(d, apt.id, { exportDir: '' });
  assert.equal(exportDirOf(getSelection(d, apt.id)), '', 'XCSoar-Ordner selbst');
  assert.throws(() => updateSelectionMeta(d, apt.id, { exportDir: 'a/../b' }));
  const back = updateSelectionMeta(d, apt.id, { exportDir: null });
  assert.equal(exportDirOf(getSelection(back, apt.id)), 'waypoints');
  assert.equal(normalizeDir('a//b'), 'a/b');
  const file = JSON.parse(JSON.stringify(selectionToFile(getSelection(d, apt.id))));
  const r = selectionFromFile(d, file);
  assert.equal(exportDirOf(getSelection(r.decisions, r.id)), '');
});
