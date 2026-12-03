import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emptyDecisions, parseDecisions, removeAirspace, restoreAirspace, applyDecisions } from '../core/decisions.js';
import { fingerprint, geometryHash } from '../core/fingerprint.js';
import { colorCategory, highlightMatches, limitFeet, describeLimit, isCtr } from '../core/categories.js';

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

test('Entfernen, Wiederherstellen, Anwenden', () => {
  const all = [square('a'), square('b'), square('c')];
  let d = emptyDecisions();
  d = removeAirspace(d, all[1], { now: new Date('2026-12-03T10:00:00Z') });
  assert.equal(removeAirspace(d, all[1]), d, 'doppelt entfernen ändert nichts');
  assert.equal(d.removed[0].removedAt, '2026-12-03T10:00:00.000Z');
  assert.equal(d.removed[0].name, 'Test b');

  const { kept, removed } = applyDecisions(all, d);
  assert.deepEqual(kept.map((a) => a._id), ['a', 'c']);
  assert.deepEqual(removed.map((a) => a._id), ['b']);

  const back = restoreAirspace(d, 'b');
  assert.equal(back.removed.length, 0);
  assert.equal(restoreAirspace(back, 'zzz'), back);

  const parsed = parseDecisions(JSON.stringify(d));
  assert.equal(parsed.removed.length, 1);
  assert.throws(() => parseDecisions('{"foo":1}'));
  assert.throws(() => parseDecisions({ format: 99, removed: [] }));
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
  ];
  assert.equal(highlightMatches(all, {}), null);
  assert.deepEqual([...highlightMatches(all, { keys: ['lsr'] })], [1]);
  assert.deepEqual([...highlightMatches(all, { keys: ['rdp'] })], [1, 2]);
  assert.deepEqual([...highlightMatches(all, { keys: ['lsr', 'ctr'] })], [1, 3]);
  assert.deepEqual([...highlightMatches(all, { maxLowerFt: 1000 })], [1]);
  assert.deepEqual([...highlightMatches(all, { keys: ['rdp'], text: 'ed-r' })], [2]);
});
