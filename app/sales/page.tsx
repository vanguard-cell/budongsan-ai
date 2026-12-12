"use client";

/**
 * 매출 관리 페이지
 *
 * - 매물 잔금일 + 수수료로 월별 매출 집계
 * - 이번 달 / 올해 / 예정 / 누적 카드
 * - 거래종류별 합계 (매매·전세·월세)
 * - 월별 막대 그래프 (단순 SVG)
 * - 월별 매출 명세 (펼침)
 * - 향후 홈 대시보드에서 SalesStats 재활용
 */

import { useState, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useAuth, recordFeatureUse } from "@/lib/auth-context";
import {
  subscribeProperties, savePropertiesBatch, deleteProperty, sampleSalesProperties, saveProperty,
  type Property,
} from "@/lib/properties-db";
import { subscribeContracts, saveContract } from "@/lib/contracts-db";
import type { Contract } from "@/app/expiry/contracts";
import { computeSalesStats, slicePeriodStats, fmtNum, formatManToKorean, MANUAL_PREFIX } from "@/lib/sales";
import { subscribeManualSales, saveManualSales, type ManualSale } from "@/lib/sales-db";
import { calcLegalCommission } from "@/lib/commission-calc";
import KoreanDatePicker from "@/app/KoreanDatePicker";
import type { DealType } from "@/lib/properties-db";
import PeriodPicker, { type Period, periodLabel } from "@/app/components/PeriodPicker";
import { kstDateStr } from "@/lib/kst";
import CommissionCalculator, { InlineCommissionCalc } from "./CommissionCalculator";

export default function SalesPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();
  const [properties, setProperties] = useState<Property[]>([]);
  const [contracts, setContracts] = useState<Contract[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [period, setPeriod] = useState<Period | null>(null);   // 선택 기간 (월/년)
  const [manual, setManual] = useState<ManualSale[]>([]);       // 직접 입력한 매출 (건의 #242)
  const [editing, setEditing] = useState<Property | "new" | null>(null);   // 매출 입력·수정 창
  const [showCalc, setShowCalc] = useState(false);   // 중개 수수료 계산기
  const [preset, setPreset] = useState<{ commission: string; dealType: DealType } | null>(null);   // 계산기 → 매출 입력

  useEffect(() => {
    if (!authLoading && !user) router.replace("/login?redirect=/sales");
  }, [authLoading, user, router]);

  useEffect(() => {
    if (!user) return;
    const u1 = subscribeProperties(user.agencyId, list => {
      setProperties(list);
      setLoaded(true);
    });
    const u2 = subscribeContracts(user.agencyId, setContracts);
    const u3 = subscribeManualSales(user.agencyId, setManual);
    return () => { u1(); u2(); u3(); };
  }, [user]);

  const stats = useMemo(() => computeSalesStats(properties, contracts, manual), [properties, contracts, manual]);

  // 선택 기간 기본값 — 데이터 있는 최신 월 (없으면 이번 달)
  useEffect(() => {
    if (period || !loaded) return;
    const latest = stats.allMonths[0] || kstDateStr().slice(0, 7);
    setPeriod({ mode: "month", key: latest });
  }, [loaded, stats.allMonths, period]);

  // 선택 기간 슬라이스 — hero·거래종류·명세가 이걸로 바뀜
  const slice = useMemo(
    () => period ? slicePeriodStats(stats, period.mode, period.key) : null,
    [stats, period],
  );

  // 예시 매출 = "[예시 매출]" 태그가 달린 거래완료 매물
  const sampleProps = useMemo(() => properties.filter(p => (p.memo || "").startsWith("[예시 매출]")), [properties]);

  const loadSamples = async () => {
    if (!user) return;
    if (sampleProps.length > 0 && !confirm("이미 예시 매출이 있습니다. 더 추가할까요?")) return;
    await savePropertiesBatch(user.agencyId, sampleSalesProperties());
  };
  const clearSamples = async () => {
    if (!user || sampleProps.length === 0) return;
    if (!confirm(`예시 매출 ${sampleProps.length}건(거래완료 예시 매물)을 삭제합니다.\n실제 매물은 영향받지 않습니다. 진행할까요?`)) return;
    for (const p of sampleProps) await deleteProperty(user.agencyId, p.id, { skipTrash: true });
  };

  // 명세에서 한 건 빼기 — 매출 목록에서만 숨기고 매물/계약 정보는 그대로 둠
  const hideFromSales = async (id: string, label: string) => {
    if (!user) return;
    if (id.startsWith(MANUAL_PREFIX)) {   // 직접 입력한 매출 — 목록에서만 숨김
      if (!confirm(`"${label}" 매출을 지울까요?`)) return;
      const mid = id.slice(MANUAL_PREFIX.length);
      await saveManualSales(user.agencyId, manual.map(m => m.id === mid ? { ...m, hidden: true } : m));
      return;
    }
    if (!confirm(`"${label}" 건을 매출 명세에서 뺄까요?\n(매물·계약 정보는 그대로 남아요)`)) return;
    const prop = properties.find(x => x.id === id);
    if (prop) { await saveProperty(user.agencyId, { ...prop, salesHidden: true }); return; }
    const con = contracts.find(x => x.id === id);
    if (con) await saveContract(user.agencyId, { ...con, salesHidden: true });
  };

  // 수수료를 아직 안 적은 계약 매물 (잔금일 있음) — 매출 입력 창에서 고르기
  const pendingDeals = useMemo(() => properties
    .filter(p => p.balanceDate && !(parseInt((p.commission || "0").replace(/\D/g, ""), 10) > 0))
    .sort((a, b) => (b.balanceDate || "").localeCompare(a.balanceDate || "")), [properties]);

  // 매출 입력·수정 저장
  const saveSale = async (r: SaleFormResult) => {
    if (!user) return;
    if (r.kind === "manual") {
      const list = r.id
        ? manual.map(m => m.id === r.id ? { ...m, ...r.data } : m)
        : [...manual, { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), createdAt: Date.now(), ...r.data }];
      await saveManualSales(user.agencyId, list);
      return;
    }
    const prop = properties.find(x => x.id === r.id);
    if (prop) { await saveProperty(user.agencyId, { ...prop, commission: r.commission, salesHidden: false }); return; }
    const con = contracts.find(x => x.id === r.id);
    if (con) await saveContract(user.agencyId, { ...con, commission: r.commission, salesHidden: false });
  };

  // 최근 12개월 막대 그래프 데이터
  const chartData = useMemo(() => {
    const months: { key: string; label: string; value: number; isFuture: boolean }[] = [];
    const today = new Date();
    const todayMonth = kstDateStr(today).slice(0, 7);
    for (let i = 11; i >= 0; i--) {
      const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      months.push({
        key,
        label: `${d.getMonth() + 1}월`,
        value: stats.byMonth[key] || 0,
        isFuture: key > todayMonth,
      });
    }
    return months;
  }, [stats]);

  const maxValue = useMemo(() => Math.max(1, ...chartData.map(d => d.value)), [chartData]);

  if (authLoading || !user) {
    return <div className="min-h-screen flex items-center justify-center text-gray-400 text-sm">불러오는 중…</div>;
  }

  const sliceTotal = slice?.total ?? 0;
  const periodTitle = period ? periodLabel(period) : "";

  // 전월 대비 증감률 — 월 모드 + 이전 달 실적 있을 때만
  const momPct = (() => {
    if (!period || period.mode !== "month") return null;
    const [y, m] = period.key.split("-").map(Number);
    const d = new Date(y, m - 2, 1);
    const prevKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const prev = stats.byMonth[prevKey] || 0;
    return prev > 0 ? Math.round((sliceTotal - prev) / prev * 100) : null;
  })();

  return (
    <div>
      <div className="w-full">

        {/* Stitch 톤 페이지 헤더 */}
        <section className="flex flex-col sm:flex-row sm:justify-between sm:items-end gap-3 mb-6">
          <div>
            <h2 className="flex items-center gap-2 text-2xl sm:text-3xl font-bold text-gray-900 dark:text-gray-100">
              <span className="material-symbols-outlined text-[var(--brand-blue)] dark:text-blue-400" style={{ fontSize: "2rem" }}>payments</span>
              매출 관리
            </h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1.5">
              잔금일 기준으로 월별 중개 수수료 매출을 모아 봐요 · [매출 입력]으로 직접 적을 수 있어요
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 self-start sm:self-auto">
            <button
              onClick={() => setEditing("new")}
              className="whitespace-nowrap px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold transition-colors flex items-center gap-1"
            >
              <span className="material-symbols-outlined text-base">add</span>
              매출 입력
            </button>
            <button
              onClick={() => setShowCalc(true)}
              className="whitespace-nowrap px-3.5 py-2 rounded-xl border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 text-sm font-semibold hover:bg-emerald-50 dark:hover:bg-emerald-950/30 transition-colors flex items-center gap-1"
            >
              <span className="material-symbols-outlined text-base">calculate</span>
              수수료 계산기
            </button>
            <button
              onClick={loadSamples}
              title="예시 매출(거래완료 매물) 5건 추가"
              className="px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-700 text-gray-600 dark:text-gray-300 text-xs font-semibold hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors flex items-center gap-1"
            >
              <span className="material-symbols-outlined text-base">science</span>
              <span className="hidden sm:inline">예시</span>
            </button>
            {sampleProps.length > 0 && (
              <button
                onClick={clearSamples}
                title="예시 매출만 삭제 (실제 매물 제외)"
                className="px-3 py-2 rounded-xl border border-gray-200 dark:border-slate-700 text-gray-500 hover:text-red-600 text-xs font-semibold hover:bg-gray-50 dark:hover:bg-slate-800 transition-colors flex items-center gap-1"
              >
                <span className="material-symbols-outlined text-base">delete_sweep</span>
                <span className="hidden sm:inline">예시 삭제</span>
              </button>
            )}
          </div>
        </section>

        {!loaded ? (
          <div className="text-center text-gray-400 py-12">불러오는 중…</div>
        ) : stats.count === 0 ? (
          <EmptyState onLoadSample={loadSamples} onAdd={() => setEditing("new")} />
        ) : (
          <div className="space-y-5">
            {/* 기간 선택 — hero·거래종류·명세를 이 기간으로 */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-700 shadow-sm px-4 py-3">
              {period && <PeriodPicker months={stats.allMonths} value={period} onChange={p => { setPeriod(p); recordFeatureUse(user?.uid, "sales_period"); }} accent="#1D9E75" />}
            </div>

            {/* ① 히어로 — 선택 기간 매출 강조 + 보조 지표 */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-700 shadow-sm p-5 sm:p-6">
              <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-6">
                <div>
                  <div className="text-sm text-gray-500 dark:text-gray-400">{periodTitle} 매출</div>
                  <div className="flex items-baseline gap-2 mt-1.5 flex-wrap">
                    <span className="text-4xl font-bold text-gray-900 dark:text-gray-100 tabular-nums">{fmtNum(sliceTotal)}</span>
                    <span className="text-base text-gray-500 dark:text-gray-400">만원</span>
                    {momPct !== null && (
                      <span className={`text-xs font-semibold px-2 py-1 rounded-lg ${momPct >= 0 ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300" : "bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-300"}`}>
                        {momPct >= 0 ? "▲" : "▼"} 전월 대비 {momPct >= 0 ? "+" : ""}{momPct}%
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-gray-400 mt-1">≈ {formatManToKorean(sliceTotal)}</div>
                </div>
                <div className="grid grid-cols-3 gap-5 sm:gap-8 shrink-0">
                  <MiniStat label="올해 누적" value={stats.thisYear} />
                  <MiniStat label="예정 매출" value={stats.pending} accent="orange" />
                  <MiniStat label="전체 누적" value={stats.grand} />
                </div>
              </div>
            </div>

            {/* ② 월별 추이 그래프 (크게) */}
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-700 shadow-sm p-5 sm:p-6">
              <div className="flex items-baseline justify-between mb-4">
                <div className="text-base font-bold text-gray-800 dark:text-gray-100">월별 매출 추이</div>
                <div className="text-xs text-gray-400">최근 12개월 · 단위 만원</div>
              </div>
              <div className="flex items-end gap-1.5 h-44">
                {chartData.map(d => (
                  <div key={d.key} className="flex-1 flex flex-col items-center justify-end h-full group">
                    {d.value > 0 && (
                      <div className="text-[10px] text-gray-400 mb-1 tabular-nums">{Math.round(d.value)}</div>
                    )}
                    <div
                      className={`w-full rounded-t-md transition-all ${d.isFuture ? "bg-orange-300" : d.value === stats.thisMonth && d.value > 0 ? "bg-emerald-600" : "bg-emerald-400"}`}
                      style={{ height: `${(d.value / maxValue) * 100}%`, minHeight: d.value > 0 ? "10px" : "2px" }}
                      title={`${d.key}: ${fmtNum(d.value)}만원`}
                    />
                  </div>
                ))}
              </div>
              <div className="flex gap-1.5 mt-2 border-t border-gray-100 dark:border-slate-800 pt-2">
                {chartData.map(d => (
                  <div key={d.key} className={`flex-1 text-center text-[11px] ${d.isFuture ? "text-orange-500 font-medium" : d.value === stats.thisMonth && d.value > 0 ? "text-emerald-600 font-semibold" : "text-gray-400"}`}>{d.label}</div>
                ))}
              </div>
              <div className="flex items-center gap-4 mt-3 text-xs text-gray-600 dark:text-gray-300">
                <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-400"></span>실현</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-emerald-600"></span>이번 달</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-sm bg-orange-300"></span>예정 (미래 잔금)</span>
              </div>
            </div>

            {/* ③ 거래종류 비중(기간) + 기간 명세 */}
            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-5">
              {/* 거래종류 비중 — 선택 기간 */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-700 shadow-sm p-5 sm:p-6">
                <div className="text-base font-bold text-gray-800 dark:text-gray-100 mb-1">거래종류 비중</div>
                <div className="text-xs text-gray-400 mb-4">{periodTitle} 기준</div>
                {slice && slice.total > 0 ? (
                  <div className="space-y-3.5">
                    <DealBar label="매매" value={slice.byDealType.매매} total={slice.total} color="#E24B4A" />
                    <DealBar label="전세" value={slice.byDealType.전세} total={slice.total} color="#378ADD" />
                    <DealBar label="월세" value={slice.byDealType.월세} total={slice.total} color="#1D9E75" />
                  </div>
                ) : (
                  <div className="text-center text-xs text-gray-400 py-8">이 기간엔 매출이 없어요</div>
                )}
              </div>

              {/* 기간 명세 — 선택 기간의 거래 목록 */}
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-gray-200 dark:border-slate-700 shadow-sm p-5 sm:p-6">
                <div className="flex items-baseline justify-between mb-3">
                  <div className="text-base font-bold text-gray-800 dark:text-gray-100">명세 · {periodTitle}</div>
                  <div className="text-xs text-gray-400">{fmtNum(sliceTotal)}만</div>
                </div>
                {slice && slice.items.length > 0 ? (
                  <div className="divide-y divide-gray-100 dark:divide-slate-800 max-h-[360px] overflow-y-auto">
                    {slice.items.map(p => (
                      <div key={p.id} className="flex items-center gap-2 text-xs py-2.5">
                        <span className="whitespace-nowrap text-[10px] px-1.5 py-0.5 rounded bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 text-gray-600 dark:text-gray-300 shrink-0">{p.dealType}</span>
                        <div className="flex-1 min-w-0">
                          <div className="text-gray-700 dark:text-gray-300 truncate">{p.address}</div>
                          <div className="text-[10px] text-gray-400 whitespace-nowrap">{p.balanceDate.slice(0, 10)}{p.id.startsWith(MANUAL_PREFIX) ? " · 직접 입력" : ""}</div>
                        </div>
                        <span className="whitespace-nowrap text-xs font-semibold text-emerald-700 dark:text-emerald-400 shrink-0 tabular-nums">{fmtNum(p.commission)}만</span>
                        <button
                          onClick={() => setEditing(p)}
                          title="수수료 고치기"
                          aria-label="수수료 고치기"
                          className="shrink-0 w-7 h-7 flex items-center justify-center rounded-lg text-gray-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-slate-800 transition-colors"
                        >
                          <span className="material-symbols-outlined text-base">edit</span>
                        </button>
                        <button
                          onClick={() => hideFromSales(p.id, p.address)}
                          title="매출 명세에서 빼기"
                          aria-label="매출 명세에서 빼기"
                          className="shrink-0 w-7 h-7 flex items-center justify-center rounded-lg text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-slate-800 transition-colors"
                        >
                          <span className="material-symbols-outlined text-base">delete</span>
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-center text-xs text-gray-400 py-8">이 기간엔 거래가 없어요 — 위에서 다른 기간을 눌러보세요</div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      {editing && (
        <SaleFormModal
          target={editing === "new" ? null : editing}
          manual={manual}
          pendingDeals={pendingDeals}
          preset={editing === "new" ? preset : null}
          onClose={() => { setEditing(null); setPreset(null); }}
          onSave={saveSale}
        />
      )}
      {showCalc && (
        <CommissionCalculator
          onClose={() => setShowCalc(false)}
          onUse={(fee, dt) => { setPreset({ commission: String(fee), dealType: dt }); setShowCalc(false); setEditing("new"); }}
        />
      )}
    </div>
  );
}

/* ─────── 컴포넌트 ─────── */

type SaleFormResult =
  | { kind: "manual"; id?: string; data: Pick<ManualSale, "date" | "dealType" | "title" | "commission"> }
  | { kind: "deal"; id: string; commission: string };

/* 매출 입력·수정 창 (건의 #242) — 계약 매물에 수수료 적기 / 직접 입력 */
function SaleFormModal({ target, manual, pendingDeals, preset, onClose, onSave }: {
  target: Property | null;               // null = 새로 입력, 아니면 명세에서 누른 건
  manual: ManualSale[];
  pendingDeals: Property[];
  preset?: { commission: string; dealType: DealType } | null;   // 수수료 계산기에서 넘어온 값

  onClose: () => void;
  onSave: (r: SaleFormResult) => Promise<void>;
}) {
  const manualId = target?.id.startsWith(MANUAL_PREFIX) ? target.id.slice(MANUAL_PREFIX.length) : null;
  const m = manualId ? manual.find(x => x.id === manualId) : undefined;
  const [dealId, setDealId] = useState<string>(target && !manualId ? target.id : "");   // 계약 매물 고른 경우
  const [date, setDate] = useState(m?.date || kstDateStr());
  const [dealType, setDealType] = useState<DealType>(m?.dealType || preset?.dealType || "매매");
  const [title, setTitle] = useState(m?.title || "");
  const [commission, setCommission] = useState((target?.commission || preset?.commission || "").replace(/\D/g, ""));
  const [saving, setSaving] = useState(false);

  const deal = target && !manualId ? target : pendingDeals.find(p => p.id === dealId);
  const legal = deal ? calcLegalCommission(deal) : null;

  const save = async () => {
    if (!commission || commission === "0") { alert("수수료(만원)를 적어주세요."); return; }
    if (!deal && !date) { alert("날짜를 골라주세요."); return; }
    setSaving(true);
    try {
      if (deal) await onSave({ kind: "deal", id: deal.id, commission });
      else await onSave({ kind: "manual", id: manualId || undefined, data: { date: date.slice(0, 10), dealType, title: title.trim(), commission } });
      onClose();
    } catch {
      alert("저장하지 못했어요. 잠시 후 다시 해 주세요.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-end sm:items-center justify-center" onClick={onClose}>
      <div className="w-full sm:max-w-md bg-white dark:bg-slate-900 rounded-t-2xl sm:rounded-2xl p-5 max-h-[90vh] overflow-y-auto space-y-4" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div className="text-lg font-bold text-gray-900 dark:text-gray-100">{target ? "매출 고치기" : "매출 입력"}</div>
          <button onClick={onClose} aria-label="닫기" className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-800">
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        {!target && pendingDeals.length > 0 && (
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">계약한 매물에서 고르기</label>
            <select value={dealId} onChange={e => setDealId(e.target.value)}
              className="w-full border border-gray-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-800 dark:text-gray-100">
              <option value="">직접 입력 (매물 없이)</option>
              {pendingDeals.map(p => (
                <option key={p.id} value={p.id}>{p.balanceDate.slice(0, 10)} · {p.dealType} · {p.address}</option>
              ))}
            </select>
          </div>
        )}

        {deal ? (
          <div className="rounded-xl bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 p-3 text-sm space-y-0.5">
            <div className="font-medium text-gray-800 dark:text-gray-100 break-words">{deal.address}</div>
            <div className="text-xs text-gray-500">{deal.dealType} · 잔금일 {deal.balanceDate.slice(0, 10)}</div>
          </div>
        ) : (
          <>
            <KoreanDatePicker value={date} onChange={setDate} label="잔금일 (매출 날짜)" accent="amber" placeholder="날짜 선택" />
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">거래 종류</label>
              <div className="flex gap-1.5">
                {(["매매", "전세", "월세"] as DealType[]).map(t => (
                  <button key={t} type="button" onClick={() => setDealType(t)}
                    className={`whitespace-nowrap flex-1 py-2 rounded-xl text-sm font-semibold border ${dealType === t ? "bg-emerald-600 border-emerald-600 text-white" : "border-gray-200 dark:border-slate-700 text-gray-600 dark:text-gray-300"}`}>
                    {t}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">주소·내용</label>
              <input value={title} onChange={e => setTitle(e.target.value)} placeholder="예: OO아파트 101동 1001호"
                className="w-full border border-gray-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-800 dark:text-gray-100" />
            </div>
          </>
        )}

        <div>
          <label className="block text-sm font-medium text-emerald-700 mb-1">중개 수수료 (만원)</label>
          <input type="text" inputMode="numeric" value={commission}
            onChange={e => setCommission(e.target.value.replace(/\D/g, ""))}
            placeholder="300"
            className="w-full border border-emerald-200 rounded-xl px-3 py-2.5 text-sm bg-white dark:bg-slate-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-emerald-400" />
          {Number(commission) > 0 && (
            <div className="mt-1 text-xs text-gray-500">부가세 10% {(Number(commission) / 10).toLocaleString()}만원 · 부가세 포함 {(Math.round(Number(commission) * 11) / 10).toLocaleString()}만원</div>
          )}
          {legal && (
            <div className="mt-2 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 p-2.5 text-xs text-emerald-800 dark:text-emerald-300 space-y-1">
              <div>법정 수수료(최대) <b>{(Math.round(legal.fee * 10) / 10).toLocaleString()}만원</b></div>
              <div>부가세 10% {(Math.round(legal.fee) / 10).toLocaleString()}만원 · 합계 <b>{(Math.round(legal.fee * 11) / 10).toLocaleString()}만원</b></div>
              <div className="flex flex-wrap gap-1.5">
                <button type="button" onClick={() => setCommission(String(Math.round(legal.fee)))}
                  className="whitespace-nowrap px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium">수수료만 넣기</button>
                <button type="button" onClick={() => setCommission(String(Math.round(legal.fee * 1.1)))}
                  className="whitespace-nowrap px-3 py-1.5 rounded-lg border border-emerald-600 text-emerald-700 dark:text-emerald-300 text-xs font-medium">부가세 포함 넣기</button>
              </div>
            </div>
          )}
          {!legal && <InlineCommissionCalc dealType={deal ? deal.dealType : dealType} onApply={fee => setCommission(String(fee))} />}
        </div>

        <div className="flex gap-2 pt-1">
          <button onClick={onClose} className="whitespace-nowrap flex-1 py-3 rounded-xl border border-gray-200 dark:border-slate-700 text-gray-600 dark:text-gray-300 text-sm font-semibold">취소</button>
          <button onClick={save} disabled={saving} className="whitespace-nowrap flex-1 py-3 rounded-xl bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50">{saving ? "저장 중…" : "저장"}</button>
        </div>
      </div>
    </div>
  );
}

/* 히어로 옆 보조 지표 */
function MiniStat({ label, value, sub, accent }: {
  label: string;
  value: number;
  sub?: string;
  accent?: "orange";
}) {
  const valColor = accent === "orange" ? "text-orange-600 dark:text-orange-400" : "text-gray-900 dark:text-gray-100";
  return (
    <div>
      <div className="text-xs text-gray-400 dark:text-gray-500 whitespace-nowrap">{label}</div>
      <div className={`text-lg font-bold tabular-nums mt-0.5 ${valColor}`}>
        {fmtNum(value)}<span className="text-[11px] font-normal text-gray-400 ml-0.5">만</span>
      </div>
      {sub && <div className="text-[10px] text-gray-400 mt-0.5">{sub}</div>}
    </div>
  );
}

/* 거래종류 비중 — 가로 막대 */
function DealBar({ label, value, total, color }: { label: string; value: number; total: number; color: string }) {
  const pct = total > 0 ? Math.round((value / total) * 100) : 0;
  return (
    <div>
      <div className="flex justify-between items-baseline text-sm mb-1.5">
        <span className="text-gray-700 dark:text-gray-300 font-medium">{label}</span>
        <span className="text-gray-500 dark:text-gray-400 tabular-nums">{fmtNum(value)}만 · {pct}%</span>
      </div>
      <div className="h-2 rounded-full bg-gray-100 dark:bg-slate-800 overflow-hidden">
        <div className="h-2 rounded-full transition-all" style={{ width: `${pct}%`, background: color }} />
      </div>
    </div>
  );
}

function EmptyState({ onLoadSample, onAdd }: { onLoadSample: () => void; onAdd: () => void }) {
  return (
    <div className="bg-white rounded-xl border border-gray-200 p-8 text-center">
      <div className="text-5xl mb-3">📊</div>
      <div className="text-base font-semibold text-gray-900 mb-1">아직 집계된 매출이 없습니다</div>
      <div className="text-xs text-gray-500 mb-4 leading-relaxed">
        위의 <strong>[매출 입력]</strong>을 눌러 계약한 매물의 <strong>중개 수수료</strong>를 적거나<br />
        매물 없이 직접 매출을 입력할 수 있어요.
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button onClick={onAdd} className="whitespace-nowrap text-sm px-4 py-2 rounded-full bg-emerald-600 text-white font-semibold flex items-center gap-1">
          <span className="material-symbols-outlined text-base">add</span>
          매출 입력
        </button>
        <Link href="/properties" className="inline-block text-sm px-4 py-2 rounded-full border-2 border-emerald-500 bg-emerald-50 text-emerald-700 font-semibold">
          🏘️ 매물 관리로 이동
        </Link>
        <button onClick={onLoadSample} className="text-sm px-4 py-2 rounded-full border border-gray-300 text-gray-600 font-semibold flex items-center gap-1">
          <span className="material-symbols-outlined text-base">science</span>
          예시 데이터 넣기
        </button>
      </div>
    </div>
  );
}
