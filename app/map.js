// Kartendarstellung mit MapLibre GL. Kennt nur Lufträume, Zustände und Klicks –
// keine Speicher- oder Entscheidungslogik.

import * as maplibregl from '../vendor/maplibre-gl-6.20.0/maplibre-gl.mjs';
import { colorCategory, CATEGORY_STYLE } from '../core/categories.js';
import { bbox } from '../core/fingerprint.js';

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
};

const AIP_ATTR = 'Lufträume © <a href="https://www.openaip.net" target="_blank">openAIP</a> (CC BY-NC 4.0)';

const colorExpr = ['match', ['get', 'cat'],
  ...Object.entries(CATEGORY_STYLE).flatMap(([k, v]) => [k, v.color]),
  CATEGORY_STYLE.other.color];

export class AirspaceMap {
  /**
   * @param {HTMLElement} container
   * @param {{ basemap?: 'topo'|'street', onClick?: (indices: number[], lngLat: object) => void }} opts
   */
  constructor(container, opts = {}) {
    this.onClick = opts.onClick ?? (() => {});
    this.selected = null;
    this.highlight = null;
    this.ready = new Promise((resolve) => { this._resolveReady = resolve; });

    const sources = { airspaces: { type: 'geojson', data: empty(), attribution: AIP_ATTR } };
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
      const layers = ['as-fill', 'as-removed-fill'].filter((l) => this.map.getLayoutProperty(l, 'visibility') !== 'none');
      const hits = this.map.queryRenderedFeatures(e.point, { layers });
      this.onClick([...new Set(hits.map((f) => f.id))], e.lngLat);
    });
    this.map.on('mousemove', 'as-fill', () => { this.map.getCanvas().style.cursor = 'pointer'; });
    this.map.on('mouseleave', 'as-fill', () => { this.map.getCanvas().style.cursor = ''; });
  }

  setBasemap(key) {
    for (const k of Object.keys(BASEMAPS)) {
      this.map.setLayoutProperty(`bm-${k}`, 'visibility', k === key ? 'visible' : 'none');
    }
  }

  showRemoved(show) {
    for (const l of ['as-removed-fill', 'as-removed-line']) {
      this.map.setLayoutProperty(l, 'visibility', show ? 'visible' : 'none');
    }
  }

  /** Alle Lufträume setzen; Feature-ID = Index im Array. */
  async setAirspaces(airspaces, removedIds) {
    await this.ready;
    this.airspaces = airspaces;
    const features = [];
    airspaces.forEach((a, i) => {
      if (a.geometry?.type !== 'Polygon') return;
      features.push({
        type: 'Feature', id: i, geometry: a.geometry,
        properties: { cat: colorCategory(a), removed: removedIds.has(a._id) },
      });
    });
    this.map.getSource('airspaces').setData({ type: 'FeatureCollection', features });
    this.selected = null;
    this.highlight = null;
  }

  /** Nur den Entfernt-Status eines Luftraums ändern (ohne alles neu zu laden). */
  setRemoved(index, removed) {
    const a = this.airspaces[index];
    this.map.getSource('airspaces').updateData({
      update: [{ id: index, addOrUpdateProperties: [{ key: 'removed', value: removed }] }],
    });
    return a;
  }

  select(index) {
    if (this.selected !== null) this.map.setFeatureState({ source: 'airspaces', id: this.selected }, { sel: false });
    this.selected = index;
    if (index !== null) this.map.setFeatureState({ source: 'airspaces', id: index }, { sel: true });
  }

  /** @param {Set<number>|null} hits null = keine Hervorhebung */
  setHighlight(hits) {
    const src = { source: 'airspaces' };
    this.map.removeFeatureState(src);
    if (this.selected !== null) this.map.setFeatureState({ ...src, id: this.selected }, { sel: true });
    this.highlight = hits;
    if (!hits || !this.airspaces) return;
    this.airspaces.forEach((_, i) => {
      this.map.setFeatureState({ ...src, id: i }, hits.has(i) ? { hl: true } : { dim: true });
    });
  }

  zoomTo(index) {
    const b = bbox(this.airspaces[index]);
    if (b) this.map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 80, maxZoom: 11, duration: 600 });
  }

  zoomToAll() {
    let b = null;
    for (const a of this.airspaces ?? []) {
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
