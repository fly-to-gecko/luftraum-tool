import { test } from 'node:test';
import assert from 'node:assert/strict';
import { airacCycle, cyclesStartedSince } from '../core/airac.js';

test('bekannte Zyklen', () => {
  assert.equal(airacCycle('2020-01-02T00:00:00Z').id, '2001');
  assert.equal(airacCycle('2024-01-25T00:00:00Z').id, '2401');
  assert.equal(airacCycle('2025-01-23T00:00:00Z').id, '2501');
  assert.equal(airacCycle('2026-01-22T00:00:00Z').id, '2601');
  // Tag vor dem Wechsel gehört noch zum alten Zyklus
  assert.equal(airacCycle('2026-01-21T23:59:59Z').id, '2513');
});

test('Gültigkeitsdaten', () => {
  const c = airacCycle('2026-12-02T12:00:00Z');
  assert.equal(c.effective.toISOString().slice(0, 10), '2026-11-26');
  assert.equal(c.nextEffective.toISOString().slice(0, 10), '2026-12-24');
  assert.equal(c.id, '2612');
});

test('Zyklen seit Datenstand', () => {
  assert.equal(cyclesStartedSince('2026-11-26T00:00:00Z', '2026-12-02T00:00:00Z'), 0);
  assert.equal(cyclesStartedSince('2026-11-25T00:00:00Z', '2026-12-02T00:00:00Z'), 1);
  assert.equal(cyclesStartedSince('2026-05-14T00:00:00Z', '2026-12-02T00:00:00Z'), 7);
});
