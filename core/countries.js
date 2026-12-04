// Europäische Länder (ISO 3166-1 alpha-2) mit deutschen Namen.
// `standard`: deine übliche Auswahl beim ersten Start.

export const EUROPE = Object.freeze([
  ['AL', 'Albanien'], ['AD', 'Andorra'], ['BE', 'Belgien', true], ['BY', 'Belarus'],
  ['BA', 'Bosnien und Herzegowina'], ['BG', 'Bulgarien'], ['DK', 'Dänemark'], ['DE', 'Deutschland', true],
  ['EE', 'Estland'], ['FI', 'Finnland'], ['FR', 'Frankreich', true], ['GR', 'Griechenland'],
  ['IE', 'Irland'], ['IS', 'Island'], ['IT', 'Italien', true], ['XK', 'Kosovo'],
  ['HR', 'Kroatien'], ['LV', 'Lettland'], ['LI', 'Liechtenstein'], ['LT', 'Litauen'],
  ['LU', 'Luxemburg', true], ['MT', 'Malta'], ['MD', 'Moldau'], ['MC', 'Monaco'],
  ['ME', 'Montenegro'], ['NL', 'Niederlande', true], ['MK', 'Nordmazedonien'], ['NO', 'Norwegen'],
  ['AT', 'Österreich', true], ['PL', 'Polen', true], ['PT', 'Portugal'], ['RO', 'Rumänien'],
  ['RU', 'Russland'], ['SM', 'San Marino'], ['SE', 'Schweden'], ['CH', 'Schweiz', true],
  ['RS', 'Serbien'], ['SK', 'Slowakei'], ['SI', 'Slowenien'], ['ES', 'Spanien'],
  ['CZ', 'Tschechien', true], ['TR', 'Türkei'], ['UA', 'Ukraine'], ['HU', 'Ungarn'],
  ['VA', 'Vatikanstadt'], ['GB', 'Vereinigtes Königreich'], ['CY', 'Zypern'],
].map(([code, name, standard = false]) => Object.freeze({ code, name, standard })));

export const STANDARD_COUNTRIES = Object.freeze(EUROPE.filter((c) => c.standard).map((c) => c.code));

export function countryName(code) {
  if (code === 'EIGEN') return 'Eigene (importiert)';
  return EUROPE.find((c) => c.code === code)?.name ?? code;
}
