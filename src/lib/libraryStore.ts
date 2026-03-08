import type { ParsedBook } from './types';

export type StoredBook = ParsedBook & {
  savedAt: number;
};

const DB_NAME = 'immersive-reader-db';
const DB_VERSION = 1;
const STORE_NAME = 'books';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('savedAt', 'savedAt');
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}

export async function saveBookToLibrary(book: ParsedBook): Promise<void> {
  const db = await openDb();

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const payload: StoredBook = {
      ...book,
      savedAt: Date.now(),
    };

    store.put(payload);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listLibraryBooks(): Promise<StoredBook[]> {
  const db = await openDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const request = store.getAll();

    request.onsuccess = () => {
      const books = (request.result as StoredBook[])
        .filter((book) => Boolean(book.text?.trim()))
        .sort((a, b) => b.savedAt - a.savedAt);
      resolve(books);
    };

    request.onerror = () => reject(request.error);
  });
}
