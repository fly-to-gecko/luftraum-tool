// Dateizugriff im Browser.
// - FolderStore: echter Ordner (~/xcsoar-sync) über die File System Access API
//   (Chrome/Chromium). Der Ordner-Handle wird in IndexedDB gemerkt.
// - BrowserStore: Ersatz ohne Ordnerzugriff (z. B. Firefox): Löschliste im
//   Browserspeicher, Export als Download, Snapshot nur im Arbeitsspeicher.

export const PATHS = Object.freeze({
  toolDir: 'luftraum-tool',
  decisions: 'luftraum-tool/decisions.json',
  changes: 'luftraum-tool/changes.json',
  custom: 'luftraum-tool/custom.json',
  pictures: 'luftraum-tool/bilder', // importierte CUPX-Dateien (Wegpunkt-Bilder)
  airspaceDir: 'airspace',
  waypointDir: 'waypoints',
});

export const snapshotPath = (date) => `${PATHS.toolDir}/snapshot-${date}.json`;

export const hasFolderAccess = () => typeof window.showDirectoryPicker === 'function';

// ---- IndexedDB (nur für den Ordner-Handle) ---------------------------------

function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('luftraum-tool', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('handles');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('handles', mode);
      const req = fn(tx.objectStore('handles'));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    };
  });
}

export async function loadSavedFolder() {
  if (!hasFolderAccess()) return null;
  try {
    return (await idb('readonly', (s) => s.get('root'))) ?? null;
  } catch {
    return null;
  }
}

/** Typische Unterordner eines XCSoar-Datenordners – als Hauptordner gewählt, wäre das ein Versehen. */
export const XCSOAR_SUBFOLDERS = Object.freeze(['airspace', 'waypoints', 'profiles', 'maps', 'logs', 'tasks',
  'checklists', 'flarm', 'weather', 'luftraum-tool', 'cache', 'polars']);

export function isXcsoarSubfolder(name) {
  return XCSOAR_SUBFOLDERS.includes(String(name ?? '').toLowerCase());
}

/** XCSoar-Hauptordner wählen (noch nicht speichern – erst nach Prüfung mit saveRootFolder). */
export async function pickFolder() {
  return window.showDirectoryPicker({ id: 'xcsoar-sync', mode: 'readwrite' });
}

export async function saveRootFolder(handle) {
  await idb('readwrite', (s) => s.put(handle, 'root'));
}

/** Externer Zielordner eines Bearbeitungsstands (nur in diesem Browser gemerkt). */
export async function loadExternalDir(selId) {
  if (!hasFolderAccess()) return null;
  try {
    return (await idb('readonly', (s) => s.get(`dir:${selId}`))) ?? null;
  } catch {
    return null;
  }
}

export async function saveExternalDir(selId, handle) {
  await idb('readwrite', (s) => (handle ? s.put(handle, `dir:${selId}`) : s.delete(`dir:${selId}`)));
}

/** Ordner wählen (beliebig); startIn: Ordner, in dem der Dialog beginnt. */
export async function pickAnyFolder(startIn) {
  return window.showDirectoryPicker({ id: 'luftraum-export', mode: 'readwrite', ...(startIn ? { startIn } : {}) });
}

/** Berechtigung prüfen; mit request=true fragt der Browser (nur nach Klick erlaubt). */
export async function folderPermission(handle, request = false) {
  const opts = { mode: 'readwrite' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  return request ? (await handle.requestPermission(opts)) === 'granted' : false;
}

// ---- Pfade ------------------------------------------------------------------

/** "a/b/c.json" → ["a","b"], "c.json"; lehnt "..", leere und absolute Teile ab. */
export function splitPath(path) {
  const parts = String(path).split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || p.includes('\\'))) {
    throw new Error(`Ungültiger Pfad: ${path}`);
  }
  return { dirs: parts.slice(0, -1), name: parts[parts.length - 1] };
}

export class FolderStore {
  constructor(root) {
    this.root = root;
    this.kind = 'folder';
  }

  get label() {
    return this.root.name;
  }

  async #dir(dirs, create) {
    let d = this.root;
    for (const part of dirs) d = await d.getDirectoryHandle(part, { create });
    return d;
  }

  /** Inhalt als Text, oder null wenn die Datei fehlt. */
  async readText(path) {
    const { dirs, name } = splitPath(path);
    try {
      const dir = await this.#dir(dirs, false);
      const file = await (await dir.getFileHandle(name)).getFile();
      return await file.text();
    } catch (err) {
      if (err.name === 'NotFoundError') return null;
      throw err;
    }
  }

  /** Schreibt über eine Temp-Datei des Browsers; erst close() ersetzt das Original. */
  async writeText(path, text) {
    const { dirs, name } = splitPath(path);
    const dir = await this.#dir(dirs, true);
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    try {
      await w.write(text);
      await w.close();
    } catch (err) {
      await w.abort().catch(() => {});
      throw err;
    }
    return `${this.root.name}/${path}`;
  }

  /** Datei als File (Binärdaten, z. B. CUPX), oder null wenn sie fehlt. */
  async readFile(path) {
    const { dirs, name } = splitPath(path);
    try {
      return await (await (await this.#dir(dirs, false)).getFileHandle(name)).getFile();
    } catch (err) {
      if (err.name === 'NotFoundError') return null;
      throw err;
    }
  }

  /** Binärdaten schreiben (Uint8Array). */
  async writeBytes(path, bytes) {
    return this.writeText(path, bytes);
  }

  async remove(path) {
    const { dirs, name } = splitPath(path);
    try {
      await (await this.#dir(dirs, false)).removeEntry(name);
    } catch (err) {
      if (err.name !== 'NotFoundError') throw err;
    }
  }

  async list(dirPath) {
    try {
      const dir = await this.#dir(dirPath ? splitPath(`${dirPath}/x`).dirs : [], false);
      const names = [];
      for await (const [name, h] of dir.entries()) if (h.kind === 'file') names.push(name);
      return names.sort();
    } catch (err) {
      if (err.name === 'NotFoundError') return [];
      throw err;
    }
  }

  /** Grobe Plausibilitätsprüfung: sieht der Ordner wie ein XCSoar-Datenordner aus? */
  async looksLikeXcsoar() {
    for await (const [name, h] of this.root.entries()) {
      if (h.kind === 'directory' && ['airspace', 'profiles', 'maps', 'waypoints'].includes(name)) return true;
      if (h.kind === 'file' && name.endsWith('.prf')) return true;
    }
    return false;
  }
}

export class BrowserStore {
  constructor() {
    this.kind = 'browser';
    this.label = 'Browser (ohne Ordner)';
  }

  async readText(path) {
    return path === PATHS.decisions ? localStorage.getItem(`luftraum-tool:${path}`) : null;
  }

  async writeText(path, text) {
    if (path === PATHS.decisions) {
      localStorage.setItem(`luftraum-tool:${path}`, text);
      return 'Browserspeicher';
    }
    if (path.startsWith(`${PATHS.airspaceDir}/`) || path.startsWith(`${PATHS.waypointDir}/`)) {
      const { name } = splitPath(path);
      const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: name });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      return `Download ${name}`;
    }
    return null; // Snapshot: nicht speicherbar ohne Ordner
  }

  async readFile() {
    return null;
  }

  /** Ohne Ordner: Exportdateien als Download, sonst nichts (Bilder nur im Arbeitsspeicher). */
  async writeBytes(path, bytes) {
    if (!path.startsWith(`${PATHS.waypointDir}/`) && path.includes('/')) return null;
    const { name } = splitPath(path);
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return `Download ${name}`;
  }

  async list() {
    return [];
  }

  async remove() {}
}

/** Text als Datei auf dem PC speichern: mit Speichern-Dialog (Chrome) oder als Download. */
export async function saveFileAs(suggestedName, text) {
  if (typeof window.showSaveFilePicker === 'function') {
    const handle = await window.showSaveFilePicker({
      id: 'luftraum-stand', suggestedName,
      types: [{ description: 'Bearbeitungsstand (JSON)', accept: { 'application/json': ['.json'] } }],
    });
    const w = await handle.createWritable();
    await w.write(text);
    await w.close();
    return handle.name;
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: suggestedName });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return `Download ${suggestedName}`;
}
