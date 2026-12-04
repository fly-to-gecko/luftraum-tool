import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { crc32, readZipIndex, entryData, writeZip, concatBytes } from '../core/zip.js';
import { parseCupx, picNames, findPic, addImport, emptyCustom } from '../core/custom.js';
import { writeCupx } from '../core/cup.js';
import { isValidExportName } from '../core/decisions.js';

const enc = (t) => new TextEncoder().encode(t);

test('ZIP: CRC, schreiben, lesen, deflate', async () => {
  assert.equal(crc32(enc('123456789')), 0xcbf43926);
  const big = enc('Bild '.repeat(500));
  const z = writeZip([
    { name: 'a.txt', data: enc('hallo') },
    { name: 'Pics/ü.jpg', raw: deflateRawSync(big), method: 8, crc: crc32(big), size: big.length },
  ]);
  const idx = readZipIndex(z);
  assert.deepEqual(idx.map((e) => e.name), ['a.txt', 'Pics/ü.jpg']);
  assert.equal(new TextDecoder().decode(await entryData(z, idx[0])), 'hallo');
  assert.deepEqual(await entryData(z, idx[1]), big);
});

const POINTS = `name,code,country,lat,lon,elev,style,rwdir,rwlen,rwwidth,freq,desc,userdata,pics
"Aiton (Kat A 2022)","AITO0020",FR,4533.409N,00613.660E,300m,3,100,300m,60m,,"Felder, Leitung(en)",,"1_20_osm.jpg;2_20.jpg"
"Ampus (Kat B 2022)","AMPU0021",FR,4337.077N,00621.056E,640m,3,230,300m,0m,,"Vorsicht! Feld",,"1_21_osm.jpg"
"Ohne Bild (Kat A 2020)","OHNE",FR,4337.000N,00621.000E,640m,3,230,300m,0m,,"Wiese",,
`;

function sampleCupx() {
  const pics = writeZip(['1_20_osm.jpg', '2_20.jpg', '1_21_osm.jpg'].map((n) => ({ name: `Pics/${n}`, data: enc(`JPG ${n}`) })));
  return concatBytes([pics, writeZip([{ name: 'POINTS.CUP', data: enc(POINTS) }])]);
}

test('CUPX: zwei aneinandergehängte Archive lesen, Bilder finden', async () => {
  const bytes = sampleCupx();
  const r = await parseCupx(bytes, { file: 'westalpen.cupx' });
  assert.equal(r.items.length, 3);
  assert.equal(r.pictures, 3);
  assert.deepEqual(picNames(r.items[0]), ['1_20_osm.jpg', '2_20.jpg']);
  assert.deepEqual(picNames(r.items[2]), []);
  assert.equal(new TextDecoder().decode(await entryData(bytes, findPic(r.index, '2_20.JPG'))), 'JPG 2_20.jpg');
  // gleiche IDs wie dieselbe Liste als .cup (ohne Zusatzspalten)
  const { parseCup } = await import('../core/custom.js');
  const plain = parseCup(POINTS.replace(/,userdata,pics/, '').replace(/,,"[^"]*"$/gm, '').replace(/,,$/gm, ''), { file: 'westalpen.cup' });
  assert.deepEqual(plain.items.map((a) => a._id), r.items.map((a) => a._id));
});

test('CUPX schreiben: nur Bilder der enthaltenen Wegpunkte', async () => {
  const bytes = sampleCupx();
  const { items, index } = await parseCupx(bytes, { file: 'w.cupx' });
  const out = writeCupx([items[1], items[2]], () => ({ bytes, index }));
  assert.equal(out.written, 2);
  assert.equal(out.pictures, 1);
  assert.equal(out.missing, 0);
  const again = await parseCupx(out.bytes, { file: 'w.cupx' });
  assert.deepEqual(again.items.map((a) => a._id), [items[1]._id, items[2]._id]);
  assert.deepEqual(again.index.filter((e) => e.name.startsWith('Pics/')).map((e) => e.name), ['Pics/1_21_osm.jpg']);
  assert.equal(new TextDecoder().decode(await entryData(again.bytes ?? out.bytes, findPic(again.index, '1_21_osm.jpg'))), 'JPG 1_21_osm.jpg');
  // ohne Archiv: Bilder fehlen, Punkte bleiben
  const none = writeCupx(items, () => null);
  assert.equal(none.written, 3);
  assert.equal(none.missing, 3);
});

test('CUPX ersetzt gleichnamige CUP beim Import; Dateiname .cupx erlaubt', () => {
  let c = addImport(emptyCustom(), { file: 'westalpen_de.cup', kind: 'airport', items: [] }).custom;
  const r = addImport(c, { file: 'westalpen_de.cupx', kind: 'airport', items: [], archive: 'luftraum-tool/bilder/westalpen_de.cupx' });
  c = r.custom;
  assert.equal(r.replaced.file, 'westalpen_de.cup');
  assert.equal(c.imports.length, 1);
  assert.equal(c.imports[0].archive, 'luftraum-tool/bilder/westalpen_de.cupx');
  assert.ok(isValidExportName('wiesen.cupx', 'airport'));
  assert.ok(isValidExportName('wiesen.cup', 'airport'));
  assert.ok(!isValidExportName('wiesen.cupx', 'airspace'));
});

test('XCSoar-Details-Datei: [CODE] + image=, höchstens 5 Bilder', async () => {
  const { writeWaypointDetails } = await import('../core/cup.js');
  const bytes = sampleCupx();
  const { items, index } = await parseCupx(bytes, { file: 'w.cupx' });
  const r = writeWaypointDetails(items, () => ({ bytes, index }), 'waypoints/wiesen-bilder');
  assert.equal(r.text, '[AITO0020]\nimage=waypoints/wiesen-bilder/1_20_osm.jpg\nimage=waypoints/wiesen-bilder/2_20.jpg\n\n'
    + '[AMPU0021]\nimage=waypoints/wiesen-bilder/1_21_osm.jpg\n');
  assert.equal(r.waypoints, 2);
  assert.deepEqual(r.pictures.map((p) => p.file), ['1_20_osm.jpg', '2_20.jpg', '1_21_osm.jpg']);
  const many = { ...items[0], custom: { ...items[0].custom, cup: { ...items[0].custom.cup, pics: Array(7).fill('2_20.jpg').join(';') } } };
  assert.equal(writeWaypointDetails([many], () => ({ bytes, index }), 'p').text.split('image=').length - 1, 5);
  assert.equal(writeWaypointDetails(items, () => null, 'p').missing, 3);
});
