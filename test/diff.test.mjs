import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffItems, mergeChanges, changedFields, stable } from '../core/diff.js';

const sq = (x, y, d = 0.1) => ({ type: 'Polygon', coordinates: [[[x, y], [x + d, y], [x + d, y + d], [x, y + d], [x, y]]] });
const lim = (v) => ({ value: v, unit: 1, referenceDatum: 1 });
const as = (id, name, x, extra = {}) => ({
  _id: id, name, type: 1, icaoClass: 3, country: 'FR', lowerLimit: lim(0), upperLimit: lim(45),
  geometry: sq(x, 45), updatedAt: '2026-01-01', ...extra,
});

test('stable: Schlüsselreihenfolge und Verwaltungsfelder egal', () => {
  assert.equal(stable({ b: 1, a: [{ _id: 'x', v: 2 }] }), stable({ a: [{ v: 2, _id: 'y' }], b: 1, updatedAt: 'z' }));
});

test('neu, geändert, weggefallen; Re-Import mit neuer ID ist nicht neu', () => {
  const prev = [
    as('a', 'ALPHA', 1), as('b', 'BRAVO', 2), as('c', 'CHARLIE', 3), as('d', 'DELTA', 4),
    as('x', 'ANDERSWO', 9, { country: 'DE' }),
  ];
  const next = [
    as('a', 'ALPHA', 1, { updatedAt: '2026-02-01' }),          // nur Zeitstempel → unverändert
    as('b', 'BRAVO', 2, { upperLimit: lim(65) }),             // Höhe geändert
    as('c2', 'CHARLIE', 3),                                   // Re-Import, gleiche Form
    as('e', 'ECHO', 5),                                       // wirklich neu
    // d weggefallen; x (DE) nicht im Vergleich
  ];
  const r = diffItems(prev, next, { kind: 'airspace', countries: ['FR'] });
  assert.deepEqual(r.added, ['e']);
  assert.deepEqual(r.changed, [{ id: 'b', fields: ['Obergrenze'] }]);
  assert.deepEqual(r.removed.map((x) => x.id), ['d']);
  assert.deepEqual(r.relinked, { c: 'c2' });
});

test('Flugplatz: Frequenz und Pisten erkannt, Piste-IDs egal', () => {
  const rw = (id) => ({ _id: id, designator: '09', trueHeading: 90, operations: 0, dimension: { length: { value: 800 } }, surface: { mainComposite: 2 } });
  const p = { _id: 'p', name: 'X', type: 1, geometry: { type: 'Point', coordinates: [9, 48] }, runways: [rw('r1')], frequencies: [{ value: '123.000', name: 'X RADIO' }] };
  assert.deepEqual(changedFields(p, { ...p, runways: [rw('r2')] }, 'airport'), []);
  assert.deepEqual(changedFields(p, { ...p, frequencies: [{ value: '123.005', name: 'X RADIO' }] }, 'airport'), ['Funk']);
});

test('Änderungen sammeln, bis sie abgehakt sind', () => {
  const day1 = { added: ['e'], changed: [{ id: 'b', fields: ['Obergrenze'] }], removed: [{ id: 'd', name: 'DELTA', country: ['FR'] }], relinked: {} };
  const first = mergeChanges(undefined, day1, new Set(['e', 'b']));
  // Tag 2: e bekommt neue ID e2, b ändert die Form, f ist neu, e2 ist nicht „geändert“, sondern bleibt „neu“
  const day2 = { added: ['f'], changed: [{ id: 'b', fields: ['Form'] }, { id: 'e2', fields: ['Name'] }], removed: [], relinked: { e: 'e2' } };
  const second = mergeChanges(first, day2, new Set(['e2', 'b', 'f']));
  assert.deepEqual(second.added.sort(), ['e2', 'f']);
  assert.deepEqual(second.changed, [{ id: 'b', fields: ['Obergrenze', 'Form'] }]);
  assert.deepEqual(second.removed.map((x) => x.id), ['d']);
});
