import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseOpenAir, parseCup, parseOpenAirLimit, parseOpenAirCoord, addImport, removeImport, customItems, emptyCustom, splitCsv,
} from '../core/custom.js';
import { writeOpenAir } from '../core/openair.js';
import { writeCup } from '../core/cup.js';
import { airportGroup, describeAirportType } from '../core/airports.js';
import { describeLimit } from '../core/categories.js';

const OPENAIR = `* Vereinsabsprachen
AC D
AY GSEC
AN Segelfluggebiet Pattonville *Kommentar
AL GND
AH 4500ft MSL
AF 123.500
AG Pattonville Segelflug
DP 48:52:00 N 009:10:00 E
DP 48:54:00 N 009:14:00 E
DP 48:50:00 N 009:16:00 E

AC R
AN Kreis Test
AL 1500 ft AGL
AH FL95
V X=48:30:00 N 009:00:00 E
DC 2

AC Q
AN Bogen Test
AL SFC
AH UNL
V X=48:00:00N 008:00:00E
V D=-
DA 5,90,270
DP 48:00:00N 008:00:00E

AC C
AN Kaputt
DP 48:00:00 N 008:00:00 E
`;

test('OpenAir: Koordinaten und Höhen', () => {
  assert.deepEqual(parseOpenAirCoord('48:30:00 N 009:15:00 E'), [9.25, 48.5]);
  assert.deepEqual(parseOpenAirCoord('48:30.0S 009:15.0W'), [-9.25, -48.5]);
  assert.equal(describeLimit(parseOpenAirLimit('GND')), 'GND');
  assert.equal(describeLimit(parseOpenAirLimit('FL 95')), 'FL 95');
  assert.equal(describeLimit(parseOpenAirLimit('4500ft MSL')), '4500 ft MSL');
  assert.equal(describeLimit(parseOpenAirLimit('1500 ft AGL')), '1500 ft AGL');
  assert.equal(describeLimit(parseOpenAirLimit('3500 ALT')), '3500 ft MSL');
  assert.equal(describeLimit(parseOpenAirLimit('1000m')), '1000 m MSL');
  assert.equal(parseOpenAirLimit('irgendwas'), null);
});

test('OpenAir: Blöcke, Kreise, Bögen, Fehler, stabile IDs', () => {
  const { items, errors } = parseOpenAir(OPENAIR, { file: 'verein.txt' });
  assert.equal(items.length, 3);
  assert.equal(errors.length, 1);
  assert.match(errors[0].error, /weniger als 3 Punkte/);
  const [gsec, circle, arc] = items;
  assert.equal(gsec.name, 'Segelfluggebiet Pattonville');
  assert.equal(gsec.type, 21);
  assert.equal(gsec.icaoClass, 3);
  assert.deepEqual(gsec.frequencies, [{ value: '123.500', primary: true, name: 'Pattonville Segelflug' }]);
  assert.equal(gsec.geometry.coordinates[0].length, 4); // geschlossen
  assert.equal(circle.type, 1);
  assert.ok(circle.geometry.coordinates[0].length > 60);
  // Kreis mit 2 NM: alle Punkte ~3,7 km vom Mittelpunkt
  const [lon, lat] = circle.geometry.coordinates[0][18];
  assert.ok(Math.abs((lat - 48.5) * 111.2) < 3.8);
  assert.ok(Math.abs(lon - 9) > 0.04);
  // Bogen gegen den Uhrzeigersinn von 90° nach 270° läuft über Norden
  assert.ok(arc.geometry.coordinates[0].some(([, la]) => la > 48.08));
  assert.equal(arc.type, 2);
  assert.equal(describeLimit(arc.upperLimit), 'FL 999');
  // gleicher Inhalt → gleiche IDs
  assert.deepEqual(parseOpenAir(OPENAIR).items.map((a) => a._id), items.map((a) => a._id));
  // Export übernimmt den Originalblock
  const { text } = writeOpenAir(items);
  assert.match(text, /\* eigene Datei: verein\.txt\nAC D\nAY GSEC\nAN Segelfluggebiet Pattonville\n/);
  assert.match(text, /V X=48:30:00 N 009:00:00 E\nDC 2/);
  assert.match(text, /Davon 3 eigene Luftraeume/);
});

const CUP = `name,code,country,lat,lon,elev,style,rwdir,rwlen,rwwidth,freq,desc
"Feld ""Nord""",FNORD,DE,4852.500N,00910.250E,300.0m,3,90,400.0m,30.0m,,"Mais ab Juli, Strom im Osten"
"Pattonville","EDTQ",DE,4851.867N,00913.083E,275m,5,100,672m,20m,124.610,""
"Kaputt",K,DE,48XX.000N,00910.000E,300m,1,,,,,""
-----Related Tasks-----
"Task",...
`;

test('CUP: Kopfzeile, Anführungszeichen, Außenlandefeld, Aufgaben ignoriert', () => {
  assert.deepEqual(splitCsv('"a,b",c,"d ""e"""'), ['a,b', 'c', 'd "e"']);
  const { items, errors } = parseCup(CUP, { file: 'felder.cup' });
  assert.equal(items.length, 2);
  assert.equal(errors.length, 1);
  const [feld, edtq] = items;
  assert.equal(feld.name, 'Feld "Nord"');
  assert.equal(airportGroup(feld), 'custom');
  assert.equal(describeAirportType(feld), 'Außenlandefeld');
  assert.equal(feld.runways[0].designator, '09/27');
  assert.equal(feld.remarks, 'Mais ab Juli, Strom im Osten');
  assert.ok(Math.abs(feld.geometry.coordinates[1] - 48.875) < 1e-9);
  assert.equal(edtq.icaoCode, 'EDTQ');
  assert.equal(edtq.frequencies[0].value, '124.610');
  const { text } = writeCup(items);
  assert.match(text, /^"Feld 'Nord'","FNORD",DE,4852\.500N,00910\.250E,300\.0m,3,90,400\.0m,30\.0m,,"Mais ab Juli, Strom im Osten"$/m);
  assert.match(text, /^"Pattonville","EDTQ",DE,4851\.867N,00913\.083E,275m,5,100,672m,20m,124\.610,""$/m);
});

test('CUP ohne Kopfzeile (altes 11-Spalten-Format)', () => {
  const { items } = parseCup('"Alt",ALT,DE,4800.000N,00900.000E,500m,1,,,123.450,"x"\n');
  assert.equal(items.length, 1);
  assert.equal(items[0].frequencies[0].value, '123.450');
  assert.equal(items[0].remarks, 'x');
});

test('Importe: gleiche Datei ersetzt, Löschen', () => {
  const a = parseCup(CUP, { file: 'felder.cup' }).items;
  let c = addImport(emptyCustom(), { file: 'felder.cup', kind: 'airport', items: a }).custom;
  const r = addImport(c, { file: 'FELDER.cup', kind: 'airport', items: a.slice(0, 1) });
  assert.equal(r.replaced.items.length, 2);
  c = r.custom;
  assert.equal(c.imports.length, 1);
  assert.equal(customItems(c, 'airport').length, 1);
  assert.equal(customItems(c, 'airspace').length, 0);
  assert.equal(removeImport(c, c.imports[0].id).imports.length, 0);
});

test('Wegpunkt-Kategorien und Hinweise (Außenlandefeld-Katalog)', async () => {
  const { waypointInfo, waypointFacets, categoryLabel } = await import('../core/custom.js');
  const { highlightAirports } = await import('../core/airports.js');
  const cup = `name,code,country,lat,lon,elev,style,rwdir,rwlen,rwwidth,freq,desc
"Aichelberg (Kat B 2023)","AICH0794",DE,4840.008N,00831.116E,800m,3,320,350m,0m,,"Vorsicht! Wiese, Leitung(en), Modellflugplatz mit Zaun!"
"Aichhalden (Kat A 2022)","AICH0735",DE,4838.739N,00832.630E,760m,3,020,0m,0m,,"Feld"
"Admont (Kat A 2022)","ADMO0363",AT,4734.994N,01427.156E,630m,3,090,450m,100m,,"Wiese, Breite 100m, Leitung(en), Keine Zufahrt"
"Burg",BURG,DE,4705.000N,00815.000E,600m,16,,,,,""
`;
  const { items } = parseCup(cup, { file: 'wiesen.cup' });
  assert.deepEqual(waypointInfo(items[0]), { category: 'B', year: 2023, hints: ['Vorsicht!', 'Wiese', 'Leitung(en)', 'Modellflugplatz mit Zaun!'] });
  assert.deepEqual(waypointInfo(items[2]).hints, ['Wiese', 'Leitung(en)', 'Keine Zufahrt']);
  assert.equal(waypointInfo(items[3]).category, null);
  const f = waypointFacets(items);
  assert.deepEqual(f.categories, [['A', 2], ['B', 1], ['–', 1]]);
  assert.deepEqual(f.hints, [['Leitung(en)', 2], ['Wiese', 2]]);
  assert.deepEqual([...highlightAirports(items, { cats: ['B'] })], [0]);
  assert.deepEqual([...highlightAirports(items, { cats: ['A'], hints: ['Leitung(en)'] })], [2]);
  assert.deepEqual([...highlightAirports(items, { cats: ['–'] })], [3]);
  // Kat C und D (streckenflug.at: nur für Notfälle / nicht mehr landbar)
  const cd = parseCup(`name,code,country,lat,lon,elev,style,rwdir,rwlen,rwwidth,freq,desc
"Nothang (Kat C 2019)",NOT1,AT,4700.000N,01400.000E,900m,3,,,,,"Vorsicht! Wiese, Nur für Notfälle"
"Bebaut (Kat D 2024)",BEB1,AT,4701.000N,01401.000E,900m,3,,,,,"Wiese"
`).items;
  assert.deepEqual(waypointFacets([...items, ...cd]).categories, [['A', 2], ['B', 1], ['C', 1], ['D', 1], ['–', 1]]);
  assert.deepEqual([...highlightAirports(cd, { cats: ['C', 'D'] })], [0, 1]);
  assert.equal(categoryLabel('D'), 'Kat D – nicht mehr landbar');
  assert.equal(categoryLabel('B'), 'Kat B – Vorsicht!');
  assert.equal(categoryLabel('X'), 'Kat X');
  assert.equal(categoryLabel('–'), 'Sonstige (ohne Kategorie: Flugplätze, Wendepunkte, Gipfel …)');
  // openAIP-Flugplätze zählen zu Sonstige
  const oa = { _id: 'x', name: 'Pattonville', geometry: { type: 'Point', coordinates: [9, 48] } };
  assert.deepEqual(waypointFacets([...items, oa]).categories.at(-1), ['–', 2]);
  assert.deepEqual([...highlightAirports([...items, oa], { cats: ['–'] })], [3, 4]);
  assert.deepEqual([...highlightAirports([...items, oa], { cats: ['A'] })], [1, 2]);
  assert.deepEqual(waypointFacets(items).styles, [['Außenlandefeld', 3], ['Burg/Schloss', 1]]);
  assert.deepEqual([...highlightAirports([...items, oa], { styles: ['Burg/Schloss'] })], [3]);
  assert.deepEqual([...highlightAirports([...items, oa], { styles: ['Außenlandefeld'], cats: ['B'] })], [0]);
});
