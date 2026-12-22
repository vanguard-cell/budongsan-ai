"use client";

/** 매물 카드 — page.tsx 분리 리팩토링으로 추출 */

import { useState } from "react";
import type { Property } from "@/lib/properties-db";
import type { Schedule } from "@/lib/schedules-db";
import { dDay, severityOf, severityClasses, severityLabel, dDayLabel, getAgencyDisplayName } from "@/app/expiry/contracts";
import { formatPhone, fmtNum, formatDateKo, fmtAmPm, m2ToPyeong, DEAL_BADGE, addressStr, AddressWithUnit, fmtLoanView, calcYield, calcNetYield } from "./helpers";
import MemoText from "@/app/components/MemoText";
import DatedMemo, { memoStamp } from "@/app/components/DatedMemo";
import { kstDateStr } from "@/lib/kst";
import { printProperty } from "./print-property";
import { useRosterUniqueNo } from "@/lib/use-roster-unique";

const STYPE_COLORS: Record<string, string> = {
  "집보기": "bg-blue-100 text-blue-700",
  "계약":   "bg-purple-100 text-purple-700",
  "잔금":   "bg-orange-100 text-orange-700",
  "재계약일": "bg-emerald-100 text-emerald-700",
  "기타":   "bg-gray-100 text-gray-600",
};

/* ── 매물 카드 ── */
export default function PropertyCard({ property: p, schedules, isPinned, onPin, onEdit, onClose, onDelete, onReopen, onProgress, onCloneSameComplex, onSaveMemo, onToggleCp, onToggleHold, complexInfo, holding, isLowest }: {
  isLowest?: boolean; // 같은 단지·전용면적·거래 중 최저가 (건의 #235)
  holding?: { count: number; label: string; others: string[]; lines: string[] };
  complexInfo?: import("@/lib/properties-db").ComplexInfo;
  property: Property;
  schedules: Schedule[];
  isPinned: boolean;
  onPin: () => void;
  onEdit: () => void;
  onClose: () => void;
  onDelete: () => void;
  onReopen: () => void;
  onProgress: () => void;
  onCloneSameComplex: () => void;
  onSaveMemo?: (memo: string) => void;
  onToggleCp?: (key: "cpIlsil" | "cpSunbang") => void;
  onToggleHold?: () => void;
}) {
  const rosterUniqueNo = useRosterUniqueNo();
  const uniqueNo = p.uniqueNo || rosterUniqueNo(p.address, p.dong, p.ho);
  const [memoEditing, setMemoEditing] = useState(false);
  const [memoDraft, setMemoDraft] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const isClosed = p.status === "closed";
  const isHold = !!p.onHold && !isClosed; // 보류 표시 (건의 #225)
  const priceStr = p.dealType === "월세"
    ? (p.price || p.monthly)
        ? `${p.price ? fmtNum(p.price) : "0"}/${p.monthly ? fmtNum(p.monthly) : "0"}만`
        : "—"
    : p.price ? `${fmtNum(p.price)}만` : "—";

  const sortedSchedules = [...schedules].sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time));

  // 임차인 만기 D-day
  const leaseDD = p.leaseEndDate ? dDay(p.leaseEndDate) : null;

  // 계약 진행 상태
  const hasContractDate = !!p.contractDate;
  const hasBalanceDate = !!p.balanceDate;
  const today = kstDateStr();
  const balanceOverdue = hasBalanceDate && p.balanceDate.slice(0, 10) <= today;

  const OCC_LABEL: Record<string, string> = { tenant: "임대중", jeonse: "전세", wolse: "월세", owner: "주인거주", vacant: "공실" };

  // ── 카드 외곽 톤
  const cardClass =
    isPinned && !isClosed
      ? "border-amber-300 dark:border-amber-700 ring-2 ring-amber-100 dark:ring-amber-900/40 bg-gradient-to-br from-amber-50/60 to-white dark:from-amber-950/30 dark:to-slate-900"
      : isClosed
      ? "bg-gray-50/60 dark:bg-slate-900/40 border-gray-200 dark:border-slate-700 opacity-70"
      : isHold
      ? "bg-gray-50 dark:bg-slate-900/60 border-gray-300 dark:border-slate-600 border-dashed"
      : balanceOverdue
      ? "bg-white dark:bg-slate-900 border-red-300 dark:border-red-800 shadow-sm ring-2 ring-red-100 dark:ring-red-950/40"
      : "bg-white dark:bg-slate-900 border-gray-200 dark:border-slate-700 shadow-sm hover:shadow-md";

  const sev = leaseDD !== null ? severityOf(leaseDD) : null;
  const sevCls = sev ? severityClasses(sev) : null;
  const area = p.area ? (m2ToPyeong(p.area) ? `전용 ${p.area}㎡ · ${m2ToPyeong(p.area)}평` : `전용 ${p.area}㎡`) : "";
  // 문자 속 호실 옆에 거래 종류(매매·전세·월세) 자동 표시 — 임차인 만기 문자는 제외 (건의 #229)
  const dealTag = (tail: string) => {
    const d = p.dealType || "";
    if (!d || tail.includes("임대차") || addressStr(p).includes(d)) return "";
    return d;
  };
  const smsHref = (phone: string, name: string, tail: string) =>
    `sms:${phone.replace(/\D/g, "")}?body=${encodeURIComponent(`안녕하세요?\n${getAgencyDisplayName() ? `매물 의뢰받은 ${getAgencyDisplayName()} 입니다.` : "매물 의뢰 건으로 연락드립니다."}\n${`${addressStr(p)} ${dealTag(tail)} ${tail}`.replace(/\s*매물/g, "").replace(/\s+/g, " ").trim()} 매물 관련하여 연락 드립니다.\n의뢰하신 매물이 거래가 되었는지요?\n☆바쁘시지만 꼭 !확인 부탁드려요☆\n오늘도 즐거운 하루 되세요!!`)}`;
  // 문자 버튼을 누르면 '날짜-매물 확인 문자 전송'을 메모에 자동 기록 (건의 #141)
  const logSms = (who: string) => {
    if (!onSaveMemo) return;
    const [, mm, dd] = today.split("-");
    const line = `${Number(mm)}/${Number(dd)}-매물 확인 문자 전송(${who})`;
    onSaveMemo(p.memo ? `${p.memo}\n${line}` : line);
  };
  const isSale = p.dealType === "매매";
  // 매매는 임차인(현재 세입자)과 매수인(사려는 사람)을 따로 표시 (건의 #189)
  const partyName = p.tenantName;
  const partyPhone = p.tenantPhone;
  const hasTenant = !!(partyName || partyPhone);
  const hasBuyer = isSale && !!(p.buyerName || p.buyerPhone);
  const regInfo = p.createdAt > 0 ? (() => {
    const ds = kstDateStr(new Date(p.createdAt));
    const days = Math.max(0, Math.round((Date.parse(today) - Date.parse(ds)) / 86400000));
    return { ds, label: days === 0 ? "오늘" : `+${days}일` };
  })() : { ds: "", label: "미기록" };
  const short2 = (d: string) => (/^\d{4}-/.test(d) ? d.slice(2) : d);
  const occBadge = p.occupancy === "owner" || p.occupancy === "vacant" ? OCC_LABEL[p.occupancy] : null;

  return (
    <div className={`rounded-2xl border p-2 sm:p-3 transition-all ${cardClass}`}>
      {/* ── 잔금일 경과 카드 내부 빨간 배너 ── */}
      {balanceOverdue && !isClosed && (
        <div className="mb-2 -mt-1 -mx-1 px-3 py-2 rounded-2xl bg-gradient-to-r from-red-50 to-rose-50 dark:from-red-950/40 dark:to-rose-950/40 border border-red-200 dark:border-red-800/60 flex items-center gap-2 text-[11px]">
          <span className="material-symbols-outlined text-red-600 text-base" style={{ fontVariationSettings: "'FILL' 1" }}>notifications_active</span>
          <span className="text-red-700 dark:text-red-300 font-semibold">잔금일이 지났습니다 · {formatDateKo(p.balanceDate)}</span>
          <button onClick={onClose} className="ml-auto text-[10px] px-2.5 py-1 rounded-full bg-red-600 hover:bg-red-700 text-white font-bold flex items-center gap-1 transition-colors">
            <span className="material-symbols-outlined text-xs">arrow_forward</span>
            거래완료 → 만기
          </button>
        </div>
      )}

      <div className="flex items-start gap-3">
        {/* 만기 D-day 배지(만기 관리와 동일) + 등록일 배지 — 만기일이 없어도 등록일은 항상 표시 */}
        <>
          <div className="flex-shrink-0 flex flex-col items-center">
            {sevCls && leaseDD !== null && (
              <div className={`inline-flex flex-col items-center justify-center w-[68px] min-h-[50px] px-0.5 py-1 rounded-lg border ${sevCls.badge} text-center`}>
                <div className="text-[10px] font-medium leading-tight !text-gray-900">{severityLabel(sev!, leaseDD)}</div>
                <div className="text-[12px] font-bold leading-tight whitespace-nowrap !text-gray-900">{dDayLabel(leaseDD)}</div>
                {p.leaseEndDate && (
                  <div className="mt-0.5 whitespace-nowrap text-[10px] font-extrabold leading-tight !text-gray-900">{short2(p.leaseEndDate)}</div>
                )}
              </div>
            )}
            {occBadge && (
              <div className={`${sevCls && leaseDD !== null ? "mt-1 " : ""}inline-flex flex-col items-center justify-center min-w-[64px] px-2 py-1.5 rounded-xl border ${p.occupancy === "vacant" ? "border-rose-300 bg-rose-100" : "border-indigo-300 bg-indigo-100"} text-gray-900 text-center`}>
                <div className="text-sm font-bold leading-tight whitespace-nowrap">{occBadge}</div>
              </div>
            )}
            {regInfo && (
              <div className={`${(sevCls && leaseDD !== null) || occBadge ? "mt-1 " : ""}inline-flex flex-col items-center justify-center w-[68px] min-h-[50px] px-0.5 py-1 rounded-lg border border-emerald-300 bg-emerald-100 text-gray-900 text-center`}>
                <div className="text-[10px] font-medium leading-tight">등록일</div>
                <div className="text-[12px] font-semibold leading-tight whitespace-nowrap">{regInfo.label}</div>
                <div className="mt-0.5 whitespace-nowrap text-[10px] font-medium leading-tight">{short2(regInfo.ds) || "-"}</div>
              </div>
            )}
          </div>
        </>

        <div className="flex-1 min-w-0">
          {/* 1째줄: 주소(단지·동호) + 즐겨찾기 — 주소가 길면 끝만 ... (건의 #222) */}
          <div className="flex items-center gap-x-2 min-w-0">
            {isHold && (
              <span className="flex-shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-gray-700 text-white font-bold" title="보류 중인 매물">⏸ 보류</span>
            )}
            {isLowest && !isClosed && (
              <span className="flex-shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-red-600 text-white font-bold" title="같은 단지·같은 전용면적·같은 거래 매물 중 가장 싼 매물">최저가</span>
            )}
            <span className="min-w-0 flex-1 truncate text-[12px] font-semibold text-gray-900 dark:text-gray-100" title={addressStr(p)}>
              <AddressWithUnit text={addressStr(p)} />
            </span>
            <button onClick={onPin}
              className={`ml-auto flex-shrink-0  w-6 h-6 flex items-center justify-center rounded-full border transition-colors text-xs ${
                isPinned ? "bg-amber-400 border-amber-400 text-white" : "bg-gray-50 dark:bg-slate-800 border-gray-200 dark:border-slate-700 text-gray-400"
              }`}
              title={isPinned ? "즐겨찾기 해제" : "즐겨찾기 고정"}>⭐</button>
          </div>

          {/* 2째줄: 바뀌지 않는 정보(매물종류 · 전용·평수 · 타입 · 방향 · 방) 한곳에 (건의 #222) */}
          <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 min-w-0">
            {p.propertyType && <span className="flex-shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-gray-100 dark:bg-slate-800 text-gray-700 dark:text-gray-300 font-medium">{p.propertyType}</span>}
            {area && <span className="flex-shrink-0 whitespace-nowrap text-[11px] text-gray-600 dark:text-gray-400">{area}</span>}
            {p.unitType && <span className="flex-shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-900/30 font-semibold text-emerald-700 dark:text-emerald-400">{p.unitType}타입</span>}
            {p.direction && <span className="flex-shrink-0 whitespace-nowrap text-[11px] font-semibold text-gray-700 dark:text-gray-300">{p.direction}</span>}
            {p.rooms && <span className="flex-shrink-0 whitespace-nowrap text-[11px] text-gray-600 dark:text-gray-400">방{p.rooms}개</span>}
          </div>

          {/* 옵션 */}
          {p.options && (
            <div className="mt-1 flex flex-wrap items-center gap-1">
              <span className="text-[11px] text-gray-400 dark:text-gray-500 mr-0.5">옵션</span>
              {p.options.split(",").map(s => s.trim()).filter(Boolean).map((o, i) => (
                <span key={i} className="text-[10px] px-2 py-0.5 rounded-full bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 border border-sky-200 dark:border-sky-800/60">{o}</span>
              ))}
            </div>
          )}

          {/* 3째줄: 자주 바뀌는 정보(거래종류 · 금액 · 상태 · 입주상태 · 임차인 보증금/월세) */}
          <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 min-w-0">
            <span className={`flex-shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded font-medium ${DEAL_BADGE[p.dealType] || "bg-gray-100 text-gray-600"}`}>{p.dealType}</span>
            <span className="flex-shrink-0 whitespace-nowrap text-sm font-extrabold text-blue-700 dark:text-blue-300 tabular-nums">{priceStr}</span>
            {/* 상가·사무실 월세: 전용면적 기준 평당 월세 (건의 #236) */}
            {(() => {
              if (p.dealType !== "월세" || (p.propertyType !== "상가" && p.propertyType !== "사무실")) return null;
              const m2 = parseFloat(String(p.area || "").replace(/[^\d.]/g, ""));
              const rent = parseFloat(String(p.monthly || "").replace(/[^\d.]/g, ""));
              if (!(m2 > 0) || !(rent > 0)) return null;
              const per = Math.round(rent / (m2 / 3.3058) * 10) / 10;
              return (
                <span className="flex-shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-sky-50 dark:bg-sky-900/30 text-sky-700 dark:text-sky-300 font-bold tabular-nums" title="월세 ÷ 전용면적(평)">평당 {per.toLocaleString()}만</span>
              );
            })()}
            {isClosed && <span className="flex-shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-gray-200 dark:bg-slate-700 text-gray-600 dark:text-gray-400">거래완료</span>}
            {hasContractDate && !isClosed && <span className="flex-shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-purple-100 dark:bg-purple-900/40 text-purple-700 dark:text-purple-300 font-bold">계약진행중</span>}
            {p.occupancy && p.occupancy !== "tenant" && p.occupancy !== "owner" && p.occupancy !== "vacant" && <span className="whitespace-nowrap text-[11px] text-gray-600 dark:text-gray-400">{OCC_LABEL[p.occupancy]}</span>}
            {(p.tenantDeposit || p.tenantMonthly) && (
              <span className="whitespace-nowrap text-[11px] text-gray-600 dark:text-gray-400 tabular-nums font-semibold">{p.tenantDeposit ? fmtNum(p.tenantDeposit) : "0"}/{p.tenantMonthly ? fmtNum(p.tenantMonthly) : "0"}만</span>
            )}
            {(() => { const y = calcYield(p.dealType, p.price, p.tenantDeposit, p.tenantMonthly); return y !== null && (
              <span className="flex-shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300 font-bold tabular-nums">수익률 {y.toFixed(1)}%</span>
            ); })()}
            {(() => { const n = calcNetYield(p.dealType, p.propertyType, p.price, p.tenantDeposit, p.tenantMonthly); return n !== null && (
              <span className="flex-shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 font-bold tabular-nums">실수익 {n.yieldPct.toFixed(1)}%</span>
            ); })()}
          </div>

          {/* 등록일 + 등록 후 경과일 (큰 등록일 배지와 중복이라 화면에서 숨김 — 건의 #168) */}
          {false && !sevCls && regInfo && (
            <div className="mt-0.5 text-[11px] text-gray-500 dark:text-gray-400 whitespace-nowrap">
              등록일 {short2(regInfo.ds)} · <span className="font-semibold text-gray-700 dark:text-gray-300">{regInfo.label}</span>
            </div>
          )}

          {/* 연락처 — 임대인 → 임차인 */}
          {(p.ownerPhone || p.ownerName || hasTenant || hasBuyer || p.extraContacts?.some(c => c.phone)) && (
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
              {(p.ownerPhone || p.ownerName) && (
                <div className="flex items-center gap-1 text-xs whitespace-nowrap">
                  <span className="text-gray-500 dark:text-gray-400 flex-shrink-0">{p.dealType === "매매" ? "매도인" : "임대인"}</span>
                  <span className="text-gray-800 dark:text-gray-200 truncate max-w-[6rem]">{p.ownerName || "—"}</span>
                  {p.ownerPhone && (
                    <>
                      <span className="text-gray-700 dark:text-gray-300 whitespace-nowrap">{formatPhone(p.ownerPhone)}</span>
                      <a href={`tel:${p.ownerPhone.replace(/\D/g, "")}`} className="inline-flex items-center justify-center w-8 h-6 mx-0.5 rounded bg-sky-100 text-gray-700 whitespace-nowrap" aria-label="통화" title="통화"><span className="material-symbols-outlined thin-icon text-[16px]">call</span></a>
                      <a href={smsHref(p.ownerPhone, p.ownerName, "매물")} onClick={() => logSms(p.dealType === "매매" ? "매도인" : "임대인")} className="inline-flex items-center justify-center w-8 h-6 mx-0.5 rounded bg-sky-100 text-gray-700 whitespace-nowrap" aria-label="문자" title="문자"><span className="material-symbols-outlined thin-icon text-[16px]">chat</span></a>
                      {p.ownerCarrier && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-gray-100 dark:bg-slate-800 text-gray-500 dark:text-gray-400 border border-gray-200 dark:border-slate-700">{p.ownerCarrier}</span>}
                      
                    </>
                  )}
                </div>
              )}
              {(p.extraContacts ?? []).filter(c => c.phone).map((c, i) => (
                <div key={i} className="flex items-center gap-1 text-xs whitespace-nowrap">
                  <span className="text-gray-500 dark:text-gray-400 flex-shrink-0">{(!c.relation || c.relation === "기타" || c.relation === "임대인") ? (p.dealType === "매매" ? "매도인" : "임대인") : c.relation}</span>
                  {c.name && <span className="text-gray-800 dark:text-gray-200 truncate max-w-[6rem]">{c.name}</span>}
                  <span className="text-gray-700 dark:text-gray-300 whitespace-nowrap">{formatPhone(c.phone)}</span>
                  <a href={`tel:${c.phone.replace(/\D/g, "")}`} className="inline-flex items-center justify-center w-8 h-6 mx-0.5 rounded bg-sky-100 text-gray-700 whitespace-nowrap" aria-label="통화" title="통화"><span className="material-symbols-outlined thin-icon text-[16px]">call</span></a>
                  <a href={smsHref(c.phone, c.name, "매물")} onClick={() => logSms(c.relation || "연락처")} className="inline-flex items-center justify-center w-8 h-6 mx-0.5 rounded bg-sky-100 text-gray-700 whitespace-nowrap" aria-label="문자" title="문자"><span className="material-symbols-outlined thin-icon text-[16px]">chat</span></a>
                </div>
              ))}
              {hasTenant && (
                <div className="flex items-center gap-1 text-xs whitespace-nowrap">
                  <span className="text-gray-500 dark:text-gray-400 flex-shrink-0">임차인</span>
                  <span className="text-gray-800 dark:text-gray-200 truncate max-w-[6rem]">{partyName || "—"}</span>
                  {partyPhone && (
                    <>
                      <span className="text-gray-700 dark:text-gray-300 whitespace-nowrap">{formatPhone(partyPhone)}</span>
                      <a href={`tel:${partyPhone.replace(/\D/g, "")}`} className="inline-flex items-center justify-center w-8 h-6 mx-0.5 rounded bg-sky-100 text-gray-700 whitespace-nowrap" aria-label="통화" title="통화"><span className="material-symbols-outlined thin-icon text-[16px]">call</span></a>
                      <a href={smsHref(partyPhone, partyName, "임대차 만기")} onClick={() => logSms("임차인")} className="inline-flex items-center justify-center w-8 h-6 mx-0.5 rounded bg-sky-100 text-gray-700 whitespace-nowrap" aria-label="문자" title="문자"><span className="material-symbols-outlined thin-icon text-[16px]">chat</span></a>
                      
                    </>
                  )}
                </div>
              )}
              {hasBuyer && (
                <div className="flex items-center gap-1 text-xs whitespace-nowrap">
                  <span className="text-gray-500 dark:text-gray-400 flex-shrink-0">매수인</span>
                  <span className="text-gray-800 dark:text-gray-200 truncate max-w-[6rem]">{p.buyerName || "—"}</span>
                  {p.buyerPhone && (
                    <>
                      <span className="text-gray-700 dark:text-gray-300 whitespace-nowrap">{formatPhone(p.buyerPhone)}</span>
                      <a href={`tel:${p.buyerPhone.replace(/\D/g, "")}`} className="inline-flex items-center justify-center w-8 h-6 mx-0.5 rounded bg-sky-100 text-gray-700 whitespace-nowrap" aria-label="통화" title="통화"><span className="material-symbols-outlined thin-icon text-[16px]">call</span></a>
                      <a href={smsHref(p.buyerPhone, p.buyerName || "", "매물")} onClick={() => logSms("매수인")} className="inline-flex items-center justify-center w-8 h-6 mx-0.5 rounded bg-sky-100 text-gray-700 whitespace-nowrap" aria-label="문자" title="문자"><span className="material-symbols-outlined thin-icon text-[16px]">chat</span></a>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {/* 계약 진행 날짜 */}
          {(p.contractDate || p.downPaymentDate || p.balanceDate) && !isClosed && (
            <div className="mt-1 flex flex-wrap gap-1 items-center">
              {p.contractDate && (
                <span className="text-[11px] font-bold px-2 py-0.5 whitespace-nowrap rounded-full bg-purple-100 dark:bg-purple-900/40 text-purple-800 dark:text-purple-200 border border-purple-300 dark:border-purple-800 flex items-center gap-0.5">
                  계약일 {formatDateKo(p.contractDate)}
                </span>
              )}
              {p.downPaymentDate && (
                <span className="text-[11px] font-bold px-2 py-0.5 whitespace-nowrap rounded-full bg-pink-50 dark:bg-pink-950/40 text-pink-700 dark:text-pink-300 border border-pink-200 dark:border-pink-800/60 flex items-center gap-0.5">
                  중도금 {formatDateKo(p.downPaymentDate)}
                </span>
              )}
              {p.balanceDate && (
                <span className={`text-[11px] font-bold px-2 py-0.5 whitespace-nowrap rounded-full border flex items-center gap-0.5 ${
                  balanceOverdue
                    ? "bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800/60"
                    : "bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/60"
                }`}>
                  잔금일 {formatDateKo(p.balanceDate)}
                </span>
              )}
              {p.commission && (
                <span className="text-[11px] font-bold px-2 py-0.5 whitespace-nowrap rounded-full bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800/60 flex items-center gap-0.5">
                  수수료 {fmtNum(p.commission)}만
                </span>
              )}
            </div>
          )}

          {/* 대출 */}
          {p.loan && (
            <div className="mt-1 text-[11px] text-gray-600 break-words min-w-0">🏦 대출: {fmtLoanView(p.loan)}</div>
          )}

          {/* 같은 전화번호 주인의 다른 보유 호실 — 메모 바로 위 (건의 #212) */}
          {holding && holding.others.length > 0 && (
            <div className="mt-1 flex flex-col items-start gap-0.5" title={holding.label}>{holding.lines.map((ln, i) => <span key={i} className="inline-block max-w-full break-keep rounded-sm bg-purple-100 text-purple-700 px-2 py-0.5 text-[11px] font-semibold">{i === 0 ? "보유 " : ""}{ln}</span>)}</div>
          )}

          {/* 메모 — 카드에서 바로 추가 (건의 #76) */}
          {memoEditing ? (
            <div className="mt-1" onClick={e => e.stopPropagation()}>
              <DatedMemo
                value={memoDraft}
                onChange={setMemoDraft}
                rows={3}
                placeholder="상담 내용을 적어주세요"
                className="w-full border border-amber-300 rounded-lg px-2 py-1.5 text-xs bg-white dark:bg-slate-800 focus:outline-none focus:ring-2 focus:ring-amber-400"
              />
              <div className="flex justify-end gap-1.5 mt-1">
                <button type="button" onClick={() => setMemoEditing(false)}
                  className="whitespace-nowrap text-xs px-3 py-1.5 rounded-lg bg-gray-100 text-gray-600 hover:bg-gray-200">취소</button>
                <button type="button" onClick={() => { onSaveMemo?.(memoDraft.trim()); setMemoEditing(false); }}
                  className="whitespace-nowrap text-xs px-3 py-1.5 rounded-lg bg-amber-500 text-white font-semibold hover:bg-amber-600">저장</button>
              </div>
            </div>
          ) : (
            <>
              {p.memo && (
                <div className="mt-1 text-[11px] text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-slate-800/60 rounded px-2 py-1 border border-gray-100 dark:border-slate-700 whitespace-pre-wrap">
                  <span className="flex gap-1"><span>💬</span><span className="flex-1 min-w-0"><MemoText memo={p.memo} collapsible /></span></span>
                </div>
              )}
              {onSaveMemo && (
                <button type="button"
                  onClick={e => { e.stopPropagation(); setMemoDraft((p.memo ? p.memo + "\n" : "") + memoStamp()); setMemoEditing(true); }}
                  className="mt-1 whitespace-nowrap text-xs px-3 py-1 rounded-lg bg-amber-50 text-amber-700 border border-amber-200 font-semibold hover:bg-amber-100">
                  💬 메모 {p.memo ? "추가" : "쓰기"}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* ── 스케줄 이력 ── */}
      {schedules.length > 0 && (
        <div className="mt-1.5">
          <button
            onClick={() => setShowHistory(v => !v)}
            className="flex items-center gap-1 text-[11px] text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 font-semibold"
          >
            <span className="material-symbols-outlined text-sm">event</span>
            스케줄 이력 {schedules.length}건
            <span className="material-symbols-outlined text-xs">{showHistory ? "expand_less" : "expand_more"}</span>
          </button>
          {showHistory && (
            <div className="mt-2 space-y-1.5">
              {sortedSchedules.map(s => (
                <div key={s.id} className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl px-3 py-2 text-xs ${s.status === "done" ? "bg-gray-50 dark:bg-slate-800/40 text-gray-400" : "bg-blue-50 dark:bg-blue-950/30 text-gray-700 dark:text-gray-200"}`}>
                  <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium shrink-0 ${STYPE_COLORS[s.scheduleType]}`}>{s.scheduleType}</span>
                  <span className="font-medium">{new Date(s.date + "T00:00:00").toLocaleDateString("ko-KR", { month: "short", day: "numeric", weekday: "short" })}</span>
                  <span className="whitespace-nowrap">{fmtAmPm(s.time)}</span>
                  {s.visitorName && <span className="text-gray-500 dark:text-gray-400">· {s.visitorName}</span>}
                  {s.visitorPhone && (
                    <a href={`tel:${s.visitorPhone.replace(/\D/g, "")}`} className="inline-flex items-center gap-0.5 whitespace-nowrap font-semibold text-blue-700 dark:text-blue-300">
                      <span className="material-symbols-outlined text-[13px]">call</span>{formatPhone(s.visitorPhone)}
                    </a>
                  )}
                  {s.status === "done" && <span className="ml-auto text-[10px] text-green-600 dark:text-green-400">완료</span>}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 액션 버튼 — 만기 관리와 같은 모양 */}
      <div className="flex flex-wrap gap-1 mt-1.5 pt-1.5 border-t border-gray-100 dark:border-slate-700">
        <button onClick={onEdit}
          className="text-[11px] px-2.5 py-1 rounded-full border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-700 dark:text-gray-300 font-medium hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors">
          ✏️ 수정
        </button>
        <button onClick={() => printProperty(p, complexInfo, uniqueNo)} title="이 호실 정보를 한 장으로 프린트"
          className="whitespace-nowrap text-[11px] px-2.5 py-1 rounded-full border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-700 dark:text-gray-300 font-semibold hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors">
          🖨️ 프린트
        </button>
        <button onClick={() => printProperty(p, complexInfo, uniqueNo, true)} title="손님 브리핑용 — 집주인·세입자 연락처, 메모를 빼고 한 장으로 (문자로도 보낼 수 있어요)"
          className="whitespace-nowrap text-[11px] px-2.5 py-1 rounded-full border border-sky-300 dark:border-sky-700 bg-sky-50 dark:bg-sky-950/40 text-sky-700 dark:text-sky-300 font-semibold hover:bg-sky-100 transition-colors">
          👥 손님용
        </button>
        {!isClosed && (
          <button onClick={onCloneSameComplex} title="이 매물을 그대로 복사해서 새로 등록"
            className="text-[11px] px-2.5 py-1 rounded-full border border-teal-300 dark:border-teal-700 bg-teal-50 dark:bg-teal-950/40 text-teal-700 dark:text-teal-300 font-semibold hover:bg-teal-100 transition-colors">
            📋 매물복사
          </button>
        )}
        {!isClosed && (
          <button onClick={onProgress} title={hasContractDate ? "계약 진행 정보 수정" : "계약 체결 → 4개 날짜 입력"}
            className="text-[11px] px-2.5 py-1 rounded-full border border-purple-300 dark:border-purple-700 bg-purple-50 dark:bg-purple-950/40 text-purple-700 dark:text-purple-300 font-semibold hover:bg-purple-100 transition-colors">
            📝 {hasContractDate ? "계약 정보 수정" : "계약 진행"}
          </button>
        )}
        {onToggleCp && !isClosed && ([["cpIlsil", "이실장"], ["cpSunbang", "선방"]] as const).map(([key, name]) => (
          <button key={key} onClick={() => onToggleCp(key)} title={`${name} 등록 표시 (누르면 켜지고, 다시 누르면 꺼져요)`}
            className={`whitespace-nowrap text-[11px] px-2.5 py-1 rounded-full border font-semibold transition-colors ${
              p[key]
                ? "border-emerald-500 bg-emerald-500 text-white"
                : "border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-400 dark:text-gray-500"
            }`}>
            {p[key] ? "✓ " : ""}{name}등록
          </button>
        ))}
        {onToggleHold && !isClosed && (
          <button onClick={onToggleHold} title={isHold ? "보류 풀기 (다시 진행)" : "이 매물을 잠시 보류로 표시 (누르면 켜지고, 다시 누르면 꺼져요)"}
            className={`whitespace-nowrap text-[11px] px-2.5 py-1 rounded-full border font-semibold transition-colors ${
              isHold
                ? "border-gray-700 bg-gray-700 text-white"
                : "border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-600 dark:text-gray-300"
            }`}>
            {isHold ? "▶ 보류 풀기" : "⏸ 보류"}
          </button>
        )}
        {isClosed ? (
          <button onClick={onReopen}
            className="text-[11px] px-2.5 py-1 rounded-full border border-blue-300 dark:border-blue-700 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-semibold hover:bg-blue-100 transition-colors">
            ↩️ 진행중으로 복구
          </button>
        ) : (
          <button onClick={onClose} title="거래 완료 → 만기 관리로 이동 (매매·전세·월세 모두 동일)"
            className="text-[11px] px-2.5 py-1 rounded-full border border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 font-semibold hover:bg-red-100 transition-colors">
            ✅ 거래완료 → 만기
          </button>
        )}
        <button onClick={onDelete}
          className="text-[11px] px-2.5 py-1 rounded-full border border-red-300 bg-red-50 text-red-700 font-semibold hover:bg-red-100 transition-colors ml-auto">
          🗑️ 삭제
        </button>
      </div>
    </div>
  );
}

/* ── 매물 등록/수정 모달 ── */
