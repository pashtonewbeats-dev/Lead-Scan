// Local, encrypted-at-rest store for the offline queue (desktop + Android + iOS).
// IndexedDB works in every target: Chrome/Edge/Firefox/Safari and the
// Capacitor WebViews. Records are AES-GCM encrypted with a non-extractable
// key that never leaves this browser profile / app sandbox.
//
// Production hardening for phones: move the key into the iOS Keychain /
// Android Keystore via a secure-storage plugin (README → Hardening).

const DB_NAME = "expozentra-leads";
const DB_VERSION = 1;
let dbPromise;

function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", { keyPath: "id" });
      if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "id" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "k" });
      if (!db.objectStoreNames.contains("keys")) db.createObjectStore("keys", { keyPath: "k" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(store, mode, fn) {
  return openDb().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}

const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// ---------- encryption ----------
let keyPromise;
async function getKey() {
  keyPromise ??= (async () => {
    const existing = await tx("keys", "readonly", (s) => reqP(s.get("main")));
    if (existing?.key) return existing.key;
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await tx("keys", "readwrite", (s) => reqP(s.put({ k: "main", key })));
    return key;
  })();
  return keyPromise;
}

// crypto.subtle only exists on HTTPS / localhost / inside the app. On plain HTTP
// (never use that in production) records are stored unencrypted so capture still works.
const canEncrypt = !!globalThis.crypto?.subtle;
if (!canEncrypt) console.warn("ExpoZentra: insecure context — offline queue is NOT encrypted. Serve the app over HTTPS.");

async function encrypt(obj) {
  if (!canEncrypt) return { plain: obj instanceof ArrayBuffer ? obj : JSON.stringify(obj) };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = obj instanceof ArrayBuffer ? obj : new TextEncoder().encode(JSON.stringify(obj));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await getKey(), data);
  return { iv, ct };
}

async function decrypt(rec, asBinary = false) {
  if (rec.plain !== undefined) return asBinary ? rec.plain : JSON.parse(rec.plain);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: rec.iv }, await getKey(), rec.ct);
  return asBinary ? pt : JSON.parse(new TextDecoder().decode(pt));
}

// ---------- queue ----------
// Item shape: { id (=submission_id), status, created_at, updated_at, attempts, last_error, data:{...} }
// status: "pending" | "syncing" | "synced" | "needs_review" | "awaiting_card_review" | "failed"

export async function putItem(item) {
  const { id, status, created_at } = item;
  const enc = await encrypt(item);
  await tx("queue", "readwrite", (s) => reqP(s.put({ id, status, created_at, ...enc })));
}

export async function getItem(id) {
  const rec = await tx("queue", "readonly", (s) => reqP(s.get(id)));
  return rec ? decrypt(rec) : null;
}

export async function listItems(filter) {
  const recs = await tx("queue", "readonly", (s) => reqP(s.getAll()));
  // decrypt first: filters look at item.data, which the stored record only holds encrypted
  const items = (await Promise.all(recs.map((r) => decrypt(r)))).filter((i) => !filter || filter(i));
  return items.sort((a, b) => (b.created_at > a.created_at ? 1 : -1));
}

export async function countByStatus() {
  const recs = await tx("queue", "readonly", (s) => reqP(s.getAll()));
  const c = {};
  for (const r of recs) c[r.status] = (c[r.status] ?? 0) + 1;
  return c;
}

export async function deleteItem(id) {
  await tx("queue", "readwrite", (s) => reqP(s.delete(id)));
}

/** Keep synced items for a short history, then drop them from the device. */
export async function pruneSynced(keep = 30) {
  const recs = await tx("queue", "readonly", (s) => reqP(s.getAll()));
  const synced = recs.filter((r) => r.status === "synced").sort((a, b) => (b.created_at > a.created_at ? 1 : -1));
  for (const r of synced.slice(keep)) {
    await deleteItem(r.id);
  }
}

// ---------- files (card images, voice notes) ----------
export async function putFile(id, blob) {
  const enc = await encrypt(await blob.arrayBuffer());
  await tx("files", "readwrite", (s) => reqP(s.put({ id, type: blob.type, size: blob.size, ...enc })));
}

export async function getFile(id) {
  const rec = await tx("files", "readonly", (s) => reqP(s.get(id)));
  if (!rec) return null;
  return new Blob([await decrypt(rec, true)], { type: rec.type });
}

export async function deleteFile(id) {
  await tx("files", "readwrite", (s) => reqP(s.delete(id)));
}

// ---------- small settings ----------
export async function setMeta(k, v) { await tx("meta", "readwrite", (s) => reqP(s.put({ k, v }))); }
export async function getMeta(k) { return (await tx("meta", "readonly", (s) => reqP(s.get(k))))?.v ?? null; }

/** Remote sign-out / sign-out: remove everything this device holds. */
export async function wipeAll() {
  for (const store of ["queue", "files", "meta", "keys"]) {
    await tx(store, "readwrite", (s) => reqP(s.clear()));
  }
  keyPromise = undefined;
}
