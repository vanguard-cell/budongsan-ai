"use client";

/* 중개 수수료 계산기 (건의 #242) — 금액만 넣으면 법정 수수료(최대)를 바로 보여줌. 저장은 하지 않음 */

import { useState } from "react";
import { calcLegalCommission } from "@/lib/commission-calc";
import { formatManToKorean } from "@/lib/sales";
import type { DealType, PropertyType } from "@/lib/properties-db";

type Kind = "주택" | "오피스텔" | "상가·토지";
const KIND_TO_TYPE: Record<Kind, PropertyType> = { "주택": "아파트", "오피스텔": "오피스텔", "상가·토지": "상가" };

const round1 = (n: number) => Math.round(n * 10) / 10;
const fmt = (n: number) => round1(n).toLocaleString();

export default function CommissionCalculator({ onClose, onUse }: {
  onClose: () => void;
  onUse?: (fee: number, dealType: DealType) => void;   // 계산한 금액으로 매출 입력 열기
}) {
  const [kind, setKind] = useState<Kind>("주택");
  const [dealType, setDealType] = useState<DealType>("매매");
  const [price, setPrice] = useState("");
  const [monthly, setMonthly] = useState("");
  const [small, setSmall] = useState(true);   // 오피스텔 전용 85㎡ 이하

  const result = calcLegalCommission({
    propertyType: KIND_TO_TYPE[kind],
    dealType,
    price,
    monthly: dealType === "월세" ? monthly : "",
    area: kind === "오피스텔" ? (small ? "84" : "100") : "",
  });

  const chip = (on: boolean) =>
    `whitespace-nowrap flex-1 py-2 rounded-xl text-sm font-semibold border ${on ? "bg-emerald-600 border-emerald-600 text-white" : "border-gray-200 dark:border-slate-700 text-gray-600 dark:text-gray-300"}`;
  const input = "w-full border border-gray-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-base bg-white dark:bg-slate-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-emerald-400";

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="w-full sm:max-w-md bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl p-5 max-h-[90vh] overflow-y-auto space-y-4" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div className="text-lg font-bold text-gray-900 dark:text-gray-100">중개 수수료 계산기</div>
          <button onClick={onClose} aria-label="닫기" className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-800">
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">매물 종류</label>
          <div className="flex gap-1.5">
            {(["주택", "오피스텔", "상가·토지"] as Kind[]).map(k => (
              <button key={k} type="button" onClick={() => setKind(k)} className={chip(kind === k)}>{k}</button>
            ))}
          </div>
          {kind === "주택" && <div className="mt-1 text-xs text-gray-400">아파트·빌라·원룸 등</div>}
          {kind === "오피스텔" && (
            <div className="flex gap-1.5 mt-1.5">
              <button type="button" onClick={() => setSmall(true)} className={chip(small)}>85㎡ 이하</button>
              <button type="button" onClick={() => setSmall(false)} className={chip(!small)}>85㎡ 넘음</button>
            </div>
          )}
          {kind === "상가·토지" && <div className="mt-1 text-xs text-gray-400">상가·사무실·토지 등</div>}
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">거래 종류</label>
          <div className="flex gap-1.5">
            {(["매매", "전세", "월세"] as DealType[]).map(t => (
              <button key={t} type="button" onClick={() => setDealType(t)} className={chip(dealType === t)}>{t}</button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            {dealType === "매매" ? "매매 금액 (만원)" : "보증금 (만원)"}
          </label>
          <input type="text" inputMode="numeric" value={price} onChange={e => setPrice(e.target.value.replace(/\D/g, ""))}
            placeholder={dealType === "매매" ? "예: 85000" : "예: 5000"} className={input} />
          {Number(price) > 0 && <div className="mt-1 text-xs text-gray-500">{formatManToKorean(Number(price))}</div>}
        </div>

        {dealType === "월세" && (
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">월세 (만원)</label>
            <input type="text" inputMode="numeric" value={monthly} onChange={e => setMonthly(e.target.value.replace(/\D/g, ""))}
              placeholder="예: 150" className={input} />
          </div>
        )}

        {result ? (
          <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 p-3.5 space-y-1.5">
            <div className="text-xs text-emerald-700 dark:text-emerald-300">법정 수수료 (최대)</div>
            <div className="text-2xl font-bold text-emerald-700 dark:text-emerald-300">{fmt(result.fee)}만원</div>
            <div className="text-sm text-emerald-800 dark:text-emerald-200">부가세 10% {fmt(result.fee * 0.1)}만원 · 합계 {fmt(result.fee * 1.1)}만원</div>
            <div className="text-xs text-emerald-700/80 dark:text-emerald-300/80 pt-1 space-y-0.5">
              {dealType !== "매매" && <div>계산 기준 금액 {formatManToKorean(round1(result.baseAmount))} (보증금 + 월세 환산)</div>}
              <div>적용 요율 {result.rateText}{result.note ? ` · ${result.note}` : ""}</div>
            </div>
            {onUse && (
              <button type="button" onClick={() => onUse(Math.round(result.fee), dealType)}
                className="whitespace-nowrap mt-1 px-3 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold">이 금액으로 매출 입력</button>
            )}
          </div>
        ) : (
          <div className="rounded-xl bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 p-3.5 text-sm text-gray-500">
            금액을 적으면 수수료가 바로 나와요
          </div>
        )}

        <div className="text-[11px] text-gray-400 leading-relaxed">
          경기도 기준 최대 금액이에요. 실제 수수료는 이 금액 안에서 손님과 정하시면 돼요.
        </div>
      </div>
    </div>
  );
}

/* 매출 입력 창 안에 넣는 수수료 계산 칸 (건의 #242) — 금액을 적으면 법정 수수료를 보여주고 [이 금액 넣기] */
export function InlineCommissionCalc({ dealType, onApply }: {
  dealType: DealType;
  onApply: (fee: number) => void;
}) {
  const [kind, setKind] = useState<Kind>("주택");
  const [price, setPrice] = useState("");
  const [monthly, setMonthly] = useState("");
  const [small, setSmall] = useState(true);

  const result = calcLegalCommission({
    propertyType: KIND_TO_TYPE[kind],
    dealType,
    price,
    monthly: dealType === "월세" ? monthly : "",
    area: kind === "오피스텔" ? (small ? "84" : "100") : "",
  });

  const chip = (on: boolean) =>
    `whitespace-nowrap flex-1 py-1.5 rounded-lg text-xs font-semibold border ${on ? "bg-emerald-600 border-emerald-600 text-white" : "border-emerald-200 dark:border-emerald-800 bg-white dark:bg-slate-800 text-gray-600 dark:text-gray-300"}`;
  const input = "w-full border border-emerald-200 dark:border-emerald-800 rounded-lg px-2.5 py-2 text-sm bg-white dark:bg-slate-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-emerald-400";

  return (
    <div className="mt-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 p-2.5 space-y-2 text-xs text-emerald-800 dark:text-emerald-300">
      <div className="font-semibold">수수료 계산해서 넣기</div>
      <div className="flex gap-1">
        {(["주택", "오피스텔", "상가·토지"] as Kind[]).map(k => (
          <button key={k} type="button" onClick={() => setKind(k)} className={chip(kind === k)}>{k}</button>
        ))}
      </div>
      {kind === "오피스텔" && (
        <div className="flex gap-1">
          <button type="button" onClick={() => setSmall(true)} className={chip(small)}>85㎡ 이하</button>
          <button type="button" onClick={() => setSmall(false)} className={chip(!small)}>85㎡ 넘음</button>
        </div>
      )}
      <div className={dealType === "월세" ? "grid grid-cols-2 gap-1.5" : ""}>
        <input type="text" inputMode="numeric" value={price} onChange={e => setPrice(e.target.value.replace(/\D/g, ""))}
          placeholder={dealType === "매매" ? "매매 금액 (만원)" : "보증금 (만원)"} className={input} />
        {dealType === "월세" && (
          <input type="text" inputMode="numeric" value={monthly} onChange={e => setMonthly(e.target.value.replace(/\D/g, ""))}
            placeholder="월세 (만원)" className={input} />
        )}
      </div>
      {Number(price) > 0 && <div className="text-gray-500">{formatManToKorean(Number(price))}</div>}
      {result ? (
        <div className="space-y-1.5">
          <div>법정 수수료(최대) <b>{fmt(result.fee)}만원</b></div>
          <div>부가세 10% {fmt(result.fee * 0.1)}만원 · 합계 <b>{fmt(result.fee * 1.1)}만원</b></div>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" onClick={() => onApply(Math.round(result.fee))}
              className="whitespace-nowrap px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium">수수료만 넣기</button>
            <button type="button" onClick={() => onApply(Math.round(result.fee * 1.1))}
              className="whitespace-nowrap px-3 py-1.5 rounded-lg border border-emerald-600 text-emerald-700 dark:text-emerald-300 text-xs font-medium">부가세 포함 넣기</button>
          </div>
        </div>
      ) : (
        <div className="text-gray-500">거래 금액을 적으면 수수료가 바로 나와요</div>
      )}
    </div>
  );
}
