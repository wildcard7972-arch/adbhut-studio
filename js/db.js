// Adbhut Studio — Persistent IndexedDB Asset Vault & Project Store
// Zero limits, zero backend, offline-first local storage.

const DB_NAME = 'adbhut-studio-db';
const DB_VERSION = 1;
const STORE_ASSETS = 'assets';
const STORE_PROJECTS = 'projects';

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ASSETS)) {
        const store = db.createObjectStore(STORE_ASSETS, { keyPath: 'id' });
        store.createIndex('type', 'type', { unique: false });
        store.createIndex('createdAt', 'createdAt', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function listAssets(typeFilter = 'all') {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_ASSETS, 'readonly');
    const store = tx.objectStore(STORE_ASSETS);
    const req = store.getAll();
    req.onsuccess = () => {
      let items = req.result || [];
      if (typeFilter && typeFilter !== 'all') {
        items = items.filter((a) => a.type === typeFilter);
      }
      items.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function saveAsset(asset) {
  const db = await openDB();
  const tx = db.transaction(STORE_ASSETS, 'readwrite');
  tx.objectStore(STORE_ASSETS).put(asset);
  await txDone(tx);
  return asset;
}

export async function renameAsset(id, newName) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_ASSETS, 'readwrite');
    const store = tx.objectStore(STORE_ASSETS);
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const item = getReq.result;
      if (!item) return resolve(null);
      item.name = newName.trim() || item.name;
      store.put(item);
      tx.oncomplete = () => resolve(item);
      tx.onerror = () => reject(tx.error);
    };
    getReq.onerror = () => reject(getReq.error);
  });
}

export async function deleteAsset(id) {
  const db = await openDB();
  const tx = db.transaction(STORE_ASSETS, 'readwrite');
  tx.objectStore(STORE_ASSETS).delete(id);
  await txDone(tx);
}

export async function exportVaultPayload() {
  const assets = await listAssets('all');
  return {
    app: 'adbhut-studio',
    kind: 'vault-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    assets,
  };
}

export async function importVaultPayload(payload) {
  if (!payload || !Array.isArray(payload.assets)) {
    throw new Error('Invalid Vault backup JSON.');
  }
  const db = await openDB();
  const tx = db.transaction(STORE_ASSETS, 'readwrite');
  const store = tx.objectStore(STORE_ASSETS);
  let count = 0;
  for (const raw of payload.assets) {
    if (!raw || !raw.dataUrl) continue;
    const asset = {
      id: raw.id || `asset_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: String(raw.name || 'Untitled Asset'),
      type: ['background', 'character', 'prop', 'storyboard'].includes(raw.type)
        ? raw.type
        : 'character',
      mimeType: raw.mimeType || 'image/png',
      dataUrl: raw.dataUrl,
      width: Number(raw.width) || 0,
      height: Number(raw.height) || 0,
      createdAt: Number(raw.createdAt) || Date.now(),
    };
    store.put(asset);
    count += 1;
  }
  await txDone(tx);
  return count;
}

export async function saveProjectToDB(project) {
  const db = await openDB();
  const tx = db.transaction(STORE_PROJECTS, 'readwrite');
  tx.objectStore(STORE_PROJECTS).put({
    key: 'current',
    data: project,
    updatedAt: Date.now(),
  });
  await txDone(tx);
}

export async function loadProjectFromDB() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_PROJECTS, 'readonly');
    const req = tx.objectStore(STORE_PROJECTS).get('current');
    req.onsuccess = () => resolve(req.result ? req.result.data : null);
    req.onerror = () => reject(req.error);
  });
}

export function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      const img = new Image();
      img.onload = () => {
        resolve({
          dataUrl,
          width: img.naturalWidth,
          height: img.naturalHeight,
          mimeType: file.type || 'image/png',
        });
      };
      img.onerror = () => reject(new Error('Could not decode image file.'));
      img.src = dataUrl;
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
