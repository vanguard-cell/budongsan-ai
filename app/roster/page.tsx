"use client";

/**
 * 고객명단 — 단지 한 곳의 세대를 엑셀 같은 표 하나로 (건의 #143)
 *
 * 한 줄 = 한 세대(동·호). 세 곳에서 모아 보여줌:
 *  - 매물관리에 있는 세대 → [매물] (누르면 그 매물로 이동)
 *  - 만기관리에 있는 세대 → [만기] (누르면 그 계약으로 이동)
 *  - 어디에도 없는 세대   → [명단] — 명부 엑셀로 올리고, 칸을 눌러 바로 고쳐 씀
 *
 * 명부 엑셀을 올리면 매물·만기·명단에 이미 있는 세대는 건너뛰고 없는 세대만 추가한다.
 */

import { useState, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import * as XLSX from "xlsx";
import { useAuth } from "@/lib/auth-context";
import { subscribeProperties, type Property } from "@/lib/properties-db";
import { subscribeContracts } from "@/lib/contracts-db";
import type { Contract } from "@/app/expiry/contracts";
import {
  subscribeRoster, updateRosterField, addRosterUnits, deleteRosterUnit, setRosterUniqueNo,
  complexKey, complexOf, unitKey, dongHoOf, emptyRosterUnit,
  type RosterUnit, type RosterEditField,
} from "@/lib/roster-db";
import { parseRosterFile, type ParsedRoster } from "./roster-import";
import { downloadVcf, type VcardContact } from "@/lib/vcard";
import { defaultRosterSms, loadRosterSms, saveRosterSms, rosterSmsHref, applyRemoteRosterSms, allRosterSms } from "./roster-sms";
import { subscribeRosterSms, saveRosterSmsRemote } from "@/lib/roster-sms-db";

const SHOW_FLOOR_COL = true;
const COMPLEX_STORAGE = "roster_complex";

interface Row {
  key: string;
  dong: string;
  ho: string;
  prop?: Property;
  contract?: Contract;
  roster?: RosterUnit;
}

type SourceFilter = "all" | "roster" | "prop" | "contract";

/** 호수 → 층 ("1201" → 12, "401" → 4, "비1022" → 지하) */
function floorOf(ho: string, isShop = false, shopByHundreds = false): string {
  if (/^(비|B|지하)/.test(ho)) return "지하";
  // "1024-1" 처럼 가지번호가 있으면 앞 번호만 기준
  const n = parseInt(ho.split("-")[0].replace(/\D/g, ""), 10);
  if (!isFinite(n) || n < 100) return "";
  // 상가는 1033호 = 1층 033호처럼 끝 세 자리가 호수
  // 상가는 지하·1·2·3층이 전부 — 그 밖의 호수는 '기타'로 모음
  // 단, 901호처럼 9층 호수가 있는 상가만 1001호 = 10층 01호 — 9층 다음만 10층 (건의 #230)
  if (isShop && !shopByHundreds) {
    const f = n >= 1000 ? Math.floor(n / 1000) : 0;
    return f >= 1 && f <= 3 ? String(f) : "";
  }
  return String(Math.floor(n / 100));
}
/** 층 — 고객명단에서 직접 고친 층·명부 엑셀 층 → 매물 등록 층 → 호수로 계산 순 (건의 #230) */
function floorOfRow(r: Row, isShop = false, shopByHundreds = false): string {
  const t = (r.roster?.floor?.trim() || r.prop?.floor?.trim() || "").replace(/\s|층/g, "");
  if (t) {
    if (/^(-|비|B|b|지하)/.test(t)) return "지하";
    const n = parseInt(t.replace(/\D/g, ""), 10);
    if (isFinite(n) && n > 0) return String(n);
  }
  return floorOf(r.ho, isShop, shopByHundreds);
}
/** 상가인데 901호 같은 9층 호수가 있을 때만 호수 앞자리 두 개가 층 (1001호 = 10층)
 *  9층이 없는 상가(예: 1001호부터 1층)는 1001호 = 1층 그대로 (건의 #230) */
function hasHundredsHo(rows: Row[]): boolean {
  return rows.some(r => {
    if (/^(비|B|지하)/.test(r.ho)) return false;
    const n = parseInt(r.ho.split("-")[0].replace(/\D/g, ""), 10);
    return isFinite(n) && n >= 900 && n <= 999;
  });
}
const hoNum = (ho: string) => {
  // "203-1"처럼 가지번호가 있으면 앞 번호(203)로 정렬 — 203호 바로 밑에 오게 (건의 #230)
  const n = parseInt(ho.split("-")[0].replace(/\D/g, ""), 10);
  // 지하는 일반 호수보다 앞, 지하끼리는 숫자 작은 순
  return /^(비|B|지하)/.test(ho) ? (isFinite(n) ? n : 0) - 1e7 : (isFinite(n) ? n : 0);
};
/** 가지번호 ("203-1" → 1, "203" → 0) */
const hoSub = (ho: string) => {
  const i = ho.indexOf("-");
  if (i < 0) return 0;
  const n = parseInt(ho.slice(i + 1).replace(/\D/g, ""), 10);
  return isFinite(n) ? n : 0;
};

/** 같은 세대에 여러 건이면 진행 중인 것, 그중 최신 */
function pickProp(a: Property | undefined, b: Property): Property {
  if (!a) return b;
  if ((a.status === "active") !== (b.status === "active")) return a.status === "active" ? a : b;
  return (b.createdAt || 0) > (a.createdAt || 0) ? b : a;
}
function pickContract(a: Contract | undefined, b: Contract): Contract {
  if (!a) return b;
  if ((a.status === "active") !== (b.status === "active")) return a.status === "active" ? a : b;
  return (b.endDate || "") > (a.endDate || "") ? b : a;
}

/** 화면에 보일 값 — 매물 → 만기 → 명단 순으로 먼저 있는 값 */
function view(r: Row) {
  const p = r.prop, c = r.contract, u = r.roster;
  const first = (...v: (string | undefined)[]) => v.find(x => x && x.trim()) || "";
  return {
    unitType: first(p?.unitType, c?.unitType, u?.unitType),
    area: first(p?.area, c?.area, u?.area),
    direction: first(p?.direction, c?.direction, u?.direction),
    ownerName: first(p?.ownerName, c?.landlordName, u?.ownerName),
    ownerPhone: first(p?.ownerPhone, c?.landlordPhone, u?.ownerPhone),
    owner2Name: u?.owner2Name || "",
    owner2Phone: u?.owner2Phone || "",
    tenantName: first(p?.tenantName, c?.tenantName, u?.tenantName),
    tenantPhone: first(p?.tenantPhone, c?.tenantPhone, u?.tenantPhone),
    leaseEndDate: first(p?.leaseEndDate, c?.endDate, u?.leaseEndDate).slice(0, 10),
    memo: u?.memo || "",
  };
}

/** 면적은 숫자면 소수점 2자리까지 (예: 84 → 84.00) */
const fmtArea = (v: string) => {
  const t = (v || "").trim();
  return /^\d+(\.\d+)?$/.test(t) ? Number(t).toFixed(2) : v;
};

const KINDS = ["상가", "오피스텔", "아파트"];

export default function RosterPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [properties, setProperties] = useState<Property[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [roster, setRoster] = useState<RosterUnit[]>([]);
  const [rosterLoaded, setRosterLoaded] = useState(false);

  const [complexPref, setComplexState] = useState<string>(() => {
    try { return localStorage.getItem(COMPLEX_STORAGE) || ""; } catch { return ""; }
  });
  const setComplex = (k: string) => {
    setComplexState(k);
    setDong("all");
    setFloor("all");
    try { localStorage.setItem(COMPLEX_STORAGE, k); } catch { /* 저장 불가 환경은 무시 */ }
  };
  const [dong, setDong] = useState<string>("all");
  const [floor, setFloor] = useState<string>("all");
  const [source, setSource] = useState<SourceFilter>("all");
  const [kind, setKind] = useState<string>("all");
  // 표 크기(폰에서 한눈에 보기): 1 = 보통, 0.7 = 작게, 0.5 = 더 작게
  const [tableZoom, setTableZoom] = useState(1);
  useEffect(() => {
    try { const z = Number(localStorage.getItem("rosterTableZoom")); if (z === 0.7 || z === 0.5) setTableZoom(z); } catch {}
  }, []);
  // 브라우저마다 zoom 안의 % 너비를 다르게 계산해서, 화면 폭을 px로 재서 직접 지정
  const tableWrapRef = useRef<HTMLDivElement>(null);
  const tableInnerRef = useRef<HTMLDivElement>(null);
  const [wrapW, setWrapW] = useState(0);
  const [innerH, setInnerH] = useState(0);
  useEffect(() => {
    const el = tableWrapRef.current;
    const inner = tableInnerRef.current;
    if (!el || !inner) return;
    const update = () => { setWrapW(el.clientWidth); setInnerH(inner.offsetHeight); };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    ro.observe(inner);
    window.addEventListener("resize", update);
    return () => { ro.disconnect(); window.removeEventListener("resize", update); };
  }, []);
  const cycleZoom = () => {
    const next = tableZoom === 1 ? 0.7 : tableZoom === 0.7 ? 0.5 : 1;
    setTableZoom(next);
    try { localStorage.setItem("rosterTableZoom", String(next)); } catch {}
  };
  const [query, setQuery] = useState("");
  // 통합 검색에서 넘어오면 그 단지·세대를 바로 보여줌 (건의 #212)
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const c = sp.get("complex"), q = sp.get("q");
    if (c) { setKind("all"); setComplex(c); }
    if (q) setQuery(q);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [preview, setPreview] = useState<{ parsed: ParsedRoster; fresh: ParsedRoster["units"]; inPropOrContract: number; inRoster: number; dupInFile: number; uniqueOnly: ParsedRoster["units"]; uniqueFill: { id: string; uniqueNo: string }[]; floorFill: { id: string; floor: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [selMode, setSelMode] = useState(false);   // 여러 줄 골라 지우기 (건의 #216)
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [smsEdit, setSmsEdit] = useState(false);   // 문자 문구 고치기 창 (건의 #196)
  const [, setSmsVer] = useState(0);              // 문구 저장 후 다시 그리기용
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!authLoading && !user) router.replace("/login?redirect=/roster");
  }, [authLoading, user, router]);

  useEffect(() => {
    if (!user) return;
    const u1 = subscribeProperties(user.agencyId, setProperties);
    const u2 = subscribeContracts(user.agencyId, list => setContracts(list));
    const u3 = subscribeRoster(user.agencyId, list => { setRoster(list); setRosterLoaded(true); });
    const u4 = subscribeRosterSms(user.agencyId, remote => {
      // 서버에 저장된 문구가 있을 때만 이 기기 저장분을 맞춤 (처음엔 이 기기 문구를 그대로 사용)
      if (Object.keys(remote).length > 0) { applyRemoteRosterSms(remote); setSmsVer(v => v + 1); }
    });
    return () => { u1(); u2(); u3(); u4(); };
  }, [user]);

  /* 단지 목록 — 동·호수가 있는 단지만 (세대 표를 만들 수 있는 곳) */
  const complexes = useMemo(() => {
    const m = new Map<string, { name: string; units: Set<string>; types: Map<string, number> }>();
    const add = (name: string, dong: string, ho: string, type?: string) => {
      if (!name || !ho) return;
      const k = complexKey(name);
      if (!m.has(k)) m.set(k, { name, units: new Set(), types: new Map() });
      const e = m.get(k)!;
      e.units.add(`${dong}|${ho}`);
      if (type) e.types.set(type, (e.types.get(type) || 0) + 1);
    };
    for (const p of properties) { const dh = dongHoOf(p.address, p.dong, p.ho); add(complexOf(p.address, p.dong, p.ho), dh.dong, dh.ho, p.propertyType); }
    for (const c of contracts) { const dh = dongHoOf(c.address, c.dong, c.ho); add(complexOf(c.address, c.dong, c.ho), dh.dong, dh.ho, c.propertyType); }
    for (const u of roster) add(u.complex, u.dong, u.ho);
    // 단지 종류 — 등록된 매물·만기의 유형 중 가장 많은 것, 없으면 단지 이름으로 짐작
    const kindOf = (name: string, types: Map<string, number>) => {
      const best = [...types.entries()].filter(([t]) => KINDS.includes(t)).sort((a, b) => b[1] - a[1])[0]?.[0];
      if (best) return best;
      return name.includes("상가") ? "상가" : name.includes("오피스텔") ? "오피스텔" : "아파트";
    };
    return [...m.entries()]
      .map(([key, v]) => ({ key, name: v.name, count: v.units.size, kind: kindOf(v.name, v.types) }))
      .sort((a, b) => a.name.localeCompare(b.name, "ko"));   // ㄱㄴㄷ 순 (건의 #215)
  }, [properties, contracts, roster]);

  // 고른 단지가 없으면 건의 #143 단지(12블럭 오피스텔), 그것도 없으면 세대가 가장 많은 단지
  const shownComplexes = useMemo(() => kind === "all" ? complexes : complexes.filter(c => c.kind === kind), [complexes, kind]);
  const complex = useMemo(() => {
    if (complexPref && shownComplexes.some(c => c.key === complexPref)) return complexPref;
    return (shownComplexes.find(c => c.key.includes("그랑파사쥬12블럭(오피스텔)")) || [...shownComplexes].sort((x, y) => y.count - x.count)[0])?.key || "";
  }, [shownComplexes, complexPref]);

  const complexName = shownComplexes.find(c => c.key === complex)?.name || "";
  const complexKind = shownComplexes.find(c => c.key === complex)?.kind || "";

  /* 선택한 단지의 세대 줄 */
  const allRows = useMemo(() => {
    const m = new Map<string, Row>();
    const row = (dong: string, ho: string) => {
      const k = unitKey(complex, dong, ho);
      if (!m.has(k)) m.set(k, { key: k, dong, ho });
      return m.get(k)!;
    };
    for (const p of properties) {
      if (complexKey(complexOf(p.address, p.dong, p.ho)) !== complex) continue;
      const dh = dongHoOf(p.address, p.dong, p.ho); if (!dh.ho) continue;
      const r = row(dh.dong, dh.ho);   // 동·호수 줄은 항상 남김
      if (p.status === "active") r.prop = pickProp(r.prop, p);   // 거래 끝난 매물은 '매물관리'로 표시하지 않음
    }
    for (const c of contracts) {
      if (complexKey(complexOf(c.address, c.dong, c.ho)) !== complex) continue;
      const dh = dongHoOf(c.address, c.dong, c.ho); if (!dh.ho) continue;
      const r = row(dh.dong, dh.ho);   // 동·호수 줄은 항상 남김
      if (c.status === "active") r.contract = pickContract(r.contract, c);   // 종료된 계약은 '만기관리'로 표시하지 않음
    }
    for (const u of roster) {
      if (complexKey(u.complex) !== complex) continue;
      const r = row(u.dong, u.ho); if (!r.roster) r.roster = u;
    }
    return [...m.values()].sort((a, b) =>
      (Number(a.dong) || 0) - (Number(b.dong) || 0) || hoNum(a.ho) - hoNum(b.ho) || hoSub(a.ho) - hoSub(b.ho));
  }, [properties, contracts, roster, complex]);

  const dongs = useMemo(() => [...new Set(allRows.map(r => r.dong))].sort((a, b) => (Number(a) || 0) - (Number(b) || 0)), [allRows]);

  // 상가 단지는 층별(지하·1층·2층…)로 나눠 보기
  const isShopComplex = complexName.includes("상가");
  const byHundreds = isShopComplex && hasHundredsHo(allRows);
  const floors = useMemo(() => {
    if (!isShopComplex) return [] as string[];
    const fl = (n: string) => (n === "지하" ? -1 : Number(n) || 0);
    const h = hasHundredsHo(allRows);
    return [...new Set(allRows.map(r => floorOfRow(r, true, h)))].sort((a, b) => fl(a) - fl(b));
  }, [allRows, isShopComplex]);

  const rows = useMemo(() => {
    const q = query.trim().replace(/\s+/g, "");
    const h = hasHundredsHo(allRows);
    return allRows.filter(r => {
      if (dong !== "all" && r.dong !== dong) return false;
      if (floor !== "all" && floorOfRow(r, true, h) !== floor) return false;
      if (source === "roster" && (r.prop || r.contract)) return false;
      if (source === "prop" && !r.prop) return false;
      if (source === "contract" && !r.contract) return false;
      if (q) {
        const v = view(r);
        const hay = [r.ho, `${r.dong}-${r.ho}`, v.ownerName, v.ownerPhone, v.owner2Name, v.owner2Phone, v.tenantName, v.tenantPhone, v.memo, v.unitType].join(" ").replace(/\s+/g, "");
        if (!hay.includes(q) && !hay.replace(/-/g, "").includes(q.replace(/-/g, ""))) return false;
      }
      return true;
    });
  }, [allRows, dong, floor, source, query]);

  const counts = useMemo(() => {
    const inDong = allRows.filter(r => dong === "all" || r.dong === dong);
    return {
      total: inDong.length,
      prop: inDong.filter(r => r.prop).length,
      contract: inDong.filter(r => r.contract).length,
      rosterOnly: inDong.filter(r => !r.prop && !r.contract).length,
    };
  }, [allRows, dong]);

  /* 명부 엑셀 올리기 */
  const onFile = async (file: File) => {
    setMsg("");
    try {
      const parsed = await parseRosterFile(file, complexName);
      if (!parsed.units.length) { setMsg("❌ 엑셀에서 동·호수를 찾지 못했어요. 맨 윗줄에 '동' 또는 '호수' 칸이 있는지 확인해 주세요."); return; }
      // 이미 있는 세대 (매물·만기·명단 — 모든 단지 기준)
      const inPC = new Set<string>();
      for (const p of properties) { const dh = dongHoOf(p.address, p.dong, p.ho); inPC.add(unitKey(complexOf(p.address, p.dong, p.ho), dh.dong, dh.ho)); }
      for (const c of contracts) { const dh = dongHoOf(c.address, c.dong, c.ho); inPC.add(unitKey(complexOf(c.address, c.dong, c.ho), dh.dong, dh.ho)); }
      const inR = new Map(roster.map(u => [unitKey(u.complex, u.dong, u.ho), u]));
      const seen = new Set<string>();
      let inPropOrContract = 0, inRoster = 0, dupInFile = 0;
      const fresh: ParsedRoster["units"] = [];
      // 이미 있는 세대라도 엑셀의 고유번호는 저장해 둠 (매물·만기 프린트에서 찾아 쓰기 위해)
      const uniqueOnly: ParsedRoster["units"] = [];
      const uniqueFill: { id: string; uniqueNo: string }[] = [];
      // 이미 명단에 있는 세대도 엑셀의 층으로 채움 (건의 #230)
      const floorFill: { id: string; floor: string }[] = [];
      for (const u of parsed.units) {
        const k = unitKey(u.complex, u.dong, u.ho);
        if (seen.has(k)) { dupInFile++; continue; }
        seen.add(k);
        const old = inR.get(k);
        // 엑셀에 적힌 층이 기준 — 이미 다른 층이 들어 있어도 엑셀 층으로 바꿈
        if (u.floor && old && (old.floor?.trim() || "") !== u.floor) floorFill.push({ id: old.id, floor: u.floor });
        if (inPC.has(k)) {
          inPropOrContract++;
          // 매물·만기에만 있는 세대도 엑셀의 층은 명단에 저장 (건의 #230)
          if ((u.uniqueNo || u.floor) && !old) uniqueOnly.push(u);
          else if (u.uniqueNo && old && !old.uniqueNo) uniqueFill.push({ id: old.id, uniqueNo: u.uniqueNo });
          continue;
        }
        if (old) {
          inRoster++;
          if (u.uniqueNo && !old.uniqueNo) uniqueFill.push({ id: old.id, uniqueNo: u.uniqueNo });
          continue;
        }
        fresh.push(u);
      }
      setPreview({ parsed, fresh, inPropOrContract, inRoster, dupInFile, uniqueOnly, uniqueFill, floorFill });
    } catch (e) {
      console.error("[roster] 엑셀 읽기 실패:", e);
      setMsg("❌ 엑셀 파일을 읽지 못했어요. .xlsx 파일인지 확인해 주세요.");
    }
  };

  const confirmUpload = async () => {
    if (!user || !preview) return;
    setBusy(true);
    try {
      const n = await addRosterUnits(user.agencyId, [...preview.fresh, ...preview.uniqueOnly].map(u => ({ ...u, createdAt: Date.now() })));
      for (const f of preview.uniqueFill) await setRosterUniqueNo(user.agencyId, f.id, f.uniqueNo);
      for (const f of preview.floorFill) await updateRosterField(user.agencyId, f.id, "floor", f.floor);
      const first = preview.fresh[0];
      if (first) setComplex(complexKey(first.complex));
      setMsg(`✅ ${preview.fresh.length}세대를 고객명단에 추가했어요.${n - preview.fresh.length + preview.uniqueFill.length > 0 ? ` (고유번호 ${n - preview.fresh.length + preview.uniqueFill.length}세대 저장)` : ""}${preview.floorFill.length ? ` (층 ${preview.floorFill.length}세대 채움)` : ""}`);
      setPreview(null);
    } catch (e) {
      console.error("[roster] 저장 실패:", e);
      setMsg("❌ 저장하지 못했어요. 잠시 후 다시 해 주세요.");
    } finally {
      setBusy(false);
    }
  };

  const saveCell = async (u: RosterUnit, field: RosterEditField, value: string) => {
    if (!user || (u[field] || "") === value) return;
    if (field === "dong") {
      value = value.trim().replace(/동$/, "");
      if (value === u.dong) return;
      if (value && allRows.some(r => r.key === unitKey(u.complex, value, u.ho))) { setMsg(`❌ ${value}동 ${u.ho}호는 이미 있어요.`); return; }
    }
    if (field === "ho") {
      value = value.trim().replace(/호$/, "");
      if (!value) { setMsg("❌ 호수는 비워둘 수 없어요."); return; }
      if (value === u.ho) return;
      if (allRows.some(r => r.key === unitKey(u.complex, u.dong, value))) { setMsg(`❌ ${value}호는 이미 있는 호수예요.`); return; }
    }
    try { await updateRosterField(user.agencyId, u.id, field, value); }
    catch (e) { console.error("[roster] 수정 실패:", e); setMsg("❌ 저장하지 못했어요. 다시 해 주세요."); }
  };

  // 층 칸도 같은 방식 — 매물·만기에만 있는 세대도 층을 적을 수 있음 (건의 #230)
  const saveCo = async (r: Row, field: "owner2Name" | "owner2Phone" | "floor", value: string) => {
    if (!user) return;
    try {
      if (r.roster) { await saveCell(r.roster, field, value); return; }
      if (!value.trim()) return;
      await addRosterUnits(user.agencyId, [{ ...emptyRosterUnit(), complex: complexName, dong: r.dong, ho: r.ho, [field]: value, createdAt: Date.now() }]);
    } catch (e) { console.error("[roster] 공동명의 저장 실패:", e); setMsg("❌ 저장하지 못했어요. 다시 해 주세요."); }
  };

  const removeUnit = async (u: RosterUnit) => {
    if (!user) return;
    if (!confirm(`${u.dong ? `${u.dong}동 ` : ""}${u.ho}호를 고객명단에서 지울까요?`)) return;
    try { await deleteRosterUnit(user.agencyId, u.id); }
    catch (e) { console.error("[roster] 삭제 실패:", e); setMsg("❌ 지우지 못했어요."); }
  };

  const togglePick = (id: string) => setPicked(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const exitSel = () => { setSelMode(false); setPicked(new Set()); };
  const removePicked = async () => {
    if (!user || !picked.size) return;
    if (!confirm(`고른 ${picked.size}줄을 고객명단에서 지울까요?`)) return;
    try { for (const id of picked) await deleteRosterUnit(user.agencyId, id); setMsg(`✅ ${picked.size}줄을 지웠어요.`); exitSel(); }
    catch (e) { console.error("[roster] 여러 줄 삭제 실패:", e); setMsg("❌ 지우지 못한 줄이 있어요. 다시 해 주세요."); }
  };

  /* 지금 보이는 표를 엑셀 장부로 받기 — 단지·동·호·면적·향·가격·메모·연락처 한 줄씩 (건의 #238) */
  const exportExcel = () => {
    // 숫자만 있는 금액은 숫자 칸으로 (엑셀에서 정렬·합계 가능), 그 밖엔 글자 그대로
    const num = (v?: string) => { const t = (v || "").replace(/,/g, "").trim(); return /^\d+(\.\d+)?$/.test(t) ? Number(t) : (v || ""); };
    const data = rows.map(r => {
      const v = view(r);
      const p = r.prop;
      const deal = p?.dealType || "";
      const memo = [p?.memo, v.memo].map(x => (x || "").trim()).filter(Boolean).join(" / ");
      return {
        "단지": complexName, "동": r.dong, "호수": r.ho, "층": floorOfRow(r, isShopComplex, byHundreds),
        "타입": v.unitType, "전용면적(㎡)": num(v.area), "향": v.direction,
        "거래": deal,
        "매매가(만원)": deal === "매매" ? num(p?.price) : "",
        "전세가(만원)": deal === "전세" ? num(p?.price) : "",
        "보증금(만원)": deal === "월세" ? num(p?.price) : "",
        "월세(만원)": deal === "월세" ? num(p?.monthly) : "",
        "메모": memo,
        "임대인": v.ownerName, "임대인 전화": v.ownerPhone, "공동명의": v.owner2Name, "공동명의 전화": v.owner2Phone,
        "임차인": v.tenantName, "임차인 전화": v.tenantPhone,
        "만기일": v.leaseEndDate, "등록 위치": [r.prop && "매물", r.contract && "만기", !r.prop && !r.contract && "명단"].filter(Boolean).join("·"),
      };
    });
    const ws = XLSX.utils.json_to_sheet(data);
    // 칸 너비 — 내용 길이에 맞추되 메모는 넓게, 너무 길면 자름
    const keys = data.length ? Object.keys(data[0]) : [];
    ws["!cols"] = keys.map(k => {
      const longest = Math.max(k.length * 2, ...data.map(d => String((d as Record<string, unknown>)[k] ?? "").length * 1.6));
      return { wch: Math.min(Math.max(Math.ceil(longest), 6), k === "메모" ? 60 : 24) };
    });
    // 맨 윗줄 고정 + 칸마다 거르기(필터) 단추
    if (keys.length) {
      ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: data.length, c: keys.length - 1 } }) };
      ws["!freeze"] = { xSplit: 0, ySplit: 1 };
    }
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "장부");
    XLSX.writeFile(wb, `장부_${complexName.replace(/[\\/:*?"<>|]/g, "")}${dong !== "all" ? `_${dong}동` : ""}.xlsx`);
  };

  /* 지금 보이는 표의 전화번호 → 폰 연락처 파일 (같은 번호는 1번만) */
  const exportContacts = () => {
    const seen = new Set<string>();
    const list: VcardContact[] = [];
    for (const r of rows) {
      const v = view(r);
      const where = [complexName, r.dong && `${r.dong}동`, r.ho && `${r.ho}호`].filter(Boolean).join(" ");
      for (const [name, phone, role] of [[v.ownerName, v.ownerPhone, "임대인"], [v.owner2Name, v.owner2Phone, "공동명의"], [v.tenantName, v.tenantPhone, "임차인"]]) {
        const digits = (phone || "").replace(/\D/g, "");
        if (digits.length < 8 || seen.has(digits)) continue;
        seen.add(digits);
        list.push({ name: [name || role, where].filter(Boolean).join(" "), phone: phone.trim(), note: role });
      }
    }
    if (list.length === 0) { setMsg("내보낼 전화번호가 없어요."); return; }
    downloadVcf(list, "고객명단_연락처.vcf");
  };

  if (authLoading || !user) return <div className="min-h-screen flex items-center justify-center text-gray-400 text-sm">불러오는 중…</div>;

  const isOwner = user.role === "owner";
  const smsBody = loadRosterSms(complexKind);   // 문자 버튼에 미리 넣을 문구 (단지 종류별)

  return (
    <div className="w-full">
      <section className="flex flex-col md:flex-row md:justify-between md:items-end gap-4 mb-5">
        <div>
          <h2 className="flex items-center gap-2 text-2xl sm:text-3xl font-bold text-gray-900 dark:text-gray-100">
            <span className="material-symbols-outlined text-[var(--brand-blue)] dark:text-blue-400" style={{ fontSize: "2rem" }}>table_view</span>
            고객명단
          </h2>
          <p className="text-sm text-gray-500 dark:text-gray-400 mt-1.5">
            단지 세대별로 매물·만기·명부를 한 표에 — [명단] 줄은 칸을 눌러 바로 고쳐 쓰세요
          </p>
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          {isOwner && (selMode ? (
            <>
              <button onClick={() => setPicked(new Set(rows.flatMap(r => r.roster ? [r.roster.id] : [])))}
                className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-slate-800 whitespace-nowrap">모두 고르기</button>
              <button onClick={removePicked} disabled={!picked.size}
                className="px-3 py-2 rounded-lg text-xs font-semibold text-white bg-red-500 hover:bg-red-600 whitespace-nowrap disabled:opacity-40">{picked.size}줄 삭제</button>
              <button onClick={exitSel}
                className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-slate-800 whitespace-nowrap">취소</button>
            </>
          ) : (
            <>
              {/* 건건이 골라 지우기 = 선택 삭제, 보이는 줄 한꺼번에 = 일괄삭제 (건의 #231) */}
              <button onClick={() => setSelMode(true)}
                className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 flex items-center gap-1.5 whitespace-nowrap">
                <span className="material-symbols-outlined text-base">checklist</span>선택 삭제
              </button>
              <button onClick={() => { setPicked(new Set(rows.flatMap(r => r.roster ? [r.roster.id] : []))); setSelMode(true); }}
                disabled={!rows.some(r => r.roster)}
                title="지금 보이는 명단 줄을 모두 골라요 — 빨간 삭제 버튼을 눌러야 지워져요"
                className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40">
                <span className="material-symbols-outlined text-base">delete_sweep</span>일괄삭제
              </button>
            </>
          ))}
          <button onClick={exportExcel} disabled={!rows.length}
            title="지금 보이는 단지 명단을 단지·동·호·가격·메모·연락처가 한 줄씩 들어간 엑셀 장부로 받아요"
            className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40">
            <span className="material-symbols-outlined text-base">download</span>엑셀 장부 받기
          </button>
          <button onClick={exportContacts} disabled={!rows.length}
            title="지금 보이는 명단의 전화번호를 폰 연락처로 가져올 수 있는 파일을 받아요"
            className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-300 bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40">
            <span className="material-symbols-outlined text-base">contacts</span>연락처 내보내기
          </button>
          <button onClick={() => fileRef.current?.click()}
            className="px-3 py-2 rounded-lg text-xs font-semibold text-white bg-[var(--brand-blue,#2383E2)] hover:opacity-90 flex items-center gap-1.5">
            <span className="material-symbols-outlined text-base">upload_file</span>명부 엑셀 올리기
          </button>
          <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden"
            onChange={e => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ""; }} />
        </div>
      </section>

      {msg && (
        <div className="mb-3 text-sm px-3 py-2 rounded-lg bg-[var(--tint-gray-bg)] border border-[var(--tint-gray-bd)] text-gray-700 dark:text-gray-200 flex items-start gap-2">
          <span className="flex-1">{msg}</span>
          <button onClick={() => setMsg("")} className="text-gray-400 hover:text-gray-600" aria-label="닫기">✕</button>
        </div>
      )}

      {/* 단지 · 동 · 보기 */}
      <div className="flex flex-col gap-2 mb-3">
        <div className="flex flex-wrap gap-1">
          {["all", ...KINDS].map(k => (
            <button key={k} onClick={() => { setKind(k); setDong("all"); setFloor("all"); }}
              className={`px-3 py-1 rounded-full text-xs border whitespace-nowrap ${kind === k ? "bg-gray-900 text-white border-gray-900 dark:bg-gray-100 dark:text-gray-900" : "border-gray-200 dark:border-slate-700 text-gray-600 dark:text-gray-300"}`}>
              {k === "all" ? "전체" : k}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2 items-center">
          <select value={complex} onChange={e => setComplex(e.target.value)}
            className="max-w-full border border-gray-200 dark:border-slate-700 rounded-lg px-2.5 py-2 text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-gray-100">
            {shownComplexes.length === 0 && <option value="">단지 없음</option>}
            {shownComplexes.map(c => <option key={c.key} value={c.key}>{c.name} ({c.count}세대)</option>)}
          </select>
          <input value={query} onChange={e => setQuery(e.target.value)} placeholder="호수·이름·전화 검색"
            className="flex-1 min-w-[10rem] border border-gray-200 dark:border-slate-700 rounded-lg px-2.5 py-2 text-sm bg-white dark:bg-slate-900 text-gray-900 dark:text-gray-100" />
        </div>
        {dongs.length > 1 && (
          <div className="flex flex-wrap gap-1">
            {["all", ...dongs].map(d => (
              <button key={d} onClick={() => setDong(d)}
                className={`px-2.5 py-1 rounded-full text-xs border ${dong === d ? "bg-gray-900 text-white border-gray-900 dark:bg-gray-100 dark:text-gray-900" : "border-gray-200 dark:border-slate-700 text-gray-600 dark:text-gray-300"}`}>
                {d === "all" ? "전체 동" : d ? `${d}동` : "동 없음"}
              </button>
            ))}
          </div>
        )}
        {floors.length > 1 && (
          <div className="flex flex-wrap gap-1">
            {["all", ...floors].map(f => (
              <button key={f} onClick={() => setFloor(f)}
                className={`px-2.5 py-1 rounded-full text-xs border whitespace-nowrap ${floor === f ? "bg-gray-900 text-white border-gray-900 dark:bg-gray-100 dark:text-gray-900" : "border-gray-200 dark:border-slate-700 text-gray-600 dark:text-gray-300"}`}>
                {f === "all" ? "전체 층" : f === "" ? "기타" : f === "지하" ? "지하" : `${f}층`}
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap gap-1">
          {([
            ["all", `전체 ${counts.total}`],
            ["prop", `매물 ${counts.prop}`],
            ["contract", `만기 ${counts.contract}`],
            ["roster", `명단만 ${counts.rosterOnly}`],
          ] as [SourceFilter, string][]).map(([k, label]) => (
            <button key={k} onClick={() => setSource(k)}
              className={`px-2.5 py-1 rounded-full text-xs border ${source === k ? "bg-[var(--tint-blue-bg)] text-[var(--tint-blue-tx)] border-[var(--tint-blue-bd)] font-semibold" : "border-gray-200 dark:border-slate-700 text-gray-600 dark:text-gray-300"}`}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* 표 */}
      <div className="flex justify-end gap-1.5 mb-1.5">
        {complexKind && (
          <button onClick={() => setSmsEdit(true)} title={`${complexKind} 명단에서 문자 보낼 때 미리 들어갈 문구`}
            className="px-2.5 py-1 rounded-full text-xs border whitespace-nowrap border-gray-200 dark:border-slate-700 text-gray-600 dark:text-gray-300 flex items-center gap-1">
            <span className="material-symbols-outlined" style={{ fontSize: "0.95rem" }}>sms</span>문자 문구
          </button>
        )}
        <button onClick={cycleZoom}
          className="px-2.5 py-1 rounded-full text-xs border whitespace-nowrap border-gray-200 dark:border-slate-700 text-gray-600 dark:text-gray-300">
          🔍 표 크기: {tableZoom === 1 ? "보통" : tableZoom === 0.7 ? "작게" : "더 작게"}
        </button>
      </div>
      <div ref={tableWrapRef} className="relative max-w-none overflow-auto max-h-[calc(100dvh-9rem)] -mx-6 sm:-mx-10 lg:-mx-24 border-y border-[var(--sidebar-bd)] bg-white dark:bg-slate-900">
       {/* zoom은 갤럭시 멀티뷰 등에서 폭이 틀어져서 transform으로 축소 */}
       <div style={tableZoom === 1 ? undefined : { height: innerH ? innerH * tableZoom : undefined }}>
       <div ref={tableInnerRef} className={tableZoom === 1 ? undefined : "absolute top-0 left-0"} style={tableZoom === 1 ? undefined : { transform: `scale(${tableZoom})`, transformOrigin: "top left", width: wrapW ? wrapW / tableZoom : undefined }}>
        <table className="w-max min-w-full border-collapse text-[13px]">
          <thead>
            <tr className="border-b border-[var(--sidebar-bd)] text-[12px] text-gray-400 dark:text-gray-500 text-left">
              <th className="font-medium px-2 py-2.5 w-[70px] sticky top-0 left-0 z-30 bg-white dark:bg-slate-900">동</th>
              <th className="font-medium px-2 py-2.5 w-[70px] sticky top-0 left-[70px] z-30 bg-white dark:bg-slate-900 border-r border-[var(--sidebar-bd)]">호수</th>
              {/* 층 칸 다시 표시 (건의 #230, 이전 #174에서 숨겼음) */}
              {SHOW_FLOOR_COL && <th className="font-medium px-2 py-2.5 w-[56px] whitespace-nowrap sticky top-0 z-20 bg-white dark:bg-slate-900">층</th>}
              <th className="font-medium px-2 py-2.5 w-[56px] sticky top-0 z-20 bg-white dark:bg-slate-900">타입</th>
              <th className="font-medium px-2 py-2.5 w-[70px] sticky top-0 z-20 bg-white dark:bg-slate-900">면적㎡</th>
              <th className="font-medium px-2 py-2.5 w-[56px] sticky top-0 z-20 bg-white dark:bg-slate-900">향</th>
              <th className="font-medium px-2 py-2.5 w-[76px] sticky top-0 z-20 bg-white dark:bg-slate-900">임대인</th>
              <th className="font-medium px-2 py-2.5 w-[128px] sticky top-0 z-20 bg-white dark:bg-slate-900">임대인 전화</th>
              <th className="font-medium px-2 py-2.5 w-[76px] whitespace-nowrap sticky top-0 z-20 bg-white dark:bg-slate-900">공동명의</th>
              <th className="font-medium px-2 py-2.5 w-[128px] whitespace-nowrap sticky top-0 z-20 bg-white dark:bg-slate-900">공동명의 전화</th>
              <th className="font-medium px-2 py-2.5 w-[76px] sticky top-0 z-20 bg-white dark:bg-slate-900">임차인</th>
              <th className="font-medium px-2 py-2.5 w-[128px] sticky top-0 z-20 bg-white dark:bg-slate-900">임차인 전화</th>
              <th className="font-medium px-2 py-2.5 w-[104px] sticky top-0 z-20 bg-white dark:bg-slate-900">만기일</th>
              <th className="font-medium px-2 py-2.5 w-[110px] sticky top-0 z-20 bg-white dark:bg-slate-900">등록 위치</th>
              <th className="font-medium px-2 py-2.5 w-[130px] sticky top-0 z-20 bg-white dark:bg-slate-900">메모</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(r => {
              const v = view(r);
              const u = r.roster;
              const editable = !!u && !r.prop && !r.contract;   // 명부에만 있는 세대만 표에서 바로 고침
              // 동·호수 칸 색: 매물관리 = 초록, 만기관리 = 분홍 (둘 다 있으면 파랑)
              const idTint = r.prop
                ? "bg-green-200 text-green-900 dark:bg-green-800/60 dark:text-green-100"
                : r.contract ? "bg-pink-200 text-pink-900 dark:bg-pink-500/30 dark:text-pink-100" : "";
              const cell = (field: RosterEditField, value: string, opts?: { phone?: boolean; date?: boolean; area?: boolean }) => {
                const inner = editable && u
                  ? <EditCell value={opts?.area ? fmtArea(u[field] || "") : (u[field] || "")} onSave={val => saveCell(u, field, val)} phone={opts?.phone} date={opts?.date} />
                  : <span className="block truncate px-1.5">{value || <span className="text-gray-300 dark:text-gray-600">—</span>}</span>;
                const tel = opts?.phone ? value.replace(/[^\d+]/g, "") : "";
                if (tel.length < 8) return inner;
                return (
                  <div className="flex items-center gap-0.5">
                    <div className="min-w-0 flex-1">{inner}</div>
                    <a href={`tel:${tel}`} title="전화 걸기" aria-label="전화 걸기" className="shrink-0 leading-none text-[var(--tint-blue-tx)]">
                      <span className="material-symbols-outlined" style={{ fontSize: "1.1rem" }}>call</span>
                    </a>
                    <a href={rosterSmsHref(tel, smsBody)} title="문자 보내기" aria-label="문자 보내기" className="shrink-0 leading-none text-[var(--tint-green-tx)]">
                      <span className="material-symbols-outlined" style={{ fontSize: "1.1rem" }}>sms</span>
                    </a>
                  </div>
                );
              };
              // 공동명의 칸: 매물·만기에 있는 세대도 여기서 바로 적을 수 있음 (명단에 없으면 새로 만들어 저장)
              const cell2 = (field: "owner2Name" | "owner2Phone", value: string, phone?: boolean) => (
                <div className="flex items-center gap-0.5">
                  <div className="min-w-0 flex-1">
                    <EditCell value={value} onSave={val => saveCo(r, field, val)} phone={phone} />
                  </div>
                  {phone && value.replace(/[^\d+]/g, "").length >= 8 && (
                    <a href={`tel:${value.replace(/[^\d+]/g, "")}`} title="전화 걸기" aria-label="전화 걸기" className="shrink-0 leading-none text-[var(--tint-blue-tx)]">
                      <span className="material-symbols-outlined" style={{ fontSize: "1.1rem" }}>call</span>
                    </a>
                  )}
                </div>
              );
              return (
                <tr key={r.key} className="border-b border-[var(--sidebar-bd)] last:border-0 hover:bg-[var(--tint-gray-bg)]">
                  <td className={`px-2 py-1.5 tabular-nums sticky left-0 z-10 ${idTint ? idTint + " font-semibold" : "bg-white dark:bg-slate-900 text-gray-500 dark:text-gray-400"}`}>{editable && u ? <EditCell value={u.dong} onSave={val => saveCell(u, "dong", val)} /> : (r.dong || "—")}</td>
                  <td className={`px-2 py-1.5 tabular-nums font-semibold sticky left-[70px] z-10 border-r border-[var(--sidebar-bd)] ${idTint || "bg-white dark:bg-slate-900 text-gray-900 dark:text-gray-100"}`}>
                    {editable && u ? <EditCell value={u.ho} onSave={val => saveCell(u, "ho", val)} /> : r.ho}
                  </td>
                  {/* 층은 눌러서 직접 적을 수 있음 — 안 적으면 호수로 계산한 층을 흐리게 보여줌 (건의 #230) */}
                  {SHOW_FLOOR_COL && <td className="px-1 py-1.5 tabular-nums whitespace-nowrap text-gray-700 dark:text-gray-300 max-w-0">
                    <EditCell value={r.roster?.floor?.trim() || ""} placeholder={floorLabel(floorOfRow(r, isShopComplex, byHundreds))} onSave={val => saveCo(r, "floor", val)} />
                  </td>}
                  <td className="px-1 py-1.5 text-gray-700 dark:text-gray-300 max-w-0">{cell("unitType", v.unitType)}</td>
                  <td className="px-1 py-1.5 tabular-nums text-gray-700 dark:text-gray-300 max-w-0">{cell("area", fmtArea(v.area), { area: true })}</td>
                  <td className="px-1 py-1.5 text-gray-700 dark:text-gray-300 max-w-0">{cell("direction", v.direction)}</td>
                  <td className="px-1 py-1.5 text-gray-900 dark:text-gray-100 max-w-0">{cell("ownerName", v.ownerName)}</td>
                  <td className="px-1 py-1.5 tabular-nums text-gray-700 dark:text-gray-300 max-w-0">{cell("ownerPhone", v.ownerPhone, { phone: true })}</td>
                  <td className="px-1 py-1.5 text-gray-900 dark:text-gray-100 max-w-0">{cell2("owner2Name", v.owner2Name)}</td>
                  <td className="px-1 py-1.5 tabular-nums text-gray-700 dark:text-gray-300 max-w-0">{cell2("owner2Phone", v.owner2Phone, true)}</td>
                  <td className="px-1 py-1.5 text-gray-900 dark:text-gray-100 max-w-0">{cell("tenantName", v.tenantName)}</td>
                  <td className="px-1 py-1.5 tabular-nums text-gray-700 dark:text-gray-300 max-w-0">{cell("tenantPhone", v.tenantPhone, { phone: true })}</td>
                  <td className="px-1 py-1.5 tabular-nums text-gray-700 dark:text-gray-300 max-w-0">{cell("leaseEndDate", v.leaseEndDate, { date: true })}</td>
                  <td className="px-2 py-1.5">
                    <div className="flex flex-wrap gap-1 items-center">
                      {r.prop && (
                        <button onClick={() => router.push(`/properties?pid=${r.prop!.id}&open=1`)} title="매물관리에서 보기"
                          className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-green-200 text-green-900 dark:bg-green-800/60 dark:text-green-100 border border-green-400 dark:border-green-600 whitespace-nowrap">매물관리</button>
                      )}
                      {r.contract && (
                        <button onClick={() => router.push(`/expiry?focus=${r.contract!.id}`)} title="만기관리에서 보기"
                          className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-pink-200 text-pink-900 dark:bg-pink-500/30 dark:text-pink-100 border border-pink-400 dark:border-pink-500 whitespace-nowrap">만기관리</button>
                      )}
                      {!r.prop && !r.contract && (
                        <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-[var(--tint-gray-bg)] text-gray-600 dark:text-gray-300 border border-gray-300 dark:border-slate-600 whitespace-nowrap">명단</span>
                      )}
                      {u && isOwner && selMode && (
                        <input type="checkbox" checked={picked.has(u.id)} onChange={() => togglePick(u.id)} aria-label="지울 줄 고르기" className="w-4 h-4 accent-red-500" />
                      )}
                      {u && isOwner && !selMode && (
                        <button onClick={() => removeUnit(u)} title="고객명단에서 지우기" aria-label="고객명단에서 지우기"
                          className="text-gray-300 hover:text-red-500 dark:text-gray-600 text-xs px-0.5">✕</button>
                      )}
                    </div>
                  </td>
                  <td className="px-1 py-1.5 text-gray-700 dark:text-gray-300 max-w-0">
                    {editable && u
                      ? <EditCell value={u.memo} onSave={val => saveCell(u, "memo", val)} />
                      : <span className="block truncate px-1.5 text-gray-400 dark:text-gray-500">{r.prop || r.contract ? "매물·만기 화면에서" : ""}</span>}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr><td colSpan={SHOW_FLOOR_COL ? 15 : 14} className="px-3 py-10 text-center text-sm text-gray-400">
                {!rosterLoaded ? "불러오는 중…" : allRows.length === 0
                  ? "이 단지에 동·호수가 있는 세대가 없어요. 명부 엑셀을 올려 보세요."
                  : "조건에 맞는 세대가 없어요."}
              </td></tr>
            )}
          </tbody>
        </table>
       </div>
       </div>
      </div>
      <p className="text-[11px] text-gray-400 dark:text-gray-500 mt-2">
        매물·만기에 있는 세대는 각 화면에서 고쳐 주세요 (여기서는 보기만). 세대 표시는 매물 → 만기 → 명단 순으로 먼저 있는 정보를 보여줘요.
      </p>

      {preview && (
        <UploadPreview
          preview={preview}
          busy={busy}
          onCancel={() => setPreview(null)}
          onConfirm={confirmUpload}
        />
      )}

      {smsEdit && complexKind && (
        <SmsTemplateEditor kind={complexKind} onClose={() => setSmsEdit(false)} onSaved={() => { setSmsVer(v => v + 1); if (user) saveRosterSmsRemote(user.agencyId, allRosterSms()).catch(() => {}); }} />
      )}
    </div>
  );
}

/** 칸을 눌러 바로 고쳐 쓰기 — Enter·칸 밖 누르기 = 저장, Esc = 취소 */
const floorLabel = (f: string) => f === "" ? "" : f === "지하" ? "지하" : `${f}층`;

function EditCell({ value, onSave, phone, date, placeholder }: { value: string; onSave: (v: string) => void; phone?: boolean; date?: boolean; placeholder?: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const cancelled = useRef(false);

  const finish = () => {
    setEditing(false);
    if (cancelled.current) { cancelled.current = false; return; }
    let v = draft.trim();
    if (phone) {
      const d = v.replace(/\D/g, "");
      if (d.length === 11) v = `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
      else if (d.length === 10) v = `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
    }
    if (v !== value) onSave(v);
  };

  if (!editing) {
    return (
      <button type="button" onClick={() => { setDraft(value); setEditing(true); }}
        className="block w-full text-left truncate px-1.5 py-0.5 rounded border border-dashed border-[var(--sidebar-bd)] hover:bg-[var(--tint-blue-bg)] min-h-[1.5rem]" title={value || "눌러서 입력"}>
        {value || (placeholder ? <span className="text-gray-400 dark:text-gray-500">{placeholder}</span> : <span className="text-gray-300 dark:text-gray-600">+</span>)}
      </button>
    );
  }
  return (
    <input autoFocus type={date ? "date" : phone ? "tel" : "text"} value={draft}
      onChange={e => setDraft(e.target.value)}
      onBlur={finish}
      onKeyDown={e => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") { cancelled.current = true; (e.target as HTMLInputElement).blur(); }
      }}
      className="w-full px-1.5 py-0.5 rounded border border-[var(--tint-blue-tx2)] bg-white dark:bg-slate-800 text-gray-900 dark:text-gray-100 outline-none text-[13px]" />
  );
}

function UploadPreview({ preview, busy, onCancel, onConfirm }: {
  preview: { parsed: ParsedRoster; fresh: ParsedRoster["units"]; inPropOrContract: number; inRoster: number; dupInFile: number; uniqueOnly: ParsedRoster["units"]; uniqueFill: { id: string; uniqueNo: string }[]; floorFill: { id: string; floor: string }[] };
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { parsed, fresh, inPropOrContract, inRoster, dupInFile, uniqueOnly, uniqueFill, floorFill } = preview;
  const uniqueCount = uniqueOnly.filter(u => u.uniqueNo).length + uniqueFill.length;
  const floorCount = floorFill.length + uniqueOnly.filter(u => u.floor).length;
  const complexes = [...new Set(parsed.units.map(u => u.complex))];
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center" onClick={onCancel}>
      <div className="bg-white dark:bg-slate-900 w-full sm:max-w-md rounded-t-2xl sm:rounded-xl shadow-2xl max-h-[calc(100dvh-3rem)] sm:max-h-[90vh] overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
        <h3 className="text-base font-bold text-gray-900 dark:text-gray-100">명부 엑셀 확인</h3>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 break-keep">{complexes.join(", ") || "단지 이름 없음"}</p>

        <div className="grid grid-cols-2 gap-2 mt-4 text-sm">
          <Stat label="엑셀 세대" value={parsed.units.length} />
          <Stat label="새로 추가" value={fresh.length} strong />
          <Stat label="이미 매물·만기에 있음" value={inPropOrContract} />
          <Stat label="이미 명단에 있음" value={inRoster} />
          {uniqueCount > 0 && <Stat label="고유번호만 저장" value={uniqueCount} strong />}
          {floorCount > 0 && <Stat label="층 채우기" value={floorCount} strong />}
        </div>
        {(dupInFile > 0 || parsed.skipped > 0) && (
          <p className="text-[11px] text-gray-500 mt-2">
            {dupInFile > 0 && `엑셀 안에서 겹치는 호수 ${dupInFile}줄 · `}
            {parsed.skipped > 0 && `동·호수가 없어 건너뛴 줄 ${parsed.skipped}줄`}
          </p>
        )}
        <p className="text-[11px] text-gray-400 mt-2">읽은 칸: {parsed.columns.join(", ")}</p>

        {fresh.length > 0 && (
          <div className="mt-3 text-xs text-gray-600 dark:text-gray-300 bg-[var(--tint-gray-bg)] rounded-lg p-2.5 max-h-32 overflow-y-auto break-keep">
            {fresh.map(u => (u.dong ? `${u.dong}-${u.ho}` : u.ho)).join(", ")}
          </div>
        )}

        <div className="flex gap-2 mt-5">
          <button onClick={onCancel} className="flex-1 py-2.5 rounded-lg text-sm font-semibold bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-gray-300">취소</button>
          <button onClick={onConfirm} disabled={busy || fresh.length + uniqueCount + floorCount === 0}
            className="flex-1 py-2.5 rounded-lg text-sm font-semibold text-white bg-[var(--brand-blue,#2383E2)] disabled:opacity-40">
            {busy ? "저장 중…" : fresh.length ? `${fresh.length}세대 추가${uniqueCount ? " + 고유번호 저장" : ""}${floorCount ? " + 층" : ""}` : uniqueCount ? `고유번호${floorCount ? "·층" : ""} 저장` : floorCount ? `층 ${floorCount}세대 채우기` : "추가할 세대 없음"}
          </button>
        </div>
      </div>
    </div>
  );
}

/** 고객명단 문자 문구 고치기 (건의 #196) — 저장하면 사무소 모든 기기에 적용 (건의 #201) */
function SmsTemplateEditor({ kind, onClose, onSaved }: { kind: string; onClose: () => void; onSaved: () => void }) {
  const [text, setText] = useState(() => loadRosterSms(kind));
  const def = defaultRosterSms(kind);
  const save = () => { saveRosterSms(kind, text); onSaved(); onClose(); };
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="bg-white dark:bg-slate-900 w-full sm:max-w-md rounded-t-2xl sm:rounded-xl shadow-2xl max-h-[calc(100dvh-3rem)] sm:max-h-[90vh] overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
        <h3 className="text-base font-bold text-gray-900 dark:text-gray-100">{kind} 문자 문구</h3>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-1 break-keep">
          {kind} 명단에서 문자 버튼을 누르면 이 문구가 미리 들어가요. 고쳐서 저장하면 다음부터 그대로 들어가요.
        </p>
        <textarea value={text} onChange={e => setText(e.target.value)} rows={8} placeholder="보낼 문구를 적어 주세요 (비워 두면 문구 없이 문자창만 열려요)"
          className="mt-3 w-full border border-gray-200 dark:border-slate-700 rounded-lg px-2.5 py-2 text-sm leading-relaxed bg-white dark:bg-slate-900 text-gray-900 dark:text-gray-100" />
        {def && text !== def && (
          <button onClick={() => setText(def)} className="mt-1 text-xs text-gray-500 dark:text-gray-400 underline whitespace-nowrap">처음 문구로 되돌리기</button>
        )}
        <div className="flex gap-2 mt-4">
          <button onClick={onClose} className="flex-1 py-2.5 rounded-lg text-sm font-semibold bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-gray-300 whitespace-nowrap">취소</button>
          <button onClick={save} className="flex-1 py-2.5 rounded-lg text-sm font-semibold text-white bg-[var(--brand-blue,#2383E2)] whitespace-nowrap">저장</button>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className={`rounded-lg px-3 py-2 border ${strong ? "bg-[var(--tint-blue-bg)] border-[var(--tint-blue-bd)]" : "border-gray-200 dark:border-slate-700"}`}>
      <div className="text-[11px] text-gray-500 dark:text-gray-400">{label}</div>
      <div className={`text-lg font-bold tabular-nums ${strong ? "text-[var(--tint-blue-tx)]" : "text-gray-900 dark:text-gray-100"}`}>{value}</div>
    </div>
  );
}
