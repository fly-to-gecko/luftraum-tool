// Kartendarstellung mit MapLibre GL. Kennt Lufträume (Flächen) und Flugplätze
// (Punkte), Zustände und Klicks – keine Speicher- oder Entscheidungslogik.
// Die index-basierten Methoden (select, setRemoved, setHighlight, zoomTo …)
// wirken auf die gerade aktive Art (setKind: 'airspace' | 'airport').

import * as maplibregl from '../vendor/maplibre-gl-6.20.0/maplibre-gl.mjs';
import { colorCategory, CATEGORY_STYLE } from '../core/categories.js';
import { bbox } from '../core/fingerprint.js';
import { airportGroup, AIRPORT_GROUPS } from '../core/airports.js';

const OSM_ATTR = '© <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>-Mitwirkende';

const BASEMAPS = {
  topo: {
    tiles: ['a', 'b', 'c'].map((s) => `https://${s}.tile.opentopomap.org/{z}/{x}/{y}.png`),
    maxzoom: 17,
    attribution: `${OSM_ATTR}, SRTM | Darstellung © <a href="https://opentopomap.org" target="_blank">OpenTopoMap</a> (CC-BY-SA)`,
  },
  street: {
    tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'],
    maxzoom: 19,
    attribution: OSM_ATTR,
  },
  // Esri World Imagery: Luftbilder/Satellit, Kachelreihenfolge z/y/x
  sat: {
    tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
    maxzoom: 18,
    attribution: 'Satellit © <a href="https://www.esri.com" target="_blank">Esri</a> – Maxar, Earthstar Geographics, GIS User Community',
  },
};

const AIP_ATTR = 'Lufträume © <a href="https://www.openaip.net" target="_blank">openAIP</a> (CC BY-NC 4.0)';

const colorExpr = ['match', ['get', 'cat'],
  ...Object.entries(CATEGORY_STYLE).flatMap(([k, v]) => [k, v.color]),
  CATEGORY_STYLE.other.color];
const apColorExpr = ['match', ['get', 'cat'],
  ...Object.entries(AIRPORT_GROUPS).flatMap(([k, v]) => [k, v.color]),
  '#555'];

const SOURCE = { airspace: 'airspaces', airport: 'airports' };
const CLICK_LAYERS = { airspace: ['as-fill', 'as-removed-fill'], airport: ['ap-circle', 'ap-removed'] };
const REMOVED_LAYERS = { airspace: ['as-removed-fill', 'as-removed-line'], airport: ['ap-removed'] };

export class AirspaceMap {
  /**
   * @param {HTMLElement} container
   * @param {{ basemap?: 'topo'|'street', onClick?: (indices: number[], lngLat: object) => void }} opts
   */
  constructor(container, opts = {}) {
    this.onClick = opts.onClick ?? (() => {});
    this.kind = 'airspace';
    this.items = { airspace: [], airport: [] };
    this.selected = null;
    this.highlight = null;
    this.ready = new Promise((resolve) => { this._resolveReady = resolve; });

    const sources = {
      airspaces: { type: 'geojson', data: empty(), attribution: AIP_ATTR },
      airports: { type: 'geojson', data: empty(), attribution: AIP_ATTR },
    };
    const layers = [];
    for (const [key, b] of Object.entries(BASEMAPS)) {
      sources[`bm-${key}`] = { type: 'raster', tiles: b.tiles, tileSize: 256, maxzoom: b.maxzoom, attribution: b.attribution };
      layers.push({ id: `bm-${key}`, type: 'raster', source: `bm-${key}`,
        layout: { visibility: key === (opts.basemap ?? 'topo') ? 'visible' : 'none' } });
    }

    const state = (name) => ['boolean', ['feature-state', name], false];
    layers.push(
      {
        id: 'as-fill', type: 'fill', source: 'airspaces', filter: ['!', ['get', 'removed']],
        paint: {
          'fill-color': colorExpr,
          'fill-opacity': ['case', state('sel'), 0.35, state('dim'), 0.02, state('hl'), 0.3, 0.1],
        },
      },
      {
        id: 'as-line', type: 'line', source: 'airspaces', filter: ['!', ['get', 'removed']],
        paint: {
          'line-color': colorExpr,
          'line-width': ['case', state('sel'), 4, state('hl'), 2.5, 1.2],
          'line-opacity': ['case', state('dim'), 0.15, 0.9],
        },
      },
      {
        id: 'as-removed-fill', type: 'fill', source: 'airspaces', filter: ['get', 'removed'],
        layout: { visibility: 'none' },
        paint: {
          'fill-color': ['case', state('hl'), '#b3261e', '#555'],
          'fill-opacity': ['case', state('sel'), 0.35, state('hl'), 0.22, state('dim'), 0.01, 0.04],
        },
      },
      {
        id: 'as-removed-line', type: 'line', source: 'airspaces', filter: ['get', 'removed'],
        layout: { visibility: 'none' },
        paint: {
          'line-color': ['case', state('hl'), '#b3261e', '#444'],
          'line-width': ['case', state('sel'), 3, state('hl'), 2, 1.2],
          'line-opacity': ['case', state('dim'), 0.2, 0.9],
          'line-dasharray': [2, 2],
        },
      },
      {
        id: 'ap-circle', type: 'circle', source: 'airports', filter: ['!', ['get', 'removed']],
        layout: { visibility: 'none' },
        paint: {
          'circle-color': apColorExpr,
          'circle-radius': ['interpolate', ['linear'], ['zoom'],
            5, ['case', state('sel'), 7, state('hl'), 4.5, 3],
            10, ['case', state('sel'), 11, state('hl'), 8, 6]],
          'circle-opacity': ['case', state('dim'), 0.15, 0.95],
          'circle-stroke-color': ['case', state('sel'), '#000', '#fff'],
          'circle-stroke-width': ['case', state('sel'), 2.5, 1],
          'circle-stroke-opacity': ['case', state('dim'), 0.2, 1],
        },
      },
      {
        id: 'ap-removed', type: 'circle', source: 'airports', filter: ['get', 'removed'],
        layout: { visibility: 'none' },
        paint: {
          'circle-color': 'rgba(255,255,255,0.4)',
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3.5, 10, 7],
          'circle-stroke-color': ['case', state('hl'), '#b3261e', '#555'],
          'circle-stroke-width': ['case', state('sel'), 3, state('hl'), 2.5, 1.5],
          'circle-stroke-opacity': ['case', state('dim'), 0.2, 1],
        },
      },
    );

    this.map = new maplibregl.Map({
      container,
      style: { version: 8, sources, layers },
      center: [9.5, 47.5],
      zoom: 5.5,
      attributionControl: { compact: false },
      dragRotate: false,
    });
    this.map.touchZoomRotate.disableRotation();
    this.map.addControl(new maplibregl.NavigationControl({ showCompass: false }));
    this.map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }));
    // Nicht auf 'load' warten: das kommt erst, wenn alle Kacheln da sind.
    // Für eigene Quellen reicht der geladene Stil.
    this.map.once('style.load', () => this._resolveReady());
    this.map.once('load', () => this._resolveReady());
    this.map.on('click', (e) => {
      const layers = CLICK_LAYERS[this.kind].filter((l) => this.map.getLayoutProperty(l, 'visibility') !== 'none');
      // Punkte sind klein: um den Klick herum ein paar Pixel Spielraum
      const pad = this.kind === 'airport' ? 6 : 0;
      const box = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]];
      const hits = this.map.queryRenderedFeatures(pad ? box : e.point, { layers });
      this.onClick([...new Set(hits.map((f) => f.id))], e.lngLat);
    });
    for (const l of ['as-fill', 'ap-circle']) {
      this.map.on('mousemove', l, () => { if (CLICK_LAYERS[this.kind].includes(l)) this.map.getCanvas().style.cursor = 'pointer'; });
      this.map.on('mouseleave', l, () => { this.map.getCanvas().style.cursor = ''; });
    }
  }

  get airspaces() {
    return this.items.airspace;
  }

  /**
   * Aktive Art umschalten. Bei Flugplätzen treten die Lufträume blass in den
   * Hintergrund und sind nicht anklickbar.
   */
  async setKind(kind) {
    await this.ready;
    if (this.kind !== kind) {
      this.select(null);
      this.closePopup();
    }
    this.kind = kind;
    const ap = kind === 'airport';
    const m = this.map;
    m.setLayoutProperty('ap-circle', 'visibility', ap ? 'visible' : 'none');
    if (!ap) m.setLayoutProperty('ap-removed', 'visibility', 'none');
    if (ap) {
      for (const l of REMOVED_LAYERS.airspace) m.setLayoutProperty(l, 'visibility', 'none');
      this._asPaint ??= {
        fill: m.getPaintProperty('as-fill', 'fill-opacity'),
        line: m.getPaintProperty('as-line', 'line-opacity'),
      };
      m.setPaintProperty('as-fill', 'fill-opacity', 0.04);
      m.setPaintProperty('as-line', 'line-opacity', 0.3);
    } else if (this._asPaint) {
      m.setPaintProperty('as-fill', 'fill-opacity', this._asPaint.fill);
      m.setPaintProperty('as-line', 'line-opacity', this._asPaint.line);
    }
  }

  setBasemap(key) {
    for (const k of Object.keys(BASEMAPS)) {
      this.map.setLayoutProperty(`bm-${k}`, 'visibility', k === key ? 'visible' : 'none');
    }
  }

  showRemoved(show) {
    for (const l of REMOVED_LAYERS[this.kind]) {
      this.map.setLayoutProperty(l, 'visibility', show ? 'visible' : 'none');
    }
  }

  /** Alle Lufträume setzen; Feature-ID = Index im Array. */
  async setAirspaces(airspaces, removedIds) {
    await this.ready;
    this.items.airspace = airspaces;
    const features = [];
    airspaces.forEach((a, i) => {
      if (a.geometry?.type !== 'Polygon') return;
      features.push({
        type: 'Feature', id: i, geometry: a.geometry,
        properties: { cat: colorCategory(a), removed: removedIds.has(a._id) },
      });
    });
    this.map.getSource('airspaces').setData({ type: 'FeatureCollection', features });
    if (this.kind === 'airspace') { this.selected = null; this.highlight = null; }
  }

  /** Alle Flugplätze setzen; Feature-ID = Index im Array. */
  async setAirports(airports, removedIds) {
    await this.ready;
    this.items.airport = airports;
    const features = [];
    airports.forEach((a, i) => {
      if (a.geometry?.type !== 'Point') return;
      features.push({
        type: 'Feature', id: i, geometry: a.geometry,
        properties: { cat: airportGroup(a), removed: removedIds.has(a._id) },
      });
    });
    this.map.getSource('airports').setData({ type: 'FeatureCollection', features });
    if (this.kind === 'airport') { this.selected = null; this.highlight = null; }
  }

  /** Nur den Entfernt-Status ändern (ohne alles neu zu laden). */
  setRemoved(index, removed) {
    this.map.getSource(SOURCE[this.kind]).updateData({
      update: [{ id: index, addOrUpdateProperties: [{ key: 'removed', value: removed }] }],
    });
    return this.items[this.kind][index];
  }

  select(index) {
    const source = SOURCE[this.kind];
    if (this.selected !== null) this.map.setFeatureState({ source, id: this.selected }, { sel: false });
    this.selected = index;
    if (index !== null) this.map.setFeatureState({ source, id: index }, { sel: true });
  }

  /** @param {Set<number>|null} hits null = keine Hervorhebung (wirkt auf die aktive Art) */
  setHighlight(hits) {
    const src = { source: SOURCE[this.kind] };
    // Hervorhebung der jeweils anderen Art zurücksetzen
    this.map.removeFeatureState({ source: SOURCE[this.kind === 'airport' ? 'airspace' : 'airport'] });
    this.map.removeFeatureState(src);
    if (this.selected !== null) this.map.setFeatureState({ ...src, id: this.selected }, { sel: true });
    this.highlight = hits;
    const items = this.items[this.kind];
    if (!hits || !items) return;
    items.forEach((_, i) => {
      this.map.setFeatureState({ ...src, id: i }, hits.has(i) ? { hl: true } : { dim: true });
    });
  }

  zoomTo(index) {
    const b = bbox(this.items[this.kind][index]);
    if (!b) return;
    if (b[0] === b[2] && b[1] === b[3]) this.map.flyTo({ center: [b[0], b[1]], zoom: Math.max(this.map.getZoom(), 11), duration: 600 });
    else this.map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 80, maxZoom: 11, duration: 600 });
  }

  zoomToAll() {
    let b = null;
    for (const a of this.items.airspace ?? []) {
      const x = bbox(a);
      if (!x) continue;
      b = b ? [Math.min(b[0], x[0]), Math.min(b[1], x[1]), Math.max(b[2], x[2]), Math.max(b[3], x[3])] : x;
    }
    if (b) this.map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 30, duration: 0 });
  }

  popup(lngLat, element) {
    this.closePopup();
    this._popup = new maplibregl.Popup({ maxWidth: '340px', closeOnClick: false })
      .setLngLat(lngLat).setDOMContent(element).addTo(this.map);
    this._popup.on('close', () => { if (this._popupCloseHandler) this._popupCloseHandler(); });
    return this._popup;
  }

  onPopupClose(fn) {
    this._popupCloseHandler = fn;
  }

  closePopup() {
    if (this._popup) {
      const p = this._popup;
      this._popup = null;
      p.remove();
    }
  }
}

function empty() {
  return { type: 'FeatureCollection', features: [] };
}
