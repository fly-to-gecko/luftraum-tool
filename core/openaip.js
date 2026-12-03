// Zugriff auf die openAIP Core API. Läuft unverändert im Browser und in Node ≥ 18
// (globales fetch). Der API-Schlüssel wird nur übergeben, nie gespeichert.

export const API_BASE = 'https://api.core.openaip.net/api';
export const PAGE_LIMIT = 1000;

export class OpenAipError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'OpenAipError';
    this.status = status;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Eine Seite holen; bei 429/5xx mit Wartezeit erneut versuchen.
 * @param {string} url
 * @param {{ apiKey: string, fetchImpl?: typeof fetch, retries?: number, retryDelayMs?: number }} opts
 */
async function getJson(url, { apiKey, fetchImpl = globalThis.fetch, retries = 4, retryDelayMs = 2000 }) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetchImpl(url, {
      headers: { 'x-openaip-api-key': apiKey, accept: 'application/json' },
    });
    if (res.ok) return res.json();

    if (res.status === 401 || res.status === 403) {
      throw new OpenAipError('openAIP lehnt den API-Schlüssel ab (fehlt oder ungültig).', res.status);
    }
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= retries) {
      throw new OpenAipError(`openAIP antwortet mit HTTP ${res.status} für ${url.replace(/apiKey=[^&]*/, 'apiKey=…')}`, res.status);
    }
    const retryAfter = Number(res.headers?.get?.('retry-after'));
    await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : retryDelayMs * 2 ** attempt);
  }
}

/**
 * Alle Einträge eines Landes (alle Seiten) von einem Endpunkt.
 * @param {'airspaces'|'airports'} endpoint
 * @param {string} country ISO-3166-1-alpha-2, z. B. "DE"
 * @param {{ apiKey: string, fetchImpl?: typeof fetch, updatedAfter?: string,
 *           pageDelayMs?: number, onProgress?: (info: object) => void }} opts
 */
export async function fetchCountryItems(endpoint, country, opts) {
  if (!opts?.apiKey) throw new OpenAipError('Kein API-Schlüssel angegeben.');
  const items = [];
  let page = 1;
  let totalCount = 0;
  for (;;) {
    const params = new URLSearchParams({ country, page: String(page), limit: String(PAGE_LIMIT) });
    if (opts.updatedAfter) params.set('updatedAfter', opts.updatedAfter);
    const data = await getJson(`${API_BASE}/${endpoint}?${params}`, opts);
    totalCount = data.totalCount ?? totalCount;
    items.push(...(data.items ?? []));
    opts.onProgress?.({ country, endpoint, page, totalPages: data.totalPages, loaded: items.length, totalCount });
    if (!data.nextPage || data.nextPage <= page) break;
    page = data.nextPage;
    if (opts.pageDelayMs) await sleep(opts.pageDelayMs);
  }
  return { country, totalCount, items };
}

/** Alle Lufträume eines Landes. */
export function fetchCountryAirspaces(country, opts) {
  return fetchCountryItems('airspaces', country, opts);
}

/** Alle Flugplätze eines Landes. */
export function fetchCountryAirports(country, opts) {
  return fetchCountryItems('airports', country, opts);
}

/**
 * Schnelle Prüfung, ob sich die Daten eines Landes geändert haben
 * (2 kleine Anfragen statt alles neu zu laden).
 * Geändert = Lufträume mit updatedAt nach `since` ODER andere Gesamtzahl
 * (fängt auch gelöschte Lufträume ab).
 * @returns {Promise<{ country: string, changed: boolean, updated: number, totalCount: number }>}
 */
export async function checkCountry(country, { since, knownCount, endpoint = 'airspaces', ...opts }) {
  if (!opts?.apiKey) throw new OpenAipError('Kein API-Schlüssel angegeben.');
  const base = { country, page: '1', limit: '1', fields: '_id' };
  const total = await getJson(`${API_BASE}/${endpoint}?${new URLSearchParams(base)}`, opts);
  const upd = await getJson(`${API_BASE}/${endpoint}?${new URLSearchParams({ ...base, updatedAfter: since })}`, opts);
  const totalCount = total.totalCount ?? 0;
  const updated = upd.totalCount ?? 0;
  return { country, changed: updated > 0 || totalCount !== knownCount, updated, totalCount };
}
