"use client";

/** 고객명단(엑셀)에 있는 고유번호를 매물·만기 호실에서 자동으로 찾아주는 도우미 — 저장된 데이터는 바꾸지 않고 보여주기만 함 */

import { useEffect, useState } from "react";
import { useAuth } from "./auth-context";
import { subscribeRosterSnap, unitKey, complexKey, complexOf, dongHoOf, type RosterUnit, type RosterSnap } from "./roster-db";

const EMPTY_SNAP: RosterSnap = { list: [] };

/** 고객명단 구독 — 화면 여러 곳(매물 카드마다·만기 줄마다)이 같은 명단 묶음을 받음 */
export function useRosterSnap(): RosterSnap {
  const { user } = useAuth();
  const [snap, setSnap] = useState<RosterSnap>(EMPTY_SNAP);
  useEffect(() => {
    if (!user?.agencyId) return;
    return subscribeRosterSnap(user.agencyId, setSnap);
  }, [user?.agencyId]);
  return snap;
}

/**
 * 명단 묶음 하나에 한 번만 만드는 찾기표.
 * 예전엔 매물 카드·만기 줄마다 명단 2만 세대를 다시 훑어 표를 만들어서(카드 수 × 2만) 화면이 느려졌음.
 */
export function perSnap<T>(build: (list: RosterUnit[]) => T): (s: RosterSnap) => T {
  const cache = new WeakMap<RosterSnap, T>();
  return s => {
    if (cache.has(s)) return cache.get(s)!;
    const v = build(s.list);
    cache.set(s, v);
    return v;
  };
}

const uniqueIndex = perSnap(list => {
  const exact = new Map<string, string>();
  // 단지 이름이 조금 달라도(주소 전체 vs 짧은 이름) 동·호가 같고 후보가 하나뿐이면 찾아줌
  const byDongHo = new Map<string, { complex: string; no: string }[]>();
  for (const u of list) {
    if (!u.uniqueNo) continue;
    exact.set(unitKey(u.complex, u.dong, u.ho), u.uniqueNo);
    const k = `${(u.dong || "").replace(/\D/g, "")}|${(u.ho || "").trim()}`;
    const c = { complex: complexKey(u.complex), no: u.uniqueNo };
    const arr = byDongHo.get(k);
    if (arr) arr.push(c); else byDongHo.set(k, [c]);
  }
  return { exact, byDongHo };
});

const unitIndex = perSnap(list => {
  const m = new Map<string, RosterUnit>();
  for (const u of list) m.set(unitKey(u.complex, u.dong, u.ho), u);
  return m;
});

export function useRosterUniqueNo(): (address?: string, dong?: string, ho?: string) => string {
  const snap = useRosterSnap();
  const { exact: map, byDongHo } = uniqueIndex(snap);
  return (address, dong, ho) => {
    if (!map.size) return "";
    const dh = dongHoOf(address || "", dong, ho);
    if (!dh.ho) return "";
    const complex = complexOf(address || "", dong, ho);
    const exact = map.get(unitKey(complex, dh.dong, dh.ho));
    if (exact) return exact;
    const ck = complexKey(complex);
    const near = (byDongHo.get(`${dh.dong}|${dh.ho}`) || []).filter(c => !c.complex || !ck || ck.includes(c.complex) || c.complex.includes(ck));
    return near.length === 1 ? near[0].no : "";
  };
}

/** 엑셀의 "남", "정남향", "남동" 같은 표기를 방향 선택칸의 값(남향·남동향…)으로 맞춤 — 못 맞추면 빈 값 */
function normalizeDirection(raw: string): string {
  const t = (raw || "").replace(/\s+/g, "").replace(/정|쪽|측|방향/g, "").replace(/향$/, "");
  const m = t.match(/^(동남|남동|서남|남서|동북|북동|서북|북서|동|서|남|북)/);
  if (!m) return "";
  const alias: Record<string, string> = { 동남: "남동", 서남: "남서", 동북: "북동", 서북: "북서" };
  return `${alias[m[1]] || m[1]}향`;
}

/** 고객명단에서 같은 단지·동·호수의 타입·전용면적·향·방수를 찾아주는 도우미 (칸이 비었을 때 채워 넣는 용도) */
export function useRosterUnitInfo(): (address?: string, dong?: string, ho?: string) => Pick<RosterUnit, "unitType" | "area" | "direction" | "rooms" | "ownerName" | "ownerPhone" | "tenantName" | "tenantPhone"> | null {
  const map = unitIndex(useRosterSnap());
  return (address, dong, ho) => {
    if (!map.size) return null;
    const dh = dongHoOf(address || "", dong, ho);
    if (!dh.ho) return null;
    const u = map.get(unitKey(complexOf(address || "", dong, ho), dh.dong, dh.ho));
    if (!u || !(u.unitType || u.area || normalizeDirection(u.direction || "") || u.rooms || u.ownerName || u.ownerPhone || u.tenantName || u.tenantPhone)) return null;
    return { unitType: u.unitType || "", area: u.area || "", direction: normalizeDirection(u.direction || ""), rooms: u.rooms || "", ownerName: u.ownerName || "", ownerPhone: u.ownerPhone || "", tenantName: u.tenantName || "", tenantPhone: u.tenantPhone || "" };
  };
}
