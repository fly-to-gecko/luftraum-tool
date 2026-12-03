import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchCountryAirspaces, OpenAipError } from '../core/openaip.js';
import { buildSnapshot, newestUpdate } from '../core/snapshot.js';

function fakeFetch(pages, calls = []) {
  return async (url, init) => {
    calls.push({ url, init });
    const page = Number(new URL(url).searchParams.get('page'));
    const body = pages[page - 1];
    if (body instanceof Error) return { ok: false, status: Number(body.message), headers: new Headers() };
    return { ok: true, status: 200, json: async () => body };
  };
}

test('blättert durch alle Seiten und sendet den Schlüssel im Header', async () => {
  const calls = [];
  const fetchImpl = fakeFetch([
    { totalCount: 3, totalPages: 2, nextPage: 2, items: [{ _id: 'a' }, { _id: 'b' }] },
    { totalCount: 3, totalPages: 2, items: [{ _id: 'c' }] },
  ], calls);
  const r = await fetchCountryAirspaces('DE', { apiKey: 'k', fetchImpl });
  assert.deepEqual(r.items.map((i) => i._id), ['a', 'b', 'c']);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].init.headers['x-openaip-api-key'], 'k');
  assert.ok(!calls[0].url.includes('apiKey'), 'Schlüssel nicht in der URL');
  assert.equal(new URL(calls[0].url).searchParams.get('country'), 'DE');
});

test('wiederholt bei 429, bricht bei 401 ab', async () => {
  let n = 0;
  const fetchImpl = async () => (++n === 1
    ? { ok: false, status: 429, headers: new Headers() }
    : { ok: true, status: 200, json: async () => ({ items: [{ _id: 'x' }] }) });
  const r = await fetchCountryAirspaces('LU', { apiKey: 'k', fetchImpl, retryDelayMs: 1 });
  assert.equal(r.items.length, 1);
  assert.equal(n, 2);

  await assert.rejects(
    fetchCountryAirspaces('LU', { apiKey: 'k', fetchImpl: fakeFetch([new Error('401')]) }),
    (e) => e instanceof OpenAipError && e.status === 401,
  );
  await assert.rejects(fetchCountryAirspaces('LU', {}), OpenAipError);
});

test('Snapshot führt grenzüberschreitende Lufträume über die ID zusammen', () => {
  const shared = { _id: 's', country: ['DE', 'CH'], updatedAt: '2026-01-01T00:00:00Z' };
  const snap = buildSnapshot([
    { country: 'DE', items: [{ _id: 'd', updatedAt: '2026-03-01T00:00:00Z' }, shared] },
    { country: 'CH', items: [{ ...shared, updatedAt: '2026-02-01T00:00:00Z' }] },
  ], { fetchedAt: new Date('2026-12-02T00:00:00Z') });
  assert.equal(snap.airspaces.length, 2);
  assert.equal(snap.airspaces.find((a) => a._id === 's').updatedAt, '2026-02-01T00:00:00Z');
  assert.equal(snap.dataDate, '2026-03-01T00:00:00Z');
  const at = '2026-12-02T00:00:00.000Z';
  assert.deepEqual(snap.countries, { DE: { count: 2, fetchedAt: at }, CH: { count: 1, fetchedAt: at } });
  assert.equal(newestUpdate([]), null);
});
