/**
 * 고객명단(세대 명부) — 매물관리·만기관리 어디에도 없는 세대를 담는 곳 (건의 #143)
 *
 * 경로: /agencies/{agencyId}/roster/{unitId}
 *
 * 고객명단 화면은 매물·만기·명부 세 곳을 동·호수로 묶어 한 표로 보여준다.
 * 이 컬렉션에는 "명부에만 있는 세대"만 저장한다 (매물·만기 데이터는 복사하지 않음).
 */

import {
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  getDocsFromServer,
  getCountFromServer,
  deleteDoc,
  onSnapshot,
  query,
  where,
  writeBatch,
  serverTimestamp,
  Timestamp,
  type Unsubscribe,
} from "firebase/firestore";
import { db } from "./firebase";
import { sharedSubscribe } from "./live";
import { stripUnit } from "./address";
import { loadRosterCopy, saveRosterCopy, clearRosterCopy, type RosterCopy } from "./roster-local";

export interface RosterUnit {
  id: string;
  complex: string;      // 단지 이름 (예: "힐스테이트미사역그랑파사쥬 12블럭(오피스텔)")
  dong: string;         // 동 (숫자만, 예: "1201")
  ho: string;           // 호수 (예: "401")
  unitType: string;     // 평면도 타입 (A/B/PB)
  area: string;         // 전용면적 ㎡
  direction: string;    // 향
  rooms: string;        // 방수
  uniqueNo: string;     // 건축물대장 고유번호 (있으면)
  ownerName: string;
  ownerPhone: string;
  owner2Name: string;   // 공동명의 (건의 #202)
  owner2Phone: string;
  tenantName: string;
  tenantPhone: string;
  leaseEndDate: string; // YYYY-MM-DD
  memo: string;
  floor: string;        // 층 — 명부 엑셀에 적힌 층 (건의 #230, 없으면 빈 칸)
  createdAt: number;
}

/** 표에서 바로 고칠 수 있는 칸 */
export type RosterEditField = "dong" | "ho" | "unitType" | "area" | "direction" | "ownerName" | "ownerPhone" | "owner2Name" | "owner2Phone" | "tenantName" | "tenantPhone" | "leaseEndDate" | "memo" | "floor";

export function emptyRosterUnit(): RosterUnit {
  return {
    id: "", complex: "", dong: "", ho: "", unitType: "", area: "", direction: "", rooms: "", uniqueNo: "",
    ownerName: "", ownerPhone: "", owner2Name: "", owner2Phone: "", tenantName: "", tenantPhone: "", leaseEndDate: "", memo: "", floor: "", createdAt: 0,
  };
}

/** 단지 이름 비교용 — 띄어쓰기 차이("12블럭" / " 12블럭")를 무시 */
export const complexKey = (name: string): string => (name || "").replace(/\s+/g, "");

/** 매물·만기 주소에서 단지 이름만 (동·호 떼기) */
export const complexOf = (address: string, dong?: string, ho?: string): string => stripUnit(address || "", dong, ho);

/** 세대 키 — 같은 단지·동·호면 같은 세대 */
export const unitKey = (complex: string, dong: string, ho: string): string =>
  `${complexKey(complex)}|${(dong || "").replace(/\D/g, "")}|${(ho || "").trim()}`;

/** 주소·동/호 칸에서 동·호수 꺼내기 — 동/호 칸이 비어 있으면 주소의 "1201동 401호"에서 */
export function dongHoOf(address: string, dong?: string, ho?: string): { dong: string; ho: string } {
  let d = (dong || "").replace(/\D/g, "");
  let h = (ho || "").trim().replace(/호$/, "");
  if (!d) { const m = (address || "").match(/(\d+)\s*동/); if (m) d = m[1]; }
  if (!h) { const m = (address || "").match(/((?:비|지하|B)?\d+)\s*호/); if (m) h = m[1]; }
  return { dong: d, ho: h };
}

function col(agencyId: string) {
  return collection(db, "agencies", agencyId, "roster");
}

function fromDoc(id: string, d: Record<string, unknown>): RosterUnit {
  const createdAt = d.createdAt instanceof Timestamp ? d.createdAt.toMillis() : (d.createdAt as number) || 0;
  const s = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : "");
  return {
    id, createdAt,
    complex: s("complex"), dong: s("dong"), ho: s("ho"), unitType: s("unitType"), area: s("area"),
    direction: s("direction"), rooms: s("rooms"), uniqueNo: s("uniqueNo"),
    ownerName: s("ownerName"), ownerPhone: s("ownerPhone"), owner2Name: s("owner2Name"), owner2Phone: s("owner2Phone"), tenantName: s("tenantName"), tenantPhone: s("tenantPhone"),
    leaseEndDate: s("leaseEndDate"), memo: s("memo"), floor: s("floor"),
  };
}

/* ───────────── 명단 받아오기: 기기 저장본 + 바뀐 세대만 ─────────────
 * 명단이 2만 세대가 넘어서, 매물·만기 화면을 열 때마다 전체를 구독하면 열 때마다 2만 건씩 읽혀
 * Firebase 무료 한도(하루 5만 건)를 2~3번 만에 다 썼음 (12월 한도 초과).
 * → 명단을 기기(IndexedDB, lib/roster-local.ts)에 저장해 두고, 서버에서는 updatedAt 이 그 뒤인 세대만 받는다.
 *   · 지운 세대는 '바뀐 세대'로 안 잡히므로, 열 때 서버의 세대 수(count, 읽기 약 21건)를 저장본과 비교해
 *     다르면 전체를 다시 받는다.
 *   · 백업 되살리기 뒤에는 settings/rosterSync 표시를 바꿔 모든 기기가 전체를 다시 받게 한다 (markRosterReset).
 *   · 그래도 어긋날 수 있는 경우에 대비해 7일마다 전체를 다시 받는다.
 * ⚠️ 명단 문서는 반드시 이 파일의 함수로만 쓸 것 — 쓰는 즉시 저장본에도 반영하고, updatedAt 을
 *    serverTimestamp() 로 남겨야 다른 기기가 바뀐 세대를 받아 간다. (기기 시계가 틀려도 기준이 어긋나지 않게 서버 시각)
 */
const COPY_VERSION = 1;
const FULL_EVERY_MS = 7 * 86_400_000;
const OVERLAP_MS = 2 * 60_000;      // 받는 기준 시각을 2분 앞당겨 겹치게 받음 (경계에서 빠지는 세대 없게)
const READY_WAIT_MS = 15_000;
const RECHECK_MS = 60 * 60_000;     // 오래 열어 둔 창도 1시간마다 세대 수를 다시 맞춰 봄 (다른 기기에서 지운 세대)

type Raw = Record<string, unknown>;

/** 명단 한 묶음 — 구독하는 화면들이 같은 묶음을 받으므로, 찾기표를 묶음마다 한 번만 만들 수 있음 */
export interface RosterSnap { readonly list: RosterUnit[] }

interface RosterState {
  agencyId: string;
  raw: Map<string, Raw>;          // 문서 원본 (시각 값은 ms) — 기기에 저장하는 것
  units: Map<string, RosterUnit>;
  syncedAt: number;
  fullAt: number;
  resetSeen: number;
  checkedAt: number;              // 서버 세대 수와 맞춰 본 때 (기기 시각)
  loaded: boolean;                // 기기 저장본을 다 읽어 넣었는지 (그 전엔 이 기기 수정을 바로 반영하지 않음)
  loadP: Promise<RosterCopy | null> | null;
  ready: boolean;                 // 서버와 맞춰졌는지
  emit: ((s: RosterSnap) => void) | null;
  restart: (() => void) | null;
  waiters: (() => void)[];
  saveTimer?: ReturnType<typeof setTimeout>;
  pubQueued: boolean;
}

/** 이 탭이 들고 있는 명단 (사무소 하나) — 구독이 끝나도 남겨 둬서 다시 열 때 바뀐 세대만 받음 */
let state: RosterState | null = null;

/** 이 탭에서 서버에 쓰는 중인 명단 쓰기 수 — 쓰는 중엔 세대 수가 잠깐 다를 수 있어 세대 수 비교를 미룸 */
let pendingWrites = 0;
async function tracked<T>(work: () => Promise<T>): Promise<T> {
  pendingWrites++;
  try { return await work(); } finally { pendingWrites--; }
}

function stateFor(agencyId: string): RosterState {
  if (state?.agencyId !== agencyId) {
    state = {
      agencyId, raw: new Map(), units: new Map(), syncedAt: 0, fullAt: 0, resetSeen: 0, checkedAt: 0,
      loaded: false, loadP: null, ready: false, emit: null, restart: null, waiters: [], pubQueued: false,
    };
  }
  return state;
}

const markRef = (agencyId: string) => doc(db, "agencies", agencyId, "settings", "rosterSync");

async function readResetMark(agencyId: string): Promise<number> {
  const snap = await getDoc(markRef(agencyId));
  const v = snap.exists() ? snap.data().resetAt : 0;
  return typeof v === "number" ? v : 0;
}

/** Firestore 문서 값 → 기기에 저장할 수 있는 값 (Timestamp 는 ms 숫자로) */
function plain(d: Raw): Raw {
  const o: Raw = {};
  for (const [k, v] of Object.entries(d)) o[k] = v instanceof Timestamp ? v.toMillis() : v;
  return o;
}

const updOf = (r: Raw | undefined): number => (typeof r?.updatedAt === "number" ? r.updatedAt : 0);

/** 받은 세대 하나 반영 — 이미 더 새 내용을 갖고 있으면(서버 확인 전인 이 기기의 수정 포함) 그대로 둠 */
function putRaw(st: RosterState, id: string, r: Raw): boolean {
  const cur = st.raw.get(id);
  const t = updOf(r);
  if (cur) {
    if (typeof cur.__localBase === "number") {
      if (t <= cur.__localBase) return false;
    } else if (t && t <= updOf(cur)) {
      return false;   // 같은 저장 시각 = 이미 가진 내용 (겹쳐 받은 세대) → 화면 다시 그리지 않음
    }
  }
  st.raw.set(id, r);
  st.units.set(id, fromDoc(id, r));
  if (t > st.syncedAt) st.syncedAt = t;
  return true;
}

/** 화면에 새 명단 보내기 — 한 번에 여러 세대가 바뀌어도 한 번만 */
function publish(st: RosterState) {
  if (st.pubQueued) return;
  st.pubQueued = true;
  queueMicrotask(() => {
    st.pubQueued = false;
    if (!st.emit) return;
    // 예전처럼 문서 id 순서로 (화면들이 받던 순서와 같게)
    const list = [...st.units.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    st.emit({ list });
  });
}

/** 기기에 저장 — 전체를 한 번이라도 받은 명단만 (일부만 받은 걸 저장하면 다음에 빠진 세대가 생김) */
function scheduleSave(st: RosterState, now = false) {
  if (st.saveTimer) clearTimeout(st.saveTimer);
  st.saveTimer = undefined;
  const go = () => {
    st.saveTimer = undefined;
    if (!st.fullAt || state !== st) return;
    void saveRosterCopy({
      v: COPY_VERSION, agencyId: st.agencyId, docs: [...st.raw.entries()],
      syncedAt: st.syncedAt, fullAt: st.fullAt, resetSeen: st.resetSeen, checkedAt: st.checkedAt,
    });
  };
  if (now) go(); else st.saveTimer = setTimeout(go, 3000);
}

function startRoster(agencyId: string, emit: (s: RosterSnap) => void, failed: (empty: RosterSnap) => void): Unsubscribe {
  const st = stateFor(agencyId);
  let alive = true;
  let inc: Unsubscribe | null = null;
  let counted = false;
  let checking = false;
  st.emit = emit;
  const recheck = setInterval(() => {
    if (alive && st.ready) { counted = false; void onServer(); }
  }, RECHECK_MS);

  const stopInc = () => { inc?.(); inc = null; };
  const stop = () => {
    alive = false;
    clearInterval(recheck);
    stopInc();
    if (state !== st) return;
    st.ready = false; st.emit = null; st.restart = null;
    if (st.saveTimer) scheduleSave(st, true);
  };
  const fail = (err: unknown) => {
    if (!alive) return;
    console.error("[roster] 명단 받기 실패:", err);
    stop();
    failed({ list: [] });   // 이미 보여준 명단은 live.ts 가 그대로 두고, 잠시 후 다시 연결함
  };

  /** 바뀐 세대만 실시간으로 받기 */
  const listen = () => {
    stopInc();
    const from = Timestamp.fromMillis(Math.max(0, st.syncedAt - OVERLAP_MS));
    inc = onSnapshot(
      query(col(agencyId), where("updatedAt", ">", from)),
      { includeMetadataChanges: true },
      snap => {
        if (!alive) return;
        let changed = false;
        for (const ch of snap.docChanges()) {
          // removed 는 무시 — 이 기기에서 고친 세대는 서버 시각이 정해질 때까지 조건에서 잠깐 빠졌다 돌아오므로 '삭제'가 아님
          if (ch.type === "removed") continue;
          if (putRaw(st, ch.doc.id, plain(ch.doc.data() as Raw))) changed = true;
        }
        if (changed) { publish(st); scheduleSave(st); }
        if (!snap.metadata.fromCache && !st.ready) void onServer();
      },
      fail,
    );
  };

  /** 명단 전체를 서버에서 받기 (처음·7일마다·세대 수가 다를 때·백업 되살린 뒤) */
  const full = async () => {
    stopInc();
    st.ready = false;
    const resetAt = await readResetMark(agencyId).catch(() => st.resetSeen);
    const snap = await getDocsFromServer(col(agencyId));
    if (!alive) return;
    st.raw = new Map();
    st.units = new Map();
    st.syncedAt = 0;
    for (const d of snap.docs) putRaw(st, d.id, plain(d.data() as Raw));
    st.fullAt = Date.now();
    st.checkedAt = st.fullAt;
    st.resetSeen = resetAt;
    st.loaded = true;
    counted = true;           // 방금 전체를 받았으니 세대 수 비교는 생략
    publish(st);
    scheduleSave(st, true);
    listen();
  };

  /**
   * 서버 세대 수와 비교 — true 같음 / false 다름(전체 다시 받아야 함) / null 지금은 비교 안 함.
   * 다른 기기가 막 추가한 세대가 아직 안 왔을 수 있어, 다르면 5초 뒤 한 번 더 세어 봄.
   */
  const countMatches = async (): Promise<boolean | null> => {
    for (let i = 0; i < 2; i++) {
      if (pendingWrites > 0) return null;
      const n = (await getCountFromServer(col(agencyId))).data().count;
      if (!alive || pendingWrites > 0) return null;
      if (n === st.raw.size) return true;
      if (i === 0) await new Promise(r => setTimeout(r, 5000));
      else console.info(`[roster] 세대 수가 달라 명단 전체를 다시 받음 (서버 ${n} / 기기 ${st.raw.size})`);
    }
    return false;
  };

  /** 서버와 맞춰졌을 때(처음·1시간마다) — 다른 기기에서 지운 세대가 있는지 세대 수로 확인 */
  const onServer = async () => {
    if (checking) return;
    checking = true;
    try {
      if (!counted) {
        counted = true;
        const ok = await countMatches().catch(e => { console.warn("[roster] 세대 수 확인 실패:", e); return null; });
        if (!alive) return;
        if (ok === false) {
          await full();
          return;              // 다시 연 실시간 받기가 서버와 맞춰지면 그때 준비 완료
        }
        if (ok) { st.checkedAt = Date.now(); scheduleSave(st); }
      }
      if (!alive) return;
      st.ready = true;
      st.waiters.splice(0).forEach(w => w());
    } catch (e) {
      fail(e);
    } finally {
      checking = false;
    }
  };

  st.restart = () => { if (alive) full().catch(fail); };

  void (async () => {
    try {
      if (!st.loaded) {
        const c = await (st.loadP ??= loadRosterCopy());
        if (!alive) return;
        if (!st.loaded) {
          st.loaded = true;
          if (c && c.agencyId !== agencyId) void clearRosterCopy();   // 다른 사무소 명단은 이 기기에서 지움
          else if (c && c.v === COPY_VERSION) {
            for (const [id, r] of c.docs) putRaw(st, id, r);
            st.syncedAt = Math.max(st.syncedAt, c.syncedAt);
            st.fullAt = c.fullAt;
            st.resetSeen = c.resetSeen;
            st.checkedAt = c.checkedAt || 0;
          }
        }
      }
      if (st.units.size) publish(st);   // 저장본부터 바로 보여주고, 바뀐 세대는 이어서 받음
      let needFull = !st.fullAt || Date.now() - st.fullAt > FULL_EVERY_MS;
      if (!needFull) {
        const mark = await readResetMark(agencyId).catch(() => st.resetSeen);
        needFull = mark !== st.resetSeen;
      }
      if (!alive) return;
      if (needFull) await full(); else listen();
    } catch (e) {
      fail(e);
    }
  })();

  return stop;
}

/** 명단 구독 — 묶음(snap)째로. 찾기표를 화면마다 다시 만들지 않으려는 곳(use-roster-unique)에서 씀 */
export function subscribeRosterSnap(agencyId: string, onChange: (s: RosterSnap) => void): Unsubscribe {
  return sharedSubscribe<RosterSnap>(`roster:${agencyId}`, (emit, failed) => startRoster(agencyId, emit, failed), onChange);
}

export function subscribeRoster(agencyId: string, onChange: (list: RosterUnit[]) => void): Unsubscribe {
  return subscribeRosterSnap(agencyId, s => onChange(s.list.slice()));
}

function waitReady(st: RosterState, ms: number): Promise<boolean> {
  if (st.ready) return Promise.resolve(true);
  return new Promise(resolve => {
    const done = () => { clearTimeout(timer); resolve(true); };
    const timer = setTimeout(() => { st.waiters = st.waiters.filter(w => w !== done); resolve(false); }, ms);
    st.waiters.push(done);
  });
}

/**
 * 명단 전체 — 서버와 맞춰진 명단이 있으면 그대로(읽기 0건).
 * 없으면 잠깐 구독해서(20분 유지) 맞춰질 때까지 기다리고, 그래도 안 되면 서버에서 읽음.
 * (매물·만기 저장 때마다 명단 전체를 서버에서 읽으면 한도가 바닥남)
 */
async function rosterNow(agencyId: string): Promise<RosterUnit[]> {
  const st = stateFor(agencyId);
  if (st.ready) return [...st.units.values()];
  const unsub = subscribeRoster(agencyId, () => {});
  try {
    if (await waitReady(st, READY_WAIT_MS) && state === st) return [...st.units.values()];
  } finally {
    unsub();
  }
  const snap = await getDocs(col(agencyId));
  return snap.docs.map(d => fromDoc(d.id, d.data() as Raw));
}

/**
 * 이 기기에서 쓴 내용을 서버 확인 전에 바로 명단(화면·저장본)에 반영 — 돌려주는 함수로 되돌림(쓰기 실패 시).
 * patch 가 null 이면 지우기.
 */
function localPatch(agencyId: string, id: string, patch: Raw | null): () => void {
  const st = state;
  if (!st || st.agencyId !== agencyId || !st.loaded) return () => {};
  const prev = st.raw.get(id);
  if (patch === null) {
    st.raw.delete(id);
    st.units.delete(id);
  } else {
    // __localBase: 이 수정 전의 서버 시각 — 그보다 새 내용이 서버에서 오기 전엔 이 수정을 덮어쓰지 않음
    const r: Raw = { ...(prev || {}), ...patch, __localBase: updOf(prev) };
    st.raw.set(id, r);
    st.units.set(id, fromDoc(id, r));
  }
  publish(st);
  scheduleSave(st);
  return () => {
    if (state !== st) return;
    if (prev) { st.raw.set(id, prev); st.units.set(id, fromDoc(id, prev)); }
    else { st.raw.delete(id); st.units.delete(id); }
    publish(st);
    scheduleSave(st);
  };
}

/** 세대 몇 칸 고치기 (merge) — 명단에 바로 반영, 실패하면 되돌림 */
async function mergeUnit(agencyId: string, id: string, data: Record<string, string>): Promise<void> {
  await tracked(async () => {
    const undo = localPatch(agencyId, id, data);
    try {
      await setDoc(doc(col(agencyId), id), { ...data, updatedAt: serverTimestamp() }, { merge: true });
    } catch (e) {
      undo();
      throw e;
    }
  });
}

/**
 * 백업 되살리기처럼 명단을 통째로 바꾼 뒤 — 모든 기기가 다음에 열 때 명단 전체를 다시 받게 표시.
 * (되살린 세대는 옛 저장 시각을 그대로 갖고 있어 '바뀐 세대'로 안 잡힘)
 */
export async function markRosterReset(agencyId: string): Promise<void> {
  await setDoc(markRef(agencyId), { resetAt: Date.now() }, { merge: true });
  const st = state;
  if (st?.agencyId !== agencyId) return;
  st.fullAt = 0;
  if (st.restart) st.restart();
  else void clearRosterCopy();
}

/** 한 칸만 고치기 (표에서 바로 쓰기) */
export async function updateRosterField(agencyId: string, id: string, field: RosterEditField, value: string): Promise<void> {
  await mergeUnit(agencyId, id, { [field]: value });
}

/** 이미 있는 세대에 고유번호만 채우기 */
export async function setRosterUniqueNo(agencyId: string, id: string, uniqueNo: string): Promise<void> {
  await mergeUnit(agencyId, id, { uniqueNo });
}

/** 여러 세대 한꺼번에 추가 (엑셀 올리기) — 400개씩 나눠 저장 */
export async function addRosterUnits(agencyId: string, list: Omit<RosterUnit, "id">[]): Promise<number> {
  return tracked(() => addRosterUnitsNow(agencyId, list));
}

async function addRosterUnitsNow(agencyId: string, list: Omit<RosterUnit, "id">[]): Promise<number> {
  for (let i = 0; i < list.length; i += 400) {
    const batch = writeBatch(db);
    const undos: (() => void)[] = [];
    for (const u of list.slice(i, i + 400)) {
      const ref = doc(col(agencyId));
      const data = { ...u, createdAt: u.createdAt || Date.now() };
      batch.set(ref, { ...data, updatedAt: serverTimestamp() });
      undos.push(localPatch(agencyId, ref.id, data));
    }
    try {
      await batch.commit();
    } catch (e) {
      undos.forEach(f => f());
      throw e;
    }
  }
  return list.length;
}

export async function deleteRosterUnit(agencyId: string, id: string): Promise<void> {
  await tracked(async () => {
    const undo = localPatch(agencyId, id, null);
    try {
      await deleteDoc(doc(col(agencyId), id));
    } catch (e) {
      undo();   // 직원 계정 등 지울 권한이 없으면 다시 보이게
      throw e;
    }
  });
}

type KeepSrc = { address: string; dong?: string; ho?: string; unitType?: string; area?: string; direction?: string; rooms?: string; uniqueNo?: string; landlordName?: string; landlordPhone?: string; ownerName?: string; ownerPhone?: string; tenantName?: string; tenantPhone?: string; endDate?: string; leaseEndDate?: string };

/**
 * 만기·매물에서 지우는 세대를 고객명단에 남겨 둔다 (건의 #198).
 * 명단에 같은 단지·동·호수가 이미 있으면 새로 만들지 않고, 비어 있는 칸(이름·연락처·만기일 등)만 채워 넣는다.
 */
export async function keepUnitsInRoster(agencyId: string, list: KeepSrc[]): Promise<void> {
  const have = new Map<string, { id: string; v: Partial<RosterUnit> }>();
  for (const u of await rosterNow(agencyId)) {
    // 복사본 — 아래에서 채운 칸을 표시하느라 고치므로, 화면들이 같이 쓰는 구독본은 건드리지 않게
    have.set(unitKey(u.complex, u.dong, u.ho), { id: u.id, v: { ...u } });
  }
  const add: Omit<RosterUnit, "id">[] = [];
  const fills: { id: string; data: Record<string, string> }[] = [];
  for (const c of list) {
    const complex = complexOf(c.address, c.dong, c.ho);
    const dh = dongHoOf(c.address, c.dong, c.ho);
    if (!complex || !dh.ho) continue;
    const key = unitKey(complex, dh.dong, dh.ho);
    const src: Record<string, string> = {
      unitType: c.unitType || "", area: c.area || "", direction: c.direction || "", rooms: c.rooms || "", uniqueNo: c.uniqueNo || "",
      ownerName: c.landlordName || c.ownerName || "", ownerPhone: c.landlordPhone || c.ownerPhone || "",
      tenantName: c.tenantName || "", tenantPhone: c.tenantPhone || "",
      leaseEndDate: c.endDate || c.leaseEndDate || "",
    };
    const ex = have.get(key);
    if (ex) {
      const data: Record<string, string> = {};
      for (const [k, val] of Object.entries(src)) {
        const cur = (ex.v as Record<string, unknown>)[k];
        if (val && !(typeof cur === "string" && cur.trim())) { data[k] = val; (ex.v as Record<string, unknown>)[k] = val; }
      }
      if (ex.id && Object.keys(data).length) fills.push({ id: ex.id, data });
      continue;
    }
    have.set(key, { id: "", v: { ...src } as Partial<RosterUnit> });
    add.push({ ...emptyRosterUnit(), complex, dong: dh.dong, ho: dh.ho, ...src, createdAt: Date.now() } as Omit<RosterUnit, "id">);
  }
  for (const f of fills) await mergeUnit(agencyId, f.id, f.data);
  if (add.length) await addRosterUnits(agencyId, add);
}

export async function keepUnitInRoster(agencyId: string, c: KeepSrc): Promise<void> {
  await keepUnitsInRoster(agencyId, [c]);
}

/**
 * 만기·매물 수정 화면에서 임대인·임차인을 고쳐 저장하면 고객명단 같은 세대에도 반영한다 (건의 #221).
 * 입력된 값만 덮어쓰고, 비어 있는 칸은 명단을 건드리지 않는다(clearEmpty면 비운 칸은 명단도 비움). 명단에 세대가 없으면 새로 만든다.
 */
export async function syncPeopleToRoster(agencyId: string, c: KeepSrc, clearEmpty = false): Promise<void> {
  const complex = complexOf(c.address, c.dong, c.ho);
  const dh = dongHoOf(c.address, c.dong, c.ho);
  if (!complex || !dh.ho) return;
  const key = unitKey(complex, dh.dong, dh.ho);
  const vals: Record<string, string> = {
    ownerName: c.landlordName || c.ownerName || "", ownerPhone: c.landlordPhone || c.ownerPhone || "",
    tenantName: c.tenantName || "", tenantPhone: c.tenantPhone || "",
  };
  const data: Record<string, string> = {};
  // clearEmpty(만기 관리): 수정 화면에서 일부러 비운 칸은 명단에서도 비운다 (건의 #221)
  const explicit: Record<string, string | undefined> = {
    ownerName: c.landlordName ?? c.ownerName, ownerPhone: c.landlordPhone ?? c.ownerPhone,
    tenantName: c.tenantName, tenantPhone: c.tenantPhone,
  };
  for (const [k, v] of Object.entries(vals)) {
    if (v.trim()) data[k] = v;
    else if (clearEmpty && explicit[k] === "") data[k] = "";
  }
  if (!Object.keys(data).length) return;
  for (const u of await rosterNow(agencyId)) {
    if (unitKey(u.complex, u.dong, u.ho) === key) {
      await mergeUnit(agencyId, u.id, data);
      return;
    }
  }
  await keepUnitsInRoster(agencyId, [c]);
}
