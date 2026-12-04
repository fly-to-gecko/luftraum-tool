// Bilder für das Handbuch (handbuch/bilder/) aus dem laufenden Programm erzeugen.
//
// Voraussetzungen:
//   - lokaler Server im Projektordner:  python3 -m http.server 8173 --bind 127.0.0.1
//   - ein openAIP-Snapshot in data/ (wird von git ignoriert), z. B. mit den Ländern LU und CH
//   - google-chrome (headless)
// Aufruf:  node tools/handbuch-bilder.mjs data/<snapshot>.json
//
// Das Skript arbeitet in einem frischen Chrome-Profil mit einem Ordner im Browser-Speicher (OPFS)
// statt eines echten XCSoar-Ordners; echte Dateien werden nicht angefasst. Die eigenen Wegpunkte
// und ihre Bilder sind erfunden (Beispieldaten), damit keine fremden Kataloge im Handbuch landen.

import { spawn } from 'node:child_process';
import { writeFile, mkdtemp, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const snapshot = process.argv[2];
if (!snapshot) {
  console.error('Aufruf: node tools/handbuch-bilder.mjs data/<snapshot>.json');
  process.exit(1);
}
const BASE = 'http://localhost:8173/';
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'handbuch', 'bilder');
const W = 1400;
const H = 1000;
await mkdir(OUT, { recursive: true });

const profile = await mkdtemp(path.join(tmpdir(), 'lt-handbuch-'));
const port = 9334;
const chrome = spawn('google-chrome', [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader', `--window-size=${W},${H}`,
  '--no-first-run', '--no-default-browser-check', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 50 && !ws; i++) {
  try {
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
  } catch { /* Chrome startet noch */ }
  await sleep(200);
}
if (ws.readyState !== WebSocket.OPEN) await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const pending = new Map();
const problems = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });

async function ev(expr, wait = 300) {
  if (process.env.DEBUG) console.log('ev', expr.trim().slice(0, 70).replace(/\s+/g, ' '));
  const r = await send('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(`${expr.slice(0, 80)} … → ${r.result.exceptionDetails.exception?.description}`);
  await sleep(wait);
  return r.result?.result?.value;
}
async function nav(url, wait = 6000) {
  await send('Page.navigate', { url });
  await sleep(wait);
}
async function drag(x0, y0, x1, y1, wait = 1500) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0, y: y0 });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x0, y: y0, button: 'left', clickCount: 1 });
  for (let k = 1; k <= 8; k++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x0 + ((x1 - x0) * k) / 8, y: y0 + ((y1 - y0) * k) / 8, button: 'left', buttons: 1 });
    await sleep(50);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x1, y: y1, button: 'left', clickCount: 1 });
  await sleep(wait);
}
async function click(x, y, wait = 1500) {
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
  await sleep(wait);
}

/**
 * Bild speichern. sel: CSS-Selektor des Ausschnitts (sonst ganzes Fenster); pad: Rand in px;
 * marks: [[selector, Nummer, dx, dy]] nummerierte Markierungen für die Bildlegende.
 */
async function shot(name, { sel = null, pad = 6, marks = [], scroll = true, maxH = H } = {}) {
  const clip = await ev(`
    ${scroll && sel ? `document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ block: 'start' });` : ''}
    for (const [s, n, dx = 0, dy = 0] of ${JSON.stringify(marks)}) {
      const el = document.querySelector(s);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const b = document.createElement('div');
      b.className = 'hb-mark';
      b.textContent = n;
      b.style.cssText = 'position:fixed;z-index:99999;width:26px;height:26px;border-radius:50%;background:#d81b60;color:#fff;'
        + 'font:bold 15px sans-serif;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 2px #fff,0 1px 4px #0008;'
        + 'left:' + (r.left + dx - 13) + 'px;top:' + (r.top + dy - 13) + 'px';
      document.body.append(b);
    }
    ${sel ? `const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
      return { x: Math.max(0, r.left - ${pad}), y: Math.max(0, r.top - ${pad}),
        width: Math.min(${W}, r.width + 2 * ${pad}), height: Math.min(${maxH}, r.height + 2 * ${pad}) };` : 'return null;'}
  `, 600);
  const r = await send('Page.captureScreenshot', { format: 'webp', quality: 85, ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
  await writeFile(path.join(OUT, `${name}.webp`), Buffer.from(r.result.data, 'base64'));
  await ev("document.querySelectorAll('.hb-mark').forEach((b) => b.remove());", 100);
  console.log('Bild', name, clip ? `${Math.round(clip.width)}×${Math.round(clip.height)}` : `${W}×${H}`);
}

const switchKind = (label) => ev(`const s = document.getElementById('sel-select');
  s.value = [...s.options].find((o) => o.parentElement.label.startsWith(${JSON.stringify(label)})).value;
  s.dispatchEvent(new Event('change'));`, 2500);
const closePopups = () => ev("document.querySelectorAll('.maplibregl-popup-close-button').forEach((b) => b.click());", 400);
const resetFilter = () => ev("document.getElementById('btn-hl-clear').click();", 1200);

// Beispiel-Wegpunkte (erfunden) mit gezeichneten Beispielbildern als CUPX im Browser bauen
const MAKE_CUPX = `
  const { writeZip, concatBytes } = await import('/core/zip.js');
  const img = async (kind, label) => {
    const c = new OffscreenCanvas(500, 340);
    const g = c.getContext('2d');
    if (kind === 'karte') {
      g.fillStyle = '#f4f1e8'; g.fillRect(0, 0, 500, 340);
      g.strokeStyle = '#7fb3e6'; g.lineWidth = 9; g.beginPath(); g.moveTo(0, 260); g.bezierCurveTo(150, 200, 300, 330, 500, 240); g.stroke();
      g.strokeStyle = '#e08a2c'; g.lineWidth = 5; g.beginPath(); g.moveTo(40, 0); g.lineTo(460, 340); g.stroke();
      g.fillStyle = 'rgba(80,90,240,.55)'; g.fillRect(150, 140, 190, 45);
      g.strokeStyle = '#333'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(0, 120); g.lineTo(500, 160); g.stroke();
    } else {
      const cols = ['#6f9e3c', '#8fb54a', '#b5a05a', '#5d8a33', '#a3c25e'];
      for (let i = 0; i < 12; i++) { g.fillStyle = cols[i % 5]; g.fillRect((i % 4) * 125, Math.floor(i / 4) * 114, 125, 114); }
      g.fillStyle = '#9fd0f5'; g.fillRect(0, 0, 500, 70);
      g.strokeStyle = '#444'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, 95); g.lineTo(500, 75); g.stroke();
    }
    g.fillStyle = 'rgba(255,255,255,.85)'; g.fillRect(10, 300, 300, 30);
    g.fillStyle = '#222'; g.font = 'bold 17px sans-serif'; g.fillText('Beispielbild: ' + label, 18, 321);
    return new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 })).arrayBuffer());
  };
  const pics = [['k1.jpg', 'karte', 'Lageplan'], ['l1.jpg', 'luftbild', 'Foto'], ['k2.jpg', 'karte', 'Lageplan'],
    ['k3.jpg', 'karte', 'Lageplan'], ['l3.jpg', 'luftbild', 'Foto']];
  const files = [];
  for (const [n, kind, label] of pics) files.push({ name: 'Pics/' + n, data: await img(kind, label) });
  const cup = [
    'name,code,country,lat,lon,elev,style,rwdir,rwlen,rwwidth,freq,desc,userdata,pics',
    '"Beispielwiese Aare (Kat A 2025)","BSP0001",CH,4652.000N,00728.000E,520m,3,060,450m,80m,,"Wiese, Breite 80m, Leitung(en)",,"k1.jpg;l1.jpg"',
    '"Beispielfeld Guerbetal (Kat B 2024)","BSP0002",CH,4648.500N,00730.500E,560m,3,170,300m,40m,,"Vorsicht! Feld, Breite 40m, Ansteigend",,"k2.jpg"',
    '"Beispielwiese Schwarzenburg (Kat A 2023)","BSP0003",CH,4648.000N,00720.000E,790m,3,020,400m,100m,,"Felder, Breite 100m",,"k3.jpg;l3.jpg"',
    '"Gantrisch",GANT,CH,4642.600N,00726.500E,2175m,7,,,,,"Wendepunkt Gipfel",,',
    '"Belpberg",BELP,CH,4651.500N,00731.000E,890m,1,,,,,"Wendepunkt",,',
    '"Meldepunkt Beispiel",MPBS,CH,4655.000N,00735.000E,600m,19,,,,,"",,',
  ].join('\\r\\n') + '\\r\\n';
  const bytes = concatBytes([writeZip(files), writeZip([{ name: 'POINTS.CUP', data: new TextEncoder().encode(cup) }])]);
  const dt = new DataTransfer();
  dt.items.add(new File([bytes], 'beispiel-wiesen.cupx'));
  const i = document.getElementById('custom-file');
  i.files = dt.files;
  i.dispatchEvent(new Event('change'));
`;

try {
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 1, mobile: false });

  // 1) Erster Start: Haftungshinweis und leeres Programm
  await nav(BASE, 4000);
  await shot('haftung', { sel: '#disclaimer', pad: 0, scroll: false });
  await ev("document.getElementById('btn-disclaimer-ok').click();", 800);
  await shot('erster-start', { sel: '#side', pad: 0, scroll: false });
  await ev("document.getElementById('key-help-btn').click();", 500);
  await shot('api-schluessel', { sel: '#key-help', pad: 40, scroll: false, maxH: 330 });
  await ev("document.getElementById('key-help-btn').click();", 300);

  // 2) Ordner im Browser-Speicher mit Snapshot anlegen (statt echtem XCSoar-Ordner)
  await ev(`
    const root = await navigator.storage.getDirectory();
    try { await root.removeEntry('xcsoar', { recursive: true }); } catch {}
    const t = await root.getDirectoryHandle('xcsoar', { create: true });
    for (const d of ['airspace', 'waypoints', 'luftraum-tool']) await t.getDirectoryHandle(d, { create: true });
    const lt = await t.getDirectoryHandle('luftraum-tool');
    const f = await lt.getFileHandle('snapshot-2026-12-01.json', { create: true });
    const w = await f.createWritable();
    await w.write(await (await fetch(${JSON.stringify(snapshot)})).text());
    await w.close();
    await new Promise((res, rej) => { const r = indexedDB.open('luftraum-tool', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('handles');
      r.onsuccess = () => { const tx = r.result.transaction('handles', 'readwrite'); tx.objectStore('handles').put(t, 'root'); tx.oncomplete = res; tx.onerror = rej; };
      r.onerror = rej; });`);
  await send('Page.addScriptToEvaluateOnNewDocument', { source:
    "FileSystemHandle.prototype.queryPermission = async () => 'granted'; FileSystemHandle.prototype.requestPermission = async () => 'granted';"
    + "window.prompt = () => window.__answer ?? 'Zweitstand'; window.confirm = () => true;" });
  await nav(BASE, 9000);

  // 3) Überblick mit Nummern
  await shot('ueberblick', { marks: [['#sel-select', 1, 285, 8], ['details[open] > summary', 2, 85, 10],
    ['#countries', 3, 190, 0], ['#btn-fetch', 4, 290, 10], ['#map', 5, 520, 420], ['.maplibregl-ctrl-zoom-in', 6, -18, 14]] });

  // 4) Luftraum anklicken (über die Namenssuche) und Überlappung
  await ev("const s = document.getElementById('name-search'); s.value = 'Bern'; s.dispatchEvent(new Event('input'));", 1500);
  await shot('hervorheben-name', { sel: '#hl-section', maxH: 620 });
  await ev("[...document.querySelectorAll('#hl-list .name')].find((b) => /CTR/.test(b.textContent))?.click() ?? document.querySelector('#hl-list .name').click();", 3500);
  await shot('luftraum-info');
  await resetFilter();
  await closePopups();
  await click(860, 520, 2000);
  await shot('ueberlappung');
  await closePopups();

  // 4b) Gebiet: Kreis um einen Punkt ziehen
  for (let z = 0; z < 3; z++) await ev("document.querySelector('.maplibregl-ctrl-zoom-out').click();", 700);
  await sleep(2500);
  await ev("document.getElementById('area-circle').click();", 400);
  await drag(880, 520, 1060, 520, 2500);
  await ev("document.querySelector('.area-box').scrollIntoView({ block: 'center' });", 500);
  await shot('gebiet-kreis');
  await ev("document.getElementById('area-clear').click();", 1000);

  // 5) Hervorheben nach Art und gesammelt entfernen, dann prüfen
  await ev("document.querySelector('#filters input[value=ctr]').click();", 1500);
  await ev("document.getElementById('hl-section').scrollIntoView();", 500);
  await shot('hervorheben-ctr');
  await resetFilter();
  await ev("document.querySelector('#filters input[value=lsd]').click();", 1200);
  await ev("document.getElementById('bulk-remove').click();", 1500);
  await resetFilter();
  await ev("document.getElementById('btn-review').click();", 2000);
  await shot('entfernte-pruefen');
  await ev("document.getElementById('btn-review').click();", 1000);
  await ev("document.querySelector('#removed-list')?.closest('details').setAttribute('open', '');", 500);
  await shot('entfernt-liste', { sel: '#removed-list', pad: 30, maxH: 360 });

  // 6) Bearbeitungsstände
  await ev("window.__answer = 'Ohne Sperrgebiete Schweiz'; document.getElementById('sel-new').click();", 2500);
  await shot('staende', { sel: '.selbar', pad: 4, scroll: false });

  // 7) Flugplätze
  await switchKind('Flug');
  await ev("document.querySelector('#filters input[value=glider]').click();", 1500);
  await ev("document.getElementById('hl-section').scrollIntoView();", 300);
  await ev("document.querySelector('#hl-list .name').click();", 3500);
  await shot('flugplatz');
  await closePopups();
  await resetFilter();

  // 8) Eigene Wegpunkte: zweiter Flugplatz-Stand, Import mit Auswahl der Stände
  await ev("window.__answer = 'Flugplätze LX9000'; document.getElementById('sel-new').click();", 2500);
  await ev("document.getElementById('custom-section').setAttribute('open', ''); document.getElementById('custom-section').scrollIntoView();", 500);
  await ev(MAKE_CUPX, 2500);
  await shot('import-dialog', { sel: 'dialog.import-dialog', pad: 0, scroll: false });
  await ev("document.querySelector('dialog.import-dialog button.primary').click();", 3500);
  await shot('eigene-liste', { sel: '#custom-section', pad: 4, maxH: 420 });
  await ev(`document.getElementById('hl-country-btn').click();
    [...document.querySelectorAll('#hl-country-list label')].find((x) => /Eigene/.test(x.textContent)).querySelector('input').click();
    document.getElementById('hl-c-done').click();`, 1500);
  await ev("[...document.querySelectorAll('#hl-list .name')].find((b) => /Aare/.test(b.textContent)).click();", 3500);
  await shot('wegpunkt-bilder');
  await ev("document.querySelector('.info .pictures img').click();", 1000);
  await shot('bild-gross');
  await ev("document.querySelector('dialog.picture-dialog').close();", 500);
  await closePopups();
  await resetFilter();
  await ev("document.getElementById('hl-section').scrollIntoView();", 300);
  await ev("document.querySelector('#filters input[data-group=cat][value=B]').click();", 1200);
  await shot('kategorie-filter', { sel: '#filters', pad: 8, maxH: 640 });
  await resetFilter();

  // 9) Export: Format, Bilder für XCSoar, Ergebnis
  await ev(`const s = document.getElementById('export-format'); s.value = 'cupx'; s.dispatchEvent(new Event('change'));`, 800);
  await ev("document.getElementById('btn-export').click();", 4000);
  await shot('export-cupx', { sel: '#export-section', pad: 0, maxH: 700 });
  await switchKind('Flug'); // erster Flugplatz-Stand (CUP)
  await ev("document.getElementById('export-pictures').checked || document.getElementById('export-pictures').click();", 800);
  await ev("document.getElementById('btn-export').click();", 5000);
  await shot('export-xcsoar', { sel: '#export-section', pad: 0, maxH: 700 });

} finally {
  if (problems.length) console.log('Fehler im Programm:\n' + problems.join('\n'));
  ws.close();
  chrome.kill();
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
