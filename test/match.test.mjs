import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findMatches, scoreMatch, normalizeName } from '../core/match.js';
import { fingerprint } from '../core/fingerprint.js';
import { mergeSnapshot, buildSnapshot } from '../core/snapshot.js';
import {
  emptyDecisions, removeAirspaces, relinkEntry, getSelection, selectionToFile, selectionFromFile, addSelection,
} from '../core/decisions.js';

const sq = (id, x, y, size = 0.1, extra = {}) => ({
  _id: id, name: `R ${id}`, type: 1, icaoClass: 8, country: 'CH',
  lowerLimit: { value: 0, unit: 1, referenceDatum: 0 },
  upperLimit: { value: 95, unit: 6, referenceDatum: 2 },
  geometry: { type: 'Polygon', coordinates: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]] },
  ...extra,
});

test('Namensvergleich', () => {
  assert.equal(normalizeName('LS-R 4 Lac de Neuchâtel'), normalizeName('LSR4 LAC DE NEUCHATEL'));
});

test('Zuordnung nach Re-Import mit neuen IDs', () => {
  const oldData = [sq('a', 8, 47), sq('b', 9, 47, 0.1, { name: 'TALSPERRE' }), sq('c', 10, 47), sq('d', 11, 47)];
  const entries = oldData.map(fingerprint);
  const newData = [
    sq('A', 8, 47, 0.1, { name: 'R a' }),                        // gleiche Form → sicher
    sq('B', 9.001, 47, 0.1, { name: 'TALSPERRE' }),             // leicht verschoben, gleicher Name → sicher
    sq('C', 10, 47, 0.1, { name: 'R c', upperLimit: { value: 105, unit: 6, referenceDatum: 2 } }), // Höhen geändert
    sq('X', 12, 47, 0.1, { name: 'R neu' }),                    // neu, passt zu nichts
    sq('T', 11, 47, 0.1, { name: 'R d', type: 7 }),             // anderer Typ → nie
  ];
  const { matches, unmatched } = findMatches(entries, newData);
  const m = Object.fromEntries(matches.map((x) => [x.entry.id, [newData[x.index]._id, x.quality]]));
  assert.deepEqual(m.a, ['A', 'sicher']);
  assert.deepEqual(m.b, ['B', 'sicher']);
  assert.equal(m.c[0], 'C');
  assert.equal(m.c[1], 'sicher', 'gleiche Form trotz Höhenänderung');
  assert.deepEqual(unmatched.map((e) => e.id), ['d']);
});

test('ein Luftraum wird nur einem Eintrag zugeordnet; exclude wirkt', () => {
  const e1 = fingerprint(sq('old1', 8, 47));
  const e2 = { ...fingerprint(sq('old2', 8, 47)), name: 'anders' };
  const { matches } = findMatches([e1, e2], [sq('n', 8, 47)]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].entry.id, 'old1');
  assert.equal(findMatches([e1], [sq('n', 8, 47)], { exclude: new Set(['n']) }).matches.length, 0);
  assert.equal(scoreMatch(e1, fingerprint(sq('far', 9.5, 47))), null);
});

test('Umhängen übernimmt Entscheidung auf neue ID', () => {
  let d = emptyDecisions();
  const id = d.selections[0].id;
  d = removeAirspaces(d, id, [sq('old', 8, 47)], { now: new Date('2026-01-01T00:00:00Z') });
  d = relinkEntry(d, id, 'old', sq('new', 8, 47), { now: new Date('2026-12-03T00:00:00Z') });
  const r = getSelection(d, id).removed;
  assert.equal(r.length, 1);
  assert.equal(r[0].id, 'new');
  assert.equal(r[0].relinkedFrom, 'old');
  assert.equal(r[0].removedAt, '2026-01-01T00:00:00.000Z');
});

test('Stand sichern und als neuen Stand laden', () => {
  let d = emptyDecisions();
  const main = d.selections[0].id;
  d = removeAirspaces(d, main, [sq('a', 8, 47)]);
  const file = JSON.parse(JSON.stringify(selectionToFile(getSelection(d, main), { snapshot: { fetchedAt: 'x', dataDate: 'y', countries: { CH: {} } } })));
  assert.deepEqual(file.data.countries, ['CH']);

  const r = selectionFromFile(d, file, { now: new Date('2026-12-03T00:00:00Z') });
  const loaded = getSelection(r.decisions, r.id);
  assert.equal(loaded.name, 'Hauptdatei (geladen 2026-12-03)');
  assert.equal(loaded.exportName, 'openaip-auswahl-2.txt', 'Dateiname darf nicht kollidieren');
  assert.equal(loaded.removed.length, 1);
  assert.throws(() => selectionFromFile(d, { foo: 1 }), /keine Sicherung/);

  const r2 = addSelection(r.decisions, { name: 'X', exportName: 'openaip-auswahl-3.txt' });
  assert.equal(getSelection(selectionFromFile(r2.decisions, file).decisions, null).name, 'Hauptdatei');
});

test('Snapshot: nur geänderte Länder ersetzen, abgewählte fallen weg', () => {
  const prev = buildSnapshot([
    { country: 'CH', items: [sq('ch1', 8, 47)], fetchedAt: '2026-11-01T00:00:00.000Z' },
    { country: 'DE', items: [sq('de1', 9, 48, 0.1, { country: 'DE' })], fetchedAt: '2026-11-01T00:00:00.000Z' },
    { country: 'LU', items: [sq('lu1', 6, 49.6, 0.1, { country: 'LU' })], fetchedAt: '2026-11-01T00:00:00.000Z' },
  ]);
  const next = mergeSnapshot(prev, ['CH'], [{ country: 'DE', items: [sq('de2', 9, 48, 0.1, { country: 'DE' })] }],
    { fetchedAt: new Date('2026-12-03T00:00:00Z') });
  assert.deepEqual(Object.keys(next.countries).sort(), ['CH', 'DE']);
  assert.deepEqual(next.airspaces.map((a) => a._id).sort(), ['ch1', 'de2']);
  assert.equal(next.countries.CH.fetchedAt, '2026-11-01T00:00:00.000Z');
  assert.equal(next.countries.DE.fetchedAt, '2026-12-03T00:00:00.000Z');
});
