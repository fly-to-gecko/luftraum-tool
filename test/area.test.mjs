import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  distanceKm, destination, circleArea, rectArea, parseArea, rectSizeKm, describeArea, areaPolygon, inArea, itemsInArea,
} from '../core/area.js';

const pt = (lon, lat) => ({ geometry: { type: 'Point', coordinates: [lon, lat] } });
const box = (w, s, e, n) => ({ geometry: { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] } });

test('Entfernungen und Zielpunkt', () => {
  // 1° Breite ≈ 111,2 km
  assert.ok(Math.abs(distanceKm([9, 48], [9, 49]) - 111.2) < 0.2);
  const d = destination([9, 48], 25, 90);
  assert.ok(Math.abs(distanceKm([9, 48], d) - 25) < 0.01);
  assert.ok(Math.abs(d[1] - 48) < 0.01);
});

test('Kreis: Punkte darin, Lufträume berühren', () => {
  const c = circleArea([9, 48], 20);
  assert.equal(describeArea(c), 'Kreis, Radius 20 km');
  assert.ok(inArea(pt(9.1, 48.05), c));
  assert.ok(!inArea(pt(9.5, 48), c)); // ~37 km
  // Fläche, deren Rand den Kreis schneidet
  assert.ok(inArea(box(9.2, 47.9, 9.6, 48.1), c));
  // Fläche ganz außerhalb
  assert.ok(!inArea(box(9.5, 47.9, 9.8, 48.1), c));
  // Großer Luftraum, der den Kreis ganz umschließt
  assert.ok(inArea(box(8, 47, 10, 49), c));
  // Kreis ganz in einem Loch eines Luftraums → keine Berührung
  const ring = { geometry: { type: 'Polygon', coordinates: [box(8, 47, 10, 49).geometry.coordinates[0], box(8.5, 47.5, 9.5, 48.5).geometry.coordinates[0]] } };
  assert.ok(!inArea(ring, c));
  assert.equal(areaPolygon(c).coordinates[0].length, 121);
});

test('Rechteck: Ecken egal, Größe, Treffer', () => {
  const r = rectArea([9.5, 48.5], [9, 48]);
  assert.deepEqual([r.west, r.south, r.east, r.north], [9, 48, 9.5, 48.5]);
  const { width, height } = rectSizeKm(r);
  assert.ok(Math.abs(height - 55.6) < 0.3);
  assert.ok(Math.abs(width - 36.9) < 0.3);
  assert.equal(describeArea(r), 'Rechteck 37 × 56 km');
  assert.ok(inArea(pt(9.2, 48.2), r));
  assert.ok(!inArea(pt(9.6, 48.2), r));
  assert.ok(inArea(box(9.4, 48.4, 9.8, 48.8), r)); // überlappt an der Ecke
  // Dreieck mit allen Ecken außerhalb, eine Kante ragt hinein
  assert.ok(inArea({ geometry: { type: 'Polygon', coordinates: [[[9.6, 48.1], [9.3, 48.15], [9.7, 48.2], [9.6, 48.1]]] } }, r));
  assert.ok(inArea(box(8, 47, 11, 50), r)); // umschließt
  assert.ok(!inArea(box(10, 48, 10.5, 48.5), r));
  assert.deepEqual([...itemsInArea([pt(9.2, 48.2), pt(10, 48), box(9.4, 48.4, 9.8, 48.8)], r)], [0, 2]);
});

test('Gebiet prüfen (aus den Einstellungen)', () => {
  assert.ok(parseArea(circleArea([9, 48], 5)));
  assert.ok(parseArea(rectArea([9, 48], [10, 49])));
  assert.equal(parseArea({ type: 'circle', center: [9], radiusKm: 5 }), null);
  assert.equal(parseArea(null), null);
});
