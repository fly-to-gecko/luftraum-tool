// openAIP-Aufzählungen (Core API 1.1) und ihre Abbildung auf OpenAir v2 für XCSoar.
// Quelle: https://api.core.openaip.net/api/system/specs/v1/schema.json

/** openAIP `type` → Bezeichnung und OpenAir-`AY`-Wert, den XCSoar 7.45 versteht. */
export const AIRSPACE_TYPES = Object.freeze({
  0: { name: 'Other', ay: 'UNC' },
  1: { name: 'Restricted', ay: 'R' },
  2: { name: 'Danger', ay: 'Q' },
  3: { name: 'Prohibited', ay: 'P' },
  4: { name: 'CTR', ay: 'CTR' },
  5: { name: 'TMZ', ay: 'TMZ' },
  6: { name: 'RMZ', ay: 'RMZ' },
  7: { name: 'TMA', ay: 'TMA' },
  8: { name: 'TRA', ay: 'TRA' },
  9: { name: 'TSA', ay: 'TSA' },
  10: { name: 'FIR', ay: 'FIR' },
  11: { name: 'UIR', ay: 'UIR' },
  12: { name: 'ADIZ', ay: 'ADIZ' },
  13: { name: 'ATZ', ay: 'ATZ' },
  14: { name: 'MATZ', ay: 'MATZ' },
  15: { name: 'Airway', ay: 'AWY' },
  16: { name: 'MTR', ay: 'MTR' },
  17: { name: 'Alert Area', ay: 'ALERT' },
  18: { name: 'Warning Area', ay: 'WARNING' },
  19: { name: 'Protected Area', ay: 'PROTECTED' },
  20: { name: 'HTZ', ay: 'HTZ' },
  21: { name: 'Gliding Sector', ay: 'GSEC' },
  22: { name: 'Transponder Setting', ay: 'TRP' },
  23: { name: 'TIZ', ay: 'TIZ' },
  24: { name: 'TIA', ay: 'TIA' },
  25: { name: 'MTA', ay: 'MTA' },
  26: { name: 'CTA', ay: 'CTA' },
  27: { name: 'ACC Sector', ay: 'ACCSEC' },
  28: { name: 'Aerial Sporting/Recreational', ay: 'ASRA' },
  29: { name: 'Low Overflight Restriction', ay: 'OFR' },
  30: { name: 'Military Route', ay: 'MRT' },
  // „TSA/TRA Feeding Route“. Bewusst NICHT als TFR ausgegeben: Die Klasse TFR
  // ist in XCSoar für die DABS-/Militär-Dateien reserviert (eigene Farbe).
  31: { name: 'TSA/TRA Feeding Route', ay: 'TRA' },
  32: { name: 'VFR Sector', ay: 'VFRSEC' },
  33: { name: 'FIS Sector', ay: 'FIS' },
  34: { name: 'LTA', ay: 'LTA' },
  35: { name: 'UTA', ay: 'UTA' },
  36: { name: 'Military CTR', ay: 'CTR' },
});

/** openAIP `icaoClass` → OpenAir-`AC`-Wert. */
export const ICAO_CLASSES = Object.freeze({
  0: 'A', 1: 'B', 2: 'C', 3: 'D', 4: 'E', 5: 'F', 6: 'G', 8: 'UNC',
});

export const UNIT = Object.freeze({ METER: 0, FEET: 1, FLIGHT_LEVEL: 6 });
export const DATUM = Object.freeze({ GND: 0, MSL: 1, STD: 2 });

export const TYPE_CTR = 4;
export const TYPE_MCTR = 36;

export function typeInfo(type) {
  return AIRSPACE_TYPES[type] ?? { name: `Typ ${type}`, ay: 'UNC' };
}

export function classLetter(icaoClass) {
  return ICAO_CLASSES[icaoClass] ?? 'UNC';
}
