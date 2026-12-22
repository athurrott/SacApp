// =========================================================================
// PUZZLE PACK CATALOG & OFFLINE PACK STORAGE (IndexedDB + GitHub Catalog)
// =========================================================================
export const REMOTE_REPO_RAW_BASE = 'https://raw.githubusercontent.com/athurrott/SacApp/main';
export const REMOTE_MANIFEST_URL = `${REMOTE_REPO_RAW_BASE}/packs/index.json`;
export const LOCAL_MANIFEST_URL = './packs/index.json';

const DB_NAME = 'sacapp_packs_v1';
const DB_VERSION = 1;
const STORE_NAME = 'installed_packs';
const SEEDED_FLAG_KEY = 'sacapp_packs_seeded_v1';

const memoryStore = new Map();
let dbPromise = null;

function openPacksDb() {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => { dbPromise = null; };
        db.onversionchange = () => {
          try { db.close(); } catch {}
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

async function getAllRecords() {
  const db = await openPacksDb();
  if (!db) return Array.from(memoryStore.values());
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve(Array.from(memoryStore.values()));
    } catch {
      resolve(Array.from(memoryStore.values()));
    }
  });
}

async function getRecord(packId) {
  if (!packId) return null;
  const db = await openPacksDb();
  if (!db) return memoryStore.get(packId) || null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(packId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(memoryStore.get(packId) || null);
    } catch {
      resolve(memoryStore.get(packId) || null);
    }
  });
}

async function putRecord(record) {
  memoryStore.set(record.id, record);
  const db = await openPacksDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function deleteRecord(packId) {
  memoryStore.delete(packId);
  const db = await openPacksDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(packId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function hasSeededBundledPacks() {
  try {
    return window.localStorage.getItem(SEEDED_FLAG_KEY) === '1';
  } catch {
    return false;
  }
}

function markBundledPacksSeeded() {
  try {
    window.localStorage.setItem(SEEDED_FLAG_KEY, '1');
  } catch {
    // Ignore storage errors
  }
}

export function resolvePackUrl(filePath, source = 'local') {
  if (!filePath) return '';
  if (/^https?:\/\//i.test(filePath)) return filePath;
  const clean = filePath.replace(/^\.\//, '');
  if (source === 'remote') {
    return `${REMOTE_REPO_RAW_BASE}/${clean}`;
  }
  return `./${clean}`;
}

async function fetchJsonWithTimeout(url, timeoutMs = 7000) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const resp = await fetch(url, {
      cache: 'no-store',
      signal: controller ? controller.signal : undefined,
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function normalizeManifestEntry(entry) {
  if (!entry || !entry.id || !entry.file) return null;
  return {
    id: String(entry.id),
    title: String(entry.title || entry.id),
    description: String(entry.description || ''),
    player: entry.player ? String(entry.player) : '',
    file: String(entry.file),
    count: typeof entry.count === 'number' ? entry.count : null,
    updatedAt: entry.updatedAt ? String(entry.updatedAt) : null,
  };
}

export async function fetchLocalManifest() {
  const manifest = await fetchJsonWithTimeout(LOCAL_MANIFEST_URL, 5000);
  const list = Array.isArray(manifest?.packs) ? manifest.packs : [];
  return list.map(normalizeManifestEntry).filter(Boolean);
}

/**
 * Fetches available puzzle packs from GitHub (live catalog) and merges any
 * local-only packs from ./packs/index.json (e.g., while developing offline).
 */
export async function fetchAvailableCatalog() {
  const [remoteRes, localRes] = await Promise.allSettled([
    fetchJsonWithTimeout(REMOTE_MANIFEST_URL, 7000),
    fetchJsonWithTimeout(LOCAL_MANIFEST_URL, 4000),
  ]);

  const remoteAvailable = remoteRes.status === 'fulfilled' && Array.isArray(remoteRes.value?.packs);
  const localAvailable = localRes.status === 'fulfilled' && Array.isArray(localRes.value?.packs);

  const merged = new Map();

  if (localAvailable) {
    for (const raw of localRes.value.packs) {
      const entry = normalizeManifestEntry(raw);
      if (!entry) continue;
      merged.set(entry.id, {
        ...entry,
        hasLocal: true,
        hasRemote: false,
        localUrl: resolvePackUrl(entry.file, 'local'),
        remoteUrl: resolvePackUrl(entry.file, 'remote'),
      });
    }
  }

  if (remoteAvailable) {
    for (const raw of remoteRes.value.packs) {
      const entry = normalizeManifestEntry(raw);
      if (!entry) continue;
      const existing = merged.get(entry.id);
      merged.set(entry.id, {
        ...entry,
        hasLocal: Boolean(existing?.hasLocal),
        hasRemote: true,
        localUrl: existing?.localUrl || resolvePackUrl(entry.file, 'local'),
        remoteUrl: resolvePackUrl(entry.file, 'remote'),
      });
    }
  }

  let error = null;
  if (!remoteAvailable && !localAvailable) {
    error = remoteRes.reason?.message || localRes.reason?.message || 'Could not reach puzzle catalog.';
  } else if (!remoteAvailable) {
    error = remoteRes.reason?.name === 'AbortError'
      ? 'GitHub check timed out'
      : (remoteRes.reason?.message || 'Could not reach GitHub');
  }

  return {
    packs: Array.from(merged.values()),
    remoteAvailable,
    localAvailable,
    error,
  };
}

/**
 * Returns installed pack metadata sorted by install order (without heavy puzzle arrays).
 * On first run, seeds the bundled packs from ./packs/index.json so the app works immediately.
 */
export async function listInstalledPacks() {
  let records = await getAllRecords();

  if (records.length === 0 && !hasSeededBundledPacks()) {
    try {
      const localPacks = await fetchLocalManifest();
      const now = Date.now();
      for (let i = 0; i < localPacks.length; i++) {
        const p = localPacks[i];
        await putRecord({
          ...p,
          installedAt: now + i,
          source: 'local',
          data: null, // Hydrated into IndexedDB on first load
        });
      }
      if (localPacks.length > 0) {
        markBundledPacksSeeded();
        records = await getAllRecords();
      }
    } catch {
      // Fallback handled by caller
    }
  }

  records.sort((a, b) => (a.installedAt || 0) - (b.installedAt || 0));
  return records.map(({ data, ...meta }) => ({
    ...meta,
    hasCachedData: Boolean(data && Array.isArray(data.puzzles)),
  }));
}

export function hasPackUpdate(installedMeta, catalogEntry) {
  if (!installedMeta || !catalogEntry) return false;
  if (catalogEntry.updatedAt && !installedMeta.updatedAt) {
    return true;
  }
  if (catalogEntry.updatedAt && installedMeta.updatedAt && catalogEntry.updatedAt !== installedMeta.updatedAt) {
    return true;
  }
  if (
    typeof catalogEntry.count === 'number' &&
    typeof installedMeta.count === 'number' &&
    catalogEntry.count !== installedMeta.count
  ) {
    return true;
  }
  return false;
}

/**
 * Downloads a pack JSON from GitHub (or local fallback) and stores it in IndexedDB for offline play.
 */
export async function installPack(catalogEntry) {
  const urls = [];
  if (catalogEntry.hasRemote && catalogEntry.remoteUrl) {
    urls.push({ url: catalogEntry.remoteUrl, source: 'remote' });
  }
  if (catalogEntry.hasLocal && catalogEntry.localUrl) {
    urls.push({ url: catalogEntry.localUrl, source: 'local' });
  }
  if (urls.length === 0 && catalogEntry.file) {
    urls.push({ url: resolvePackUrl(catalogEntry.file, 'remote'), source: 'remote' });
    urls.push({ url: resolvePackUrl(catalogEntry.file, 'local'), source: 'local' });
  }

  let data = null;
  let usedSource = 'remote';
  let lastErr = null;

  for (const candidate of urls) {
    try {
      const parsed = await fetchJsonWithTimeout(candidate.url, 12000);
      if (!parsed || !Array.isArray(parsed.puzzles)) {
        throw new Error('Invalid puzzle pack format');
      }
      data = parsed;
      usedSource = candidate.source;
      break;
    } catch (err) {
      lastErr = err;
    }
  }

  if (!data) {
    throw lastErr || new Error(`Failed to download ${catalogEntry.title || catalogEntry.id}`);
  }

  const existing = await getRecord(catalogEntry.id);
  const record = {
    id: catalogEntry.id,
    title: data.title || catalogEntry.title || catalogEntry.id,
    description: data.description || catalogEntry.description || '',
    player: data.player || catalogEntry.player || '',
    file: catalogEntry.file,
    count: data.puzzles.length,
    updatedAt: catalogEntry.updatedAt || existing?.updatedAt || null,
    installedAt: existing?.installedAt || Date.now(),
    source: usedSource,
    data,
  };

  await putRecord(record);
  markBundledPacksSeeded();
  return record;
}

export async function uninstallPack(packId) {
  await deleteRecord(packId);
  markBundledPacksSeeded();
}

/**
 * Loads full puzzle pack payload from IndexedDB if cached, otherwise fetches and caches it.
 */
export async function loadInstalledPackData(packMeta) {
  const record = await getRecord(packMeta.id);
  if (record?.data && Array.isArray(record.data.puzzles)) {
    return record.data;
  }

  const urls = [];
  if (packMeta.source === 'remote') {
    urls.push(resolvePackUrl(packMeta.file, 'remote'));
    urls.push(resolvePackUrl(packMeta.file, 'local'));
  } else {
    urls.push(resolvePackUrl(packMeta.file, 'local'));
    urls.push(resolvePackUrl(packMeta.file, 'remote'));
  }

  let data = null;
  let lastErr = null;
  for (const url of urls) {
    try {
      const parsed = await fetchJsonWithTimeout(url, 10000);
      if (!parsed || !Array.isArray(parsed.puzzles)) {
        throw new Error('Invalid puzzle pack format');
      }
      data = parsed;
      break;
    } catch (err) {
      lastErr = err;
    }
  }

  if (!data) {
    throw lastErr || new Error(`Could not fetch ${packMeta.file}`);
  }

  // Cache hydrated data into IndexedDB for future offline access
  await putRecord({
    id: packMeta.id,
    title: data.title || packMeta.title || packMeta.id,
    description: data.description || packMeta.description || '',
    player: data.player || packMeta.player || '',
    file: packMeta.file,
    count: data.puzzles.length,
    updatedAt: packMeta.updatedAt || record?.updatedAt || null,
    installedAt: record?.installedAt || Date.now(),
    source: record?.source || 'local',
    data,
  });

  return data;
}
