// Fingerabdruck eines Luftraums: genug, um ihn später ohne openAIP-ID
// wiederzufinden (openAIP vergibt bei Re-Importen neue IDs).

import { countriesOf } from './snapshot.js';

const R = 6371.0088; // mittlerer Erdradius in km

function outerRing(as) {
  if (as.geometry?.type === 'Polygon') return as.geometry.coordinates?.[0] ?? [];
  if (as.geometry?.type === 'Point' && as.geometry.coordinates?.length >= 2) return [as.geometry.coordinates];
  return [];
}

/** FNV-1a 32 Bit über die auf ~10 m gerundeten Koordinaten. */
export function geometryHash(as) {
  let h = 0x811c9dc5;
  for (const [lon, lat] of outerRing(as)) {
    const s = `${lon.toFixed(4)},${lat.toFixed(4)};`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Begrenzungsrechteck [minLon, minLat, maxLon, maxLat] oder null. */
export function bbox(as) {
  const ring = outerRing(as);
  if (!ring.length) return null;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

/** Fläche (km²) und Schwerpunkt über eine lokale Projektion – für Abgleich genau genug. */
export function areaAndCentroid(as) {
  const ring = outerRing(as);
  if (ring.length === 1) return { areaKm2: 0, centroid: [ring[0][0], ring[0][1]] }; // Punkt (Flugplatz)
  if (ring.length < 3) return { areaKm2: 0, centroid: null };
  const lat0 = (ring.reduce((s, p) => s + p[1], 0) / ring.length) * Math.PI / 180;
  const kx = R * Math.cos(lat0) * Math.PI / 180;
  const ky = R * Math.PI / 180;
  let a = 0, cx = 0, cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i];
    const [x2, y2] = ring[i + 1];
    const cross = x1 * y2 - x2 * y1;
    a += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  if (Math.abs(a) < 1e-12) {
    const b = bbox(as);
    return { areaKm2: 0, centroid: [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] };
  }
  const centroid = [cx / (3 * a), cy / (3 * a)];
  return { areaKm2: Math.abs(a / 2) * kx * ky, centroid };
}

const round = (n, d) => Math.round(n * 10 ** d) / 10 ** d;

export function fingerprint(as) {
  const { areaKm2, centroid } = areaAndCentroid(as);
  const b = bbox(as);
  return {
    id: as._id,
    name: as.name,
    ...(as.icaoCode ? { icaoCode: as.icaoCode } : {}),
    type: as.type,
    icaoClass: as.icaoClass,
    country: countriesOf(as),
    lowerLimit: as.lowerLimit ?? null,
    upperLimit: as.upperLimit ?? null,
    centroid: centroid && centroid.map((v) => round(v, 5)),
    bbox: b && b.map((v) => round(v, 5)),
    areaKm2: round(areaKm2, 3),
    points: outerRing(as).length,
    geomHash: geometryHash(as),
  };
}
