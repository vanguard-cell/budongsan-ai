"use client";

/** 계약 진행 모달 — page.tsx 분리 리팩토링으로 추출 */

import { useState } from "react";
import type { Property } from "@/lib/properties-db";
import type { Customer } from "@/app/customers/customer-types";
import KoreanDatePicker from "@/app/KoreanDatePicker";
import { kstDateStr } from "@/lib/kst";
import { calcLegalCommission } from "@/lib/commission-calc";

export default function ContractProgressModal({ property, onClose, onSave }: {
  property: Property;
  customers?: Customer[];
  onClose: () => void;
  onSave: (p: Property) => Promise<void>;
}) {
  const [form, setForm] = useState<Property>(property);
  const [saving, setSaving] = useState(false);
  const set = <K extends keyof Property>(k: K, v: Property[K]) => setForm(p => ({ ...p, [k]: v }));

  const today = kstDateStr();
  const balanceOverdueLocal = !!form.balanceDate && form.balanceDate.slice(0, 10) <= today;

  const save = async () => {
    if (!form.contractDate && !form.balanceDate) {
      if (!confirm("계약일·잔금일이 비어있습니다. 그래도 저장할까요?")) return;
    }
    // 날짜 순서 검증 — 계약일 ≤ 중도금일 ≤ 잔금일 (계약일은 시간 포함 가능)
    const dateOnly = (v: string) => v ? v.slice(0, 10) : "";
    const cd = dateOnly(form.contractDate);
    const bd = dateOnly(form.balanceDate);
    const errors: string[] = [];
    if (cd && form.downPaymentDate && cd > form.downPaymentDate) {
      errors.push(`• 중도금일(${form.downPaymentDate})이 계약일(${cd})보다 빠릅니다`);
    }
    if (cd && bd && cd > bd) {
      errors.push(`• 잔금일(${bd})이 계약일(${cd})보다 빠릅니다`);
    }
    if (form.downPaymentDate && bd && form.downPaymentDate > bd) {
      errors.push(`• 잔금일(${bd})이 중도금일(${form.downPaymentDate})보다 빠릅니다`);
    }
    if (errors.length > 0) {
      alert("⚠️ 날짜 순서가 잘못되었습니다:\n\n" + errors.join("\n") + "\n\n순서: 계약일 ≤ 중도금일 ≤ 잔금일");
      return;
    }
    setSaving(true);
    try {
      await onSave(form);
    } catch {
      alert("저장 중 오류가 발생했습니다.");
    } finally {
      setSaving(false);
    }
  };

  const hasContract = !!(property.contractDate || property.downPaymentDate || property.balanceDate || property.commission);
  const cancelContract = async () => {
    if (!confirm("계약을 취소할까요?\n\n계약일·중도금일·잔금일·중개수수료가 모두 지워지고, 이 매물은 '내 매물'로 되돌아갑니다.")) return;
    setSaving(true);
    try {
      await onSave({ ...property, contractDate: "", downPaymentDate: "", balanceDate: "", commission: "" });
    } catch {
      alert("계약 취소 중 오류가 발생했습니다.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white rounded-t-2xl sm:rounded-xl w-full sm:max-w-md max-h-[calc(100dvh-5rem)] sm:max-h-[90vh] overflow-y-auto shadow-2xl" onClick={e => e.stopPropagation()}>
        <div className="sticky top-0 bg-white border-b border-gray-100 px-5 py-3 flex items-center justify-between rounded-t-2xl">
          <div>
            <h2 className="text-base font-semibold">📝 계약 진행</h2>
            <p className="text-[10px] text-gray-500 mt-0.5">{form.address}</p>
          </div>
          <button onClick={onClose} className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-gray-100 text-gray-500 text-lg">✕</button>
        </div>

        <div className="p-5 space-y-3">
          <div className="rounded-xl bg-purple-50 border border-purple-200 p-3 text-[11px] text-purple-700">
            💡 계약 체결 시 날짜를 입력하면 스케줄에 자동으로 표시됩니다.<br />
            잔금일이 지나면 자동으로 만기 관리로 이동 가능합니다.
          </div>

          {/* 4개 날짜 — 한국어 캘린더, 계약일은 시간 포함·라벨 강조 */}
          <div className="space-y-3">
            <KoreanDatePicker
              value={form.contractDate}
              onChange={(v) => set("contractDate", v)}
              showTime={true}
              label="📝 계약일 (날짜·시간)"
              accent="purple"
              placeholder="계약 일시 선택"
            />
            <KoreanDatePicker
              value={form.downPaymentDate}
              onChange={(v) => set("downPaymentDate", v)}
              label="💰 중도금일 (선택)"
              accent="pink"
              placeholder="중도금일 선택"
            />
            <div>
              <KoreanDatePicker
                value={form.balanceDate}
                onChange={(v) => set("balanceDate", v)}
                showTime={true}
                label="💵 잔금일 (날짜·시간) ★"
                accent="amber"
                placeholder="잔금 일시 선택"
              />
              <p className="text-[11px] text-red-600 mt-1.5">⚠️ 이 날짜 지나면 자동 알림 → 만기 관리로 이동 가능</p>
            </div>
            <KoreanDatePicker
              value={form.leaseEndDate}
              onChange={(v) => set("leaseEndDate", v)}
              label="⏰ 임대만기일 (전·월세만)"
              accent="orange"
              placeholder="만기일 선택"
            />
            {/* 중개 수수료 입력은 매출 관리로 옮김 (건의 #242) — 기존 값은 그대로 저장됨 */}
            <p className="text-[11px] text-emerald-700">💵 중개 수수료는 <b>매출 관리</b> 화면의 [매출 입력]에서 적어요</p>
            <div className="hidden">
              <label className="block text-sm font-medium text-emerald-700 mb-1">💵 중개 수수료 (만원)</label>
              <input type="text" inputMode="numeric" value={form.commission}
                onChange={e => set("commission", e.target.value.replace(/\D/g, ""))}
                placeholder="300"
                className="w-full border border-emerald-200 rounded-xl px-3 py-2.5 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-400" />
              {(() => {
                const r = calcLegalCommission(form);
                if (!r) return <p className="text-[10px] text-gray-500 mt-1">매물 가격을 입력하면 법정 수수료를 계산해 드려요</p>;
                const fee = Math.round(r.fee * 10) / 10;
                const vat = Math.round(r.fee * 0.1 * 10) / 10;
                return (
                  <div className="mt-2 rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 text-xs text-emerald-800 space-y-1">
                    <div className="font-semibold">🧮 경기도 법정 수수료 (최대)</div>
                    <div>{r.baseAmount.toLocaleString()}만원 × {r.rateText} = <b>{fee.toLocaleString()}만원</b> <span className="text-emerald-600">(부가세 별도 {vat.toLocaleString()}만원)</span></div>
                    {r.note && <div className="text-[11px] text-emerald-600">{r.note}</div>}
                    <button type="button" onClick={() => set("commission", String(Math.round(r.fee)))}
                      className="whitespace-nowrap mt-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium">이 금액 넣기</button>
                  </div>
                );
              })()}
              <p className="text-[10px] text-emerald-600 mt-1">📊 잔금일 기준으로 월별 매출에 합산됩니다</p>
            </div>
          </div>

          {/* 계약 상대방 정보 — 매매=매수인 / 전월세=임차인, 고객관리 검색 연동 */}
          {/* 매도인·매수인·임차인 입력은 매물 등록 화면으로 옮김 (건의 #189) — 계약진행은 날짜만 */}
          {false && (() => {
            const isSale = form.dealType === "매매";
            const partyLabel = isSale ? "매수인" : "임차인";
            const nameKey = isSale ? "buyerName" : "tenantName";
            const phoneKey = isSale ? "buyerPhone" : "tenantPhone";
            return (
            <div className="border border-orange-200 rounded-2xl p-3 bg-orange-50/40 space-y-2">
              <div className="text-xs font-semibold text-orange-700">🤝 {isSale ? "매도인 · 매수인" : partyLabel}</div>

              {isSale && (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-medium text-gray-700 mb-1">매도인 이름</label>
                    <input value={form.ownerName} onChange={e => set("ownerName", e.target.value)}
                      placeholder="홍길동"
                      className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-400" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-gray-700 mb-1">매도인 연락처</label>
                    <input type="tel" value={form.ownerPhone} onChange={e => set("ownerPhone", e.target.value)}
                      placeholder="010-0000-0000"
                      className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-400" />
                  </div>
                </div>
              )}

              {/* 직접 입력 */}
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">{partyLabel} 이름</label>
                  <input value={form[nameKey] ?? ""}
                    onChange={e => { set(nameKey, e.target.value); if (!isSale) set("linkedTenantId", "") }}
                    placeholder="홍길동"
                    className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-400" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">연락처</label>
                  <input type="tel" value={form[phoneKey] ?? ""}
                    onChange={e => { set(phoneKey, e.target.value); if (!isSale) set("linkedTenantId", ""); }}
                    placeholder="010-0000-0000"
                    className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-400" />
                </div>
              </div>
              {/* 보증금/월세 — 전월세만 (매매는 기존 임차인 정보 유지) */}
              {!isSale && <div className="grid grid-cols-2 gap-2 mt-2">
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">보증금 (만원)</label>
                  <input type="text" inputMode="numeric" value={form.tenantDeposit}
                    onChange={e => set("tenantDeposit", e.target.value.replace(/\D/g, ""))}
                    placeholder="1000" className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-400" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-gray-700 mb-1">월세 (만원)</label>
                  <input type="text" inputMode="numeric" value={form.tenantMonthly}
                    onChange={e => set("tenantMonthly", e.target.value.replace(/\D/g, ""))}
                    placeholder="70 (전세는 0)" className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-400" />
                </div>
              </div>}
              {isSale && <p className="text-[10px] text-orange-600">💡 매도인은 기존 집주인 칸 그대로이고, 매수인은 따로 저장됩니다</p>}
            </div>
            );
          })()}

          {balanceOverdueLocal && (
            <div className="rounded-xl bg-red-50 border-2 border-red-300 p-3">
              <div className="text-xs font-bold text-red-700 mb-1">🔔 잔금일이 이미 지났습니다</div>
              <div className="text-[11px] text-red-600">저장 후 카드의 &quot;거래완료 → 만기&quot; 버튼을 누르면 만기 관리로 이동됩니다.</div>
            </div>
          )}

          {hasContract && (
            <button onClick={cancelContract} disabled={saving} className="w-full py-2.5 rounded-xl border border-red-300 text-red-600 text-sm font-semibold whitespace-nowrap hover:bg-red-50 disabled:opacity-60">
              계약 취소 (내 매물로 되돌리기)
            </button>
          )}

          <div className="flex gap-2 pt-2">
            <button onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-gray-200 text-gray-600 text-sm hover:bg-gray-50">취소</button>
            <button onClick={save} disabled={saving} className="flex-1 py-2.5 rounded-xl bg-purple-600 text-white text-sm font-semibold hover:bg-purple-700 disabled:opacity-60">
              {saving ? "저장 중…" : "저장"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/* CommissionDetailModal → /sales 페이지로 이전됨 (lib/sales.ts) */
