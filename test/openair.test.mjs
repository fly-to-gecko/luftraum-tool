import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatLimit, formatCoord, polygonLines, airspaceBlock, writeOpenAir, toAscii } from '../core/openair.js';

test('Höhen', () => {
  assert.equal(formatLimit({ value: 0, unit: 1, referenceDatum: 0 }), 'GND');
  assert.equal(formatLimit({ value: 1500, unit: 1, referenceDatum: 0 }), '1500ft AGL');
  assert.equal(formatLimit({ value: 4500, unit: 1, referenceDatum: 1 }), '4500ft MSL');
  assert.equal(formatLimit({ value: 95, unit: 6, referenceDatum: 2 }), 'FL95');
  assert.equal(formatLimit({ value: 1000, unit: 0, referenceDatum: 1 }), '3281ft MSL');
  assert.equal(formatLimit({ value: 300, unit: 0, referenceDatum: 0 }), '984ft AGL');
  assert.equal(formatLimit({ value: 9500, unit: 1, referenceDatum: 2 }), 'FL95');
});

test('Koordinaten inkl. Rundung auf 60 Sekunden', () => {
  assert.equal(formatCoord([14.0828, 47.5386]), '47:32:19 N 014:04:58 E');
  assert.equal(formatCoord([-1.5, -33.25]), '33:15:00 S 001:30:00 W');
  // 8.99999 rundet auf 9:00:00 statt 8:59:60
  assert.equal(formatCoord([8.999999, 46.999999]), '47:00:00 N 009:00:00 E');
});

test('Polygon: Schlusspunkt und Duplikate entfallen', () => {
  const lines = polygonLines({
    type: 'Polygon',
    coordinates: [[[8, 47], [8, 47.0000001], [8.1, 47], [8.1, 47.1], [8, 47]]],
  });
  assert.deepEqual(lines, [
    'DP 47:00:00 N 008:00:00 E',
    'DP 47:00:00 N 008:06:00 E',
    'DP 47:06:00 N 008:06:00 E',
  ]);
  assert.throws(() => polygonLines({ type: 'Point', coordinates: [8, 47] }));
});

test('ASCII-Namen', () => {
  assert.equal(toAscii('Zürich  Ost\n'), 'Zurich Ost');
  assert.equal(toAscii('Łódź Straße'), 'Lodz Strasse');
  assert.equal(toAscii('Aérodrome – Nord'), 'Aerodrome - Nord');
});

const ctr = {
  _id: 'abc123',
  name: 'CTR Bern',
  type: 4,
  icaoClass: 3,
  lowerLimit: { value: 0, unit: 1, referenceDatum: 0 },
  upperLimit: { value: 6000, unit: 1, referenceDatum: 1 },
  geometry: { type: 'Polygon', coordinates: [[[7.4, 46.9], [7.5, 46.9], [7.5, 47], [7.4, 46.9]]] },
};

test('Luftraum-Block', () => {
  assert.equal(airspaceBlock(ctr), [
    '* openaip:abc123',
    'AC D',
    'AY CTR',
    'AN CTR Bern',
    'AL GND',
    'AH 6000ft MSL',
    'DP 46:54:00 N 007:24:00 E',
    'DP 46:54:00 N 007:30:00 E',
    'DP 47:00:00 N 007:30:00 E',
  ].join('\n'));
  assert.match(airspaceBlock({ ...ctr, type: 31, icaoClass: 8 }), /AC UNC\nAY TRA\n/);
});

test('Frequenz, Station und Transponder (AF/AG/AX)', () => {
  const block = airspaceBlock({
    ...ctr,
    frequencies: [{ value: '120.100', unit: 2, name: 'Zürich Info*' }, { value: '135.205', unit: 2, name: 'BERN TWR', primary: true }],
    transponderSettings: [{ code: '4610', primary: true }],
  });
  assert.match(block, /AH 6000ft MSL\nAF 135\.205\nAG BERN TWR\nAX 4610\nDP /);
  // ohne primary: erster Eintrag; '*' (Kommentarzeichen) entfernt; ungültige Werte entfallen
  assert.match(airspaceBlock({ ...ctr, frequencies: [{ value: '120.100', name: 'Zürich Info*' }] }), /AF 120\.100\nAG Zurich Info\n/);
  assert.doesNotMatch(airspaceBlock({ ...ctr, frequencies: [{ value: 'abc' }], transponderSettings: [{ code: '7890' }] }), /AF|AX/);
});

test('Datei: Kopf und übersprungene Lufträume', () => {
  const broken = { ...ctr, _id: 'kaputt', geometry: null };
  const { text, written, skipped } = writeOpenAir([ctr, broken], {
    createdAt: new Date('2026-12-02T10:00:00Z'),
    dataDate: '2026-11-30T08:00:00.000Z',
    countries: ['CH'],
  });
  assert.equal(written, 1);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].id, 'kaputt');
  assert.match(text, /^\*\n\* OpenAir v2/);
  assert.match(text, /Erstellt: {3}2026-12-02T10:00:00\.000Z \(AIRAC 2612\)/);
  assert.match(text, /Datenstand: 2026-11-30/);
  assert.match(text, /CC BY-NC 4\.0/);
  assert.match(text, /KEINE GEWAEHR - nicht zur alleinigen Navigation/);
  assert.match(writeOpenAir([ctr], { version: '0.4.1 (Beta)' }).text, /erzeugt von luftraum-tool 0\.4\.1 \(Beta\)\n/);
  assert.ok(/^[\x0a\x20-\x7e]*$/.test(text), 'nur ASCII');
});
