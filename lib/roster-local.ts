/**
 * 고객명단 기기 저장본 (IndexedDB) — 화면을 열 때마다 명단 2만 세대를 서버에서 다시 읽지 않게 (Firebase 읽기 한도)
 *
 * 한 기기에는 사무소 하나의 명단만 둔다 (다른 사무소 계정으로 열면 lib/roster-db.ts 가 지움).
 * 저장이 안 되는 기기(사생활 보호 모드 등)에서는 조용히 실패하고, 그때는 열 때마다 서버에서 받는다.
 */

const DB_NAME = "dealdone-roster";
const STORE = "copy";
const KEY = "roster";
const META = "meta";   // { agencyId, checkedAt } — 저장본 전체를 읽지 않고 누가 더 최근에 맞춰 봤는지 비교용

export interface RosterCopy {
  v: number;
  agencyId: string;
  /** [문서 id, 문서 원본(시각 값은 ms 숫자)] */
  docs: [string, Record<string, unknown>][];
  /** 받은 세대 중 가장 늦은 updatedAt (서버 시각 ms) — 다음엔 이 뒤로 바뀐 세대만 받음 */
  syncedAt: number;
  /** 마지막으로 명단 전체를 받은 때 (기기 시각 ms) */
  fullAt: number;
  /** 받을 때 본 '전체 다시 받기' 표시 (settings/rosterSync.resetAt) */
  resetSeen: number;
  /** 서버 세대 수와 맞춰 본 때 (기기 시각 ms) — 창이 여러 개면 더 최근에 맞춰 본 창의 저장본을 남김 */
  checkedAt: number;
}

let dbp: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbp) return dbp;
  dbp = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") { reject(new Error("indexedDB 없음")); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); dbp = null; };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("indexedDB blocked"));
  }).catch(e => { dbp = null; throw e; });
  return dbp;
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function loadRosterCopy(): Promise<RosterCopy | null> {
  try {
    const c = await run("readonly", s => s.get(KEY) as IDBRequest<RosterCopy | undefined>);
    return c && Array.isArray(c.docs) ? c : null;
  } catch (e) {
    console.warn("[roster] 기기 저장본 읽기 실패:", e);
    return null;
  }
}

/**
 * 저장 — 다른 창이 더 최근에 서버와 맞춰 본 저장본이 있으면 덮어쓰지 않음
 * (오래 열어 둔 창은 다른 기기에서 지운 세대를 아직 모를 수 있음)
 */
export async function saveRosterCopy(c: RosterCopy): Promise<boolean> {
  try {
    const db = await openDb();
    return await new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const s = tx.objectStore(STORE);
      let saved = false;
      const g = s.get(META);
      g.onsuccess = () => {
        const m = g.result as { agencyId?: string; checkedAt?: number } | undefined;
        if (m && m.agencyId === c.agencyId && (m.checkedAt || 0) > c.checkedAt) return;
        s.put(c, KEY);
        s.put({ agencyId: c.agencyId, checkedAt: c.checkedAt }, META);
        saved = true;
      };
      tx.oncomplete = () => resolve(saved);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (e) {
    console.warn("[roster] 기기 저장 실패:", e);
    return false;
  }
}

export async function clearRosterCopy(): Promise<void> {
  try { await run("readwrite", s => s.clear()); }
  catch { /* 저장본 없음 */ }
}
