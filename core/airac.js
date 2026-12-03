// AIRAC-Zyklen offline berechnen. Jeder Zyklus dauert 28 Tage; Bezugspunkt:
// AIRAC 2001 trat am 2020-01-02 (00:00 UTC) in Kraft.

const DAY_MS = 86_400_000;
const CYCLE_MS = 28 * DAY_MS;
const EPOCH = Date.UTC(2020, 0, 2);

function toMs(date) {
  const ms = date instanceof Date ? date.getTime() : new Date(date).getTime();
  if (Number.isNaN(ms)) throw new TypeError(`Ungültiges Datum: ${date}`);
  return ms;
}

/**
 * Liefert den zum Zeitpunkt gültigen AIRAC-Zyklus.
 * @returns {{ id: string, effective: Date, nextEffective: Date }}
 *   id z. B. "2613" (Jahr zweistellig + laufende Nummer im Jahr)
 */
export function airacCycle(date = new Date()) {
  const n = Math.floor((toMs(date) - EPOCH) / CYCLE_MS);
  const effective = EPOCH + n * CYCLE_MS;
  const year = new Date(effective).getUTCFullYear();
  const yearStart = Date.UTC(year, 0, 1);
  const firstInYear = EPOCH + Math.ceil((yearStart - EPOCH) / CYCLE_MS) * CYCLE_MS;
  const number = Math.round((effective - firstInYear) / CYCLE_MS) + 1;
  return {
    id: String(year % 100).padStart(2, '0') + String(number).padStart(2, '0'),
    effective: new Date(effective),
    nextEffective: new Date(effective + CYCLE_MS),
  };
}

/** Wie viele AIRAC-Zyklen haben zwischen `since` und `now` begonnen? */
export function cyclesStartedSince(since, now = new Date()) {
  const a = Math.floor((toMs(since) - EPOCH) / CYCLE_MS);
  const b = Math.floor((toMs(now) - EPOCH) / CYCLE_MS);
  return Math.max(0, b - a);
}
