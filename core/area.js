// Gebiet zum Hervorheben: Kreis (Mittelpunkt + Radius) oder Rechteck, auf der Karte gezogen.
// Ein Luftraum gehört dazu, wenn er das Gebiet berührt (auch nur teilweise), ein Flugplatz/
// Wegpunkt, wenn er darin liegt. Rechnung in einer flachen Näherung um den Gebietsmittelpunkt
// (für Gebiete bis einige hundert km ausreichend genau).

const R_KM = 6371.0088;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/** Entfernung zweier Punkte [lon, lat] in km (Großkreis). */
export function distanceKm([lon1, lat1], [lon2, lat2]) {
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Punkt in Entfernung km und Richtung (Grad, 0 = Nord) von [lon, lat]. */
export function destination([lon, lat], km, bearing) {
  const d = km / R_KM;
  const b = rad(bearing);
  const la1 = rad(lat);
  const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
  const lo2 = rad(lon) + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
  return [deg(lo2), deg(la2)];
}

const round = (x, n = 5) => Math.round(x * 10 ** n) / 10 ** n;

export function circleArea(center, radiusKm) {
  return { type: 'circle', center: [round(center[0]), round(center[1])], radiusKm: Math.max(0.1, Math.round(radiusKm * 10) / 10) };
}

/** Rechteck aus zwei gegenüberliegenden Ecken [lon, lat]. */
export function rectArea(a, b) {
  return {
    type: 'rect',
    west: round(Math.min(a[0], b[0])), east: round(Math.max(a[0], b[0])),
    south: round(Math.min(a[1], b[1])), north: round(Math.max(a[1], b[1])),
  };
}

/** Gespeichertes Gebiet prüfen; ungültig → null. */
export function parseArea(x) {
  if (x?.type === 'circle' && x.center?.length === 2 && x.center.every(Number.isFinite) && x.radiusKm > 0) return x;
  if (x?.type === 'rect' && ['west', 'east', 'south', 'north'].every((k) => Number.isFinite(x[k])) && x.east > x.west && x.north > x.south) return x;
  return null;
}

/** Breite und Höhe eines Rechtecks in km (in der Mitte gemessen). */
export function rectSizeKm(r) {
  const midLat = (r.south + r.north) / 2;
  const midLon = (r.west + r.east) / 2;
  return { width: distanceKm([r.west, midLat], [r.east, midLat]), height: distanceKm([midLon, r.south], [midLon, r.north]) };
}

const km = (x) => `${x.toLocaleString('de-DE', { maximumFractionDigits: x < 10 ? 1 : 0 })} km`;

/** Kurzbeschreibung, z. B. „Kreis, Radius 25 km“ oder „Rechteck 40 × 23 km“. */
export function describeArea(area) {
  if (!area) return '';
  if (area.type === 'circle') return `Kreis, Radius ${km(area.radiusKm)}`;
  const { width, height } = rectSizeKm(area);
  return `Rechteck ${km(width).replace(' km', '')} × ${km(height)}`;
}

/** Umriss als GeoJSON-Polygon (für die Karte). */
export function areaPolygon(area, steps = 120) {
  if (area.type === 'circle') {
    const ring = [];
    for (let i = 0; i <= steps; i++) ring.push(destination(area.center, area.radiusKm, (360 * i) / steps));
    return { type: 'Polygon', coordinates: [ring] };
  }
  const { west: w, east: e, south: s, north: n } = area;
  return { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
}

// ---- Treffer-Test --------------------------------------------------------------

/** Flache Projektion in km um einen Bezugspunkt. */
function projector([lon0, lat0]) {
  const kx = (Math.PI / 180) * R_KM * Math.cos(rad(lat0));
  const ky = (Math.PI / 180) * R_KM;
  return ([lon, lat]) => [(lon - lon0) * kx, (lat - lat0) * ky];
}

function pointInRing([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Kürzester Abstand von Punkt p zur Strecke a–b (alles in km-Koordinaten). */
function segDist([px, py], [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Schneidet die Strecke a–b das achsparallele Rechteck? (Liang-Barsky) */
function segHitsRect([x0, y0], [x1, y1], { west, east, south, north }) {
  let t0 = 0;
  let t1 = 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  for (const [p, q] of [[-dx, x0 - west], [dx, east - x0], [-dy, y0 - south], [dy, north - y0]]) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
  }
  return true;
}

function ringsOf(geometry) {
  if (geometry?.type === 'Polygon') return [geometry.coordinates];
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}

/**
 * Liegt ein Eintrag im Gebiet? Punkte: darin; Flächen: berühren das Gebiet.
 * @param {{ geometry: object }} item
 */
export function inArea(item, area) {
  const g = item?.geometry;
  if (!g || !area) return false;
  if (area.type === 'circle') {
    const proj = projector(area.center);
    const c = [0, 0];
    if (g.type === 'Point') return Math.hypot(...proj(g.coordinates)) <= area.radiusKm;
    for (const poly of ringsOf(g)) {
      const outer = poly[0].map(proj);
      if (pointInRing(c, outer) && !poly.slice(1).some((h) => pointInRing(c, h.map(proj)))) return true;
      for (const ring of poly.map((r) => r.map(proj))) {
        for (let i = 1; i < ring.length; i++) if (segDist(c, ring[i - 1], ring[i]) <= area.radiusKm) return true;
      }
    }
    return false;
  }
  const inRect = ([lon, lat]) => lon >= area.west && lon <= area.east && lat >= area.south && lat <= area.north;
  if (g.type === 'Point') return inRect(g.coordinates);
  for (const poly of ringsOf(g)) {
    const outer = poly[0];
    // Rechteck ganz im Luftraum
    if (pointInRing([(area.west + area.east) / 2, (area.south + area.north) / 2], outer)) return true;
    for (const ring of poly) {
      for (let i = 1; i < ring.length; i++) if (segHitsRect(ring[i - 1], ring[i], area)) return true;
    }
  }
  return false;
}

/** Indizes aller Einträge im Gebiet. */
export function itemsInArea(items, area) {
  const hits = new Set();
  if (!area) return hits;
  items.forEach((a, i) => { if (inArea(a, area)) hits.add(i); });
  return hits;
}
