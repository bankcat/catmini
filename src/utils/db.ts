import type { LocalPhoto } from '../types';

const DB_NAME = 'cloudcam_db';
const DB_VERSION = 1;
const STORE_NAME = 'photos';
export const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt', { unique: false });
        store.createIndex('status', 'status', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function savePhoto(photo: LocalPhoto): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(photo);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllPhotos(): Promise<LocalPhoto[]> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).index('createdAt').getAll();
    req.onsuccess = () => {
      const list = (req.result as LocalPhoto[]).sort((a, b) => b.createdAt - a.createdAt);
      resolve(list);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function deletePhoto(id: string): Promise<void> {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Deletes photos that have been uploaded for >= 3 days.
 * Pending/failed photos are NEVER deleted automatically.
 */
export async function cleanupOldUploadedPhotos(maxAgeMs = THREE_DAYS_MS): Promise<number> {
  const photos = await getAllPhotos();
  const now = Date.now();
  let deletedCount = 0;

  for (const photo of photos) {
    if (
      photo.status === 'uploaded' &&
      typeof photo.uploadedAt === 'number' &&
      now - photo.uploadedAt >= maxAgeMs
    ) {
      await deletePhoto(photo.id);
      deletedCount++;
    }
  }
  return deletedCount;
}
