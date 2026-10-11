// Where ./persist.ts keeps its one snapshot in a real browser: IndexedDB, as one record. A
// browser without it (or with it closed to the page) keeps nothing, and every visit opens as a
// first one.
import type { Shelf } from "./persist";

const DATABASE = "verbatim";
const STORE = "kept";
const RECORD = "snapshot";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("blocked"));
  });
}

export function browserShelf(): Shelf | null {
  if (typeof indexedDB === "undefined") return null;
  let opened: Promise<IDBDatabase> | null = null;
  const database = () => {
    opened ??= open();
    return opened;
  };
  return {
    async read() {
      const store = (await database()).transaction(STORE).objectStore(STORE);
      return new Promise((resolve, reject) => {
        const request = store.get(RECORD);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    },
    async update(change) {
      const transaction = (await database()).transaction(STORE, "readwrite");
      const store = transaction.objectStore(STORE);
      return new Promise((resolve, reject) => {
        // Read and written inside one transaction: no other tab's write comes between the two.
        const request = store.get(RECORD);
        request.onsuccess = () => {
          const next = change(request.result);
          if (next === null) store.delete(RECORD);
          else if (next !== undefined) store.put(next, RECORD);
        };
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    },
  };
}

/** The browser's own shelf, one for the page: main.tsx keeps the page's queries on it. */
export const shelf = browserShelf();

/**
 * Takes what is kept out of the browser, whoever's it is: signing out. A tab still holding that
 * person's data cannot put it back (`keepQueries` writes only into a snapshot that is there).
 */
export const forgetKept = (): Promise<void> =>
  shelf?.update(() => null).catch(() => undefined) ?? Promise.resolve();
