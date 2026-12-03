import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyDecisions, parseDecisions, addSelection, updateSelectionMeta, deleteSelection, getSelection,
  removeAirspaces, restoreAirspaces, applySelection, exportNameFor,
} from '../core/decisions.js';
import { fingerprint, geometryHash } from '../core/fingerprint.js';
import {
  colorCategory, highlightMatches, limitFeet, describeLimit, isCtr, MISC_FILTER, describeHours, describeActivation,
} from '../core/categories.js';

// ~ 11 km × 11 km bei 47° N
const square = (id, extra = {}) => ({
  _id: id, name: `Test ${id}`, type: 7, icaoClass: 3, country: 'CH',
  lowerLimit: { value: 2500, unit: 1, referenceDatum: 1 },
  upperLimit: { value: 95, unit: 6, referenceDatum: 2 },
  geometry: { type: 'Polygon', coordinates: [[[8, 47], [8.1467, 47], [8.1467, 47.1], [8, 47.1], [8, 47]]] },
  ...extra,
});

test('Fingerabdruck', () => {
  const f = fingerprint(square('a'));
  assert.equal(f.id, 'a');
  assert.deepEqual(f.country, ['CH']);
  assert.deepEqual(f.bbox, [8, 47, 8.1467, 47.1]);
  assert.ok(Math.abs(f.areaKm2 - 123.7) < 2, `Fläche ${f.areaKm2}`);
  assert.ok(Math.abs(f.centroid[0] - 8.07335) < 1e-4 && Math.abs(f.centroid[1] - 47.05) < 1e-4);
  assert.equal(f.points, 5);
  assert.equal(geometryHash(square('x')), geometryHash(square('y')));
  assert.notEqual(geometryHash(square('x')), geometryHash(square('x', { geometry: { type: 'Polygon', coordinates: [[[8, 47], [8.2, 47], [8.2, 47.1], [8, 47]]] } })));
});

test('Entfernen, Wiederherstellen, Anwenden je Stand', () => {
  const all = [square('a'), square('b'), square('c')];
  let d = emptyDecisions();
  const main = d.selections[0].id;
  assert.equal(d.selections[0].exportName, 'openaip-auswahl.txt');

  d = removeAirspaces(d, main, [all[1]], { now: new Date('2026-12-03T10:00:00Z') });
  assert.equal(removeAirspaces(d, main, [all[1]]), d, 'doppelt entfernen ändert nichts');
  const sel = getSelection(d, main);
  assert.equal(sel.removed[0].removedAt, '2026-12-03T10:00:00.000Z');
  assert.equal(sel.removed[0].name, 'Test b');

  const { kept, removed } = applySelection(all, sel);
  assert.deepEqual(kept.map((a) => a._id), ['a', 'c']);
  assert.deepEqual(removed.map((a) => a._id), ['b']);

  const back = restoreAirspaces(d, main, ['b']);
  assert.equal(getSelection(back, main).removed.length, 0);
  assert.equal(restoreAirspaces(back, main, ['zzz']), back);
});

test('Mehrere Bearbeitungsstände', () => {
  const all = [square('a'), square('r', { type: 1 })];
  let d = emptyDecisions();
  const main = d.selections[0].id;
  d = removeAirspaces(d, main, [all[1]]);

  // Kopie übernimmt die Löschliste, ist danach aber unabhängig
  const r1 = addSelection(d, { name: 'Sperrgebiete CH', copyFrom: main });
  d = r1.decisions;
  const sperr = r1.id;
  assert.equal(getSelection(d, sperr).exportName, 'sperrgebiete-ch.txt');
  d = restoreAirspaces(d, sperr, ['r']);
  d = removeAirspaces(d, sperr, [all[0]]);
  assert.deepEqual(applySelection(all, getSelection(d, main)).kept.map((a) => a._id), ['a']);
  assert.deepEqual(applySelection(all, getSelection(d, sperr)).kept.map((a) => a._id), ['r']);

  assert.throws(() => addSelection(d, { name: 'X', exportName: 'openaip-auswahl.txt' }), /schon/);
  assert.throws(() => addSelection(d, { name: '' }));
  assert.throws(() => updateSelectionMeta(d, sperr, { exportName: '../x.txt' }));
  d = updateSelectionMeta(d, sperr, { name: 'Sperr', exportName: 'sperr.txt' });
  assert.equal(getSelection(d, sperr).name, 'Sperr');

  const json = JSON.stringify(d);
  assert.equal(parseDecisions(json).selections.length, 3, 'Hauptdatei, Flugplätze, Sperrgebiete');

  d = deleteSelection(d, sperr);
  assert.equal(d.selections.filter((x) => x.kind === 'airspace').length, 1);
  assert.throws(() => deleteSelection(d, main));
  assert.equal(exportNameFor('Äußere Zone!'), 'aussere-zone.txt');
});

test('Format 1 wird übernommen', () => {
  const old = { format: 1, updatedAt: '2026-12-03T08:00:00.000Z', removed: [{ id: 'x', name: 'alt' }] };
  const d = parseDecisions(JSON.stringify(old), { exportName: 'mein.txt' });
  assert.equal(d.format, 2);
  assert.equal(d.selections.length, 2, 'plus automatischer Flugplatz-Stand');
  assert.equal(d.selections[0].kind, 'airspace');
  assert.equal(d.selections[1].kind, 'airport');
  assert.equal(d.selections[0].exportName, 'mein.txt');
  assert.equal(d.selections[0].removed[0].id, 'x');
  assert.throws(() => parseDecisions('{"foo":1}'));
  assert.throws(() => parseDecisions({ format: 99, selections: [] }));
});

test('Kategorien und Filter', () => {
  assert.equal(colorCategory({ type: 4, icaoClass: 3 }), 'ctr');
  assert.equal(colorCategory({ type: 7, icaoClass: 2 }), 'classC');
  assert.equal(colorCategory({ type: 0, icaoClass: 8 }), 'other');
  assert.ok(isCtr({ type: 36 }));

  assert.equal(limitFeet({ value: 95, unit: 6, referenceDatum: 2 }), 9500);
  assert.equal(limitFeet({ value: 1000, unit: 0, referenceDatum: 1 }), 3281);
  assert.equal(describeLimit({ value: 0, unit: 1, referenceDatum: 0 }), 'GND');
  assert.equal(describeLimit({ value: 95, unit: 6, referenceDatum: 2 }), 'FL 95');

  const all = [
    square('tma'),
    square('lsr', { type: 1, icaoClass: 8, lowerLimit: { value: 0, unit: 1, referenceDatum: 0 } }),
    square('edr', { type: 1, icaoClass: 8, country: 'DE', name: 'ED-R 1' }),
    square('ctr', { type: 4, country: ['CH', 'DE'] }),
    square('fir', { type: 10, icaoClass: 8 }),
  ];
  assert.equal(highlightMatches(all, {}), null);
  assert.deepEqual([...highlightMatches(all, { keys: ['lsr'] })], [1]);
  assert.deepEqual([...highlightMatches(all, { keys: ['rdp'] })], [1, 2]);
  assert.deepEqual([...highlightMatches(all, { keys: ['lsr', 'ctr'] })], [1, 3]);
  assert.deepEqual([...highlightMatches(all, { maxLowerFt: 1000 })], [1]);
  assert.deepEqual([...highlightMatches(all, { keys: ['rdp'], text: 'ed-r' })], [2]);
  assert.deepEqual([...highlightMatches(all, { keys: ['misc'] })], [4]);
  // Länder schränken ein (UND), auch allein nutzbar; Grenz-Lufträume zählen für beide Länder
  assert.deepEqual([...highlightMatches(all, { countries: ['DE'] })], [2, 3]);
  assert.deepEqual([...highlightMatches(all, { keys: ['rdp'], countries: ['DE'] })], [2]);
  assert.deepEqual([...highlightMatches(all, { keys: ['rdp'], countries: ['DE', 'CH'] })], [1, 2]);
  assert.ok(!MISC_FILTER.test(all[0]));
});

test('Betriebszeiten und Aktivierung', () => {
  const day = (d, s, e, extra = {}) => ({ dayOfWeek: d, startTime: s, endTime: e, byNotam: false, sunrise: false, sunset: false, publicHolidaysExcluded: false, ...extra });
  assert.equal(describeHours({ operatingHours: [0, 1, 2, 3, 4, 5, 6].map((d) => day(d, '00:00', '00:00')) }), 'H24');
  assert.equal(describeHours({ operatingHours: [0, 1, 2, 3, 4].map((d) => day(d, '06:00', '18:00')) }), 'Mo–Fr 06:00–18:00');
  assert.equal(describeHours({ operatingHours: [day(5, '08:00', '12:00'), day(6, '08:00', '12:00')] }), 'Sa, So 08:00–12:00');
  assert.equal(describeHours({ operatingHours: [] }), null);
  assert.deepEqual(describeActivation({ byNotam: true, onDemand: true }), ['per NOTAM', 'auf Anforderung (on demand)']);
});
