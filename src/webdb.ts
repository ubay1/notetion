// Page storage for the web version (the desktop app uses SQLite).
// IndexedDB rather than localStorage, whose ~5 MB limit a few pasted images would fill.
import type { Page } from "./api";

const STORE = "pages";
const LEGACY_KEY = "notetion.pages"; // earlier versions kept everything in localStorage

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("Browser storage failed"));
  });

let opening: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  opening ??= (async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("notetion", 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const legacy = localStorage.getItem(LEGACY_KEY);
    if (legacy) {
      const tx = db.transaction(STORE, "readwrite");
      for (const page of JSON.parse(legacy) as Page[]) tx.objectStore(STORE).put(page);
      await done(tx);
      localStorage.removeItem(LEGACY_KEY); // only once the copy is committed
    }
    return db;
  })();
  opening.catch(() => { opening = null; });
  return opening;
}

export async function allPages(): Promise<Page[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).getAll() as IDBRequest<Page[]>;
    req.onsuccess = () => resolve(req.result.sort((a, b) => a.createdAt - b.createdAt));
    req.onerror = () => reject(req.error);
  });
}

export async function onePage(id: string): Promise<Page | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).get(id) as IDBRequest<Page | undefined>;
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function addPage(page: Page): Promise<Page> {
  const tx = (await openDb()).transaction(STORE, "readwrite");
  tx.objectStore(STORE).put(page);
  await done(tx);
  return page;
}

/** Read and write in one transaction, so overlapping changes to a page don't undo each other. */
export async function patchPage(id: string, patch: Partial<Page>): Promise<void> {
  const tx = (await openDb()).transaction(STORE, "readwrite");
  const store = tx.objectStore(STORE);
  const req = store.get(id) as IDBRequest<Page | undefined>;
  req.onsuccess = () => { if (req.result) store.put({ ...req.result, ...patch }); };
  await done(tx);
}

/** Apply `change` to a page and everything nested under it; returning null deletes. */
export async function changeTree(id: string, change: (p: Page) => Page | null): Promise<void> {
  const tx = (await openDb()).transaction(STORE, "readwrite");
  const store = tx.objectStore(STORE);
  const req = store.getAll() as IDBRequest<Page[]>;
  req.onsuccess = () => {
    const ids = new Set([id]);
    for (const root of ids) req.result.forEach((p) => { if (p.parentId === root) ids.add(p.id); });
    for (const p of req.result) {
      if (!ids.has(p.id)) continue;
      const next = change(p);
      if (next) store.put(next);
      else store.delete(p.id);
    }
  };
  await done(tx);
}
