// Minimaler ZIP-Leser/-Schreiber für SeeYou-CUPX-Dateien.
// Eine CUPX-Datei sind zwei aneinandergehängte ZIP-Archive: zuerst die Bilder (Pics/…),
// dann POINTS.CUP. Gelesen wird über alle Endsätze (EOCD), damit beide Archive gefunden werden.
// Entpacken: Methode 0 (gespeichert) und 8 (deflate, über DecompressionStream).
// Schreiben: nur „gespeichert“ oder bereits gepackte Rohdaten aus einem gelesenen Archiv.

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_END = 0x06054b50;

let CRC_TABLE = null;
export function crc32(bytes) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/**
 * Inhaltsverzeichnis aller (auch aneinandergehängter) Archive.
 * @param {Uint8Array} bytes
 * @returns {{ name: string, method: number, crc: number, compSize: number, size: number, offset: number }[]}
 *   offset: Beginn der gepackten Daten in bytes
 */
export function readZipIndex(bytes) {
  const dv = view(bytes);
  const entries = [];
  const seen = new Set();
  for (let e = bytes.length - 22; e >= 0; e--) {
    if (dv.getUint32(e, true) !== SIG_END) continue;
    const count = dv.getUint16(e + 10, true);
    const cdSize = dv.getUint32(e + 12, true);
    const cdOffset = dv.getUint32(e + 16, true);
    const start = e - cdSize - cdOffset; // Beginn dieses Archivs in der Datei
    if (start < 0 || dv.getUint32(start + cdOffset, true) !== SIG_CENTRAL && count) continue;
    let p = start + cdOffset;
    const found = [];
    let ok = true;
    for (let i = 0; i < count; i++) {
      if (p + 46 > bytes.length || dv.getUint32(p, true) !== SIG_CENTRAL) { ok = false; break; }
      const flags = dv.getUint16(p + 8, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const local = start + dv.getUint32(p + 42, true);
      const raw = bytes.subarray(p + 46, p + 46 + nameLen);
      const name = new TextDecoder(flags & 0x800 ? 'utf-8' : 'latin1').decode(raw);
      if (local + 30 > bytes.length || dv.getUint32(local, true) !== SIG_LOCAL) { ok = false; break; }
      const offset = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true);
      found.push({
        name, method: dv.getUint16(p + 10, true), crc: dv.getUint32(p + 16, true),
        compSize: dv.getUint32(p + 20, true), size: dv.getUint32(p + 24, true), offset,
      });
      p += 46 + nameLen + extraLen + commentLen;
    }
    if (!ok) continue;
    for (const f of found) {
      if (seen.has(f.offset)) continue;
      seen.add(f.offset);
      entries.push(f);
    }
    e = start; // davor kann ein weiteres Archiv liegen
  }
  return entries.sort((a, b) => a.offset - b.offset);
}

/** Gepackte Rohdaten eines Eintrags. */
export function entryRaw(bytes, e) {
  return bytes.subarray(e.offset, e.offset + e.compSize);
}

/** Entpackter Inhalt eines Eintrags. @returns {Promise<Uint8Array>} */
export async function entryData(bytes, e) {
  const raw = entryRaw(bytes, e);
  if (e.method === 0) return raw;
  if (e.method !== 8) throw new Error(`ZIP-Methode ${e.method} wird nicht unterstützt (${e.name})`);
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * ZIP-Archiv schreiben.
 * @param {({ name: string, data: Uint8Array } | { name: string, raw: Uint8Array, method: number, crc: number, size: number })[]} files
 *   data: wird ungepackt gespeichert; raw: bereits gepackte Daten (aus readZipIndex) unverändert übernehmen
 * @returns {Uint8Array}
 */
export function writeZip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let pos = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const body = f.raw ?? f.data;
    const method = f.raw ? f.method : 0;
    const crc = f.raw ? f.crc : crc32(f.data);
    const size = f.raw ? f.size : f.data.length;
    const head = new Uint8Array(30 + name.length);
    const h = view(head);
    h.setUint32(0, SIG_LOCAL, true);
    h.setUint16(4, 20, true);
    h.setUint16(6, 0x800, true); // Namen in UTF-8
    h.setUint16(8, method, true);
    h.setUint16(12, 0x21, true); // Datum 1980-01-01
    h.setUint32(14, crc, true);
    h.setUint32(18, body.length, true);
    h.setUint32(22, size, true);
    h.setUint16(26, name.length, true);
    head.set(name, 30);
    const cd = new Uint8Array(46 + name.length);
    const c = view(cd);
    c.setUint32(0, SIG_CENTRAL, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint16(8, 0x800, true);
    c.setUint16(10, method, true);
    c.setUint16(14, 0x21, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, body.length, true);
    c.setUint32(24, size, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, pos, true);
    cd.set(name, 46);
    parts.push(head, body);
    central.push(cd);
    pos += head.length + body.length;
  }
  const cdSize = central.reduce((n, x) => n + x.length, 0);
  const end = new Uint8Array(22);
  const d = view(end);
  d.setUint32(0, SIG_END, true);
  d.setUint16(8, files.length, true);
  d.setUint16(10, files.length, true);
  d.setUint32(12, cdSize, true);
  d.setUint32(16, pos, true);
  return concatBytes([...parts, ...central, end]);
}

export function concatBytes(list) {
  const out = new Uint8Array(list.reduce((n, x) => n + x.length, 0));
  let p = 0;
  for (const x of list) {
    out.set(x, p);
    p += x.length;
  }
  return out;
}
