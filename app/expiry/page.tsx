"use client";

import { AddressWithUnit } from "../properties/helpers";
import { stripUnit } from "@/lib/address";
import { useRosterUnitInfo, useRosterUniqueNo } from "@/lib/use-roster-unique";
import { keepUnitInRoster, keepUnitsInRoster, syncPeopleToRoster, complexOf, dongHoOf } from "@/lib/roster-db";
import { useState, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { useAuth, recordFeatureUse } from "@/lib/auth-context";
import { confirmBulkDelete } from "@/lib/backup";
import {
  subscribeContracts,
  saveContract as fsSaveContract,
  deleteContract as fsDeleteContract,
  saveContractsBatch,
  migrateFromLocalStorage,
  renewContract,
  type RenewTerm,
} from "@/lib/contracts-db";
import UploadModal, { type MergeStrategy } from "./UploadModal";
import ContractTable, { type ContractSort } from "./ContractTable";
import ContractPanel from "./ContractPanel";
import DatedMemo from "@/app/components/DatedMemo";
import QuickMemoBox from "@/app/components/QuickMemoBox";
import NotifyBell from "../NotifyBell";
import { subscribeMyComplexes, addMyComplex, removeMyComplex, type MyComplex } from "@/lib/properties-db";
import ExportModal from "../ExportModal";
import { downloadVcf, type VcardContact } from "@/lib/vcard";
import { subscribeCustomers } from "@/lib/customers-db";
import { subscribeProperties, type Property, saveProperty, contractBackToProperty, CONTACT_RELATIONS, CARRIERS, parseCarrier, joinCarrier, OPTION_PRESETS, toggleOption, hasOption } from "@/lib/properties-db";
import { exportContracts } from "@/lib/export";
import { printExpiryBoardHTML } from "@/lib/print-pdf";
import type { Customer } from "../customers/customer-types";
import MemoText from "@/app/components/MemoText";
import KoreanDatePicker from "@/app/KoreanDatePicker";
import { matchAllTokens } from "@/lib/search-match";
import { useHoldings } from "@/lib/use-holdings";
import {
  Contract,
  ContractType,
  ContactTarget,
  NotifyStage,
  Severity,
  dDay,
  dDayLabel,
  severityOf,
  severityLabel,
  severityClasses,
  formatPhone,
  defaultEndDate,
  emptyContract,
  buildSmsTemplate,
  smsUrl,
  telUrl,
  uid,
  sampleContracts,
  DEFAULT_SMS_TEMPLATES,
  fullAddress,
  loadCustomSmsTemplates,
  saveCustomSmsTemplate,
  resetCustomSmsTemplate,
  CONTRACT_PROPERTY_TYPES,
  CONTRACT_DIRECTIONS,
} from "./contracts";
import { kstDateStr, localDateStr } from "@/lib/kst";

/** ㎡ → 평 (소수점 1자리) — 매물 등록과 동일 */
function m2ToPyeong(m2: string): string {
  const n = parseFloat((m2 || "").replace(/[^\d.]/g, ""));
  if (!n || isNaN(n)) return "";
  return (Math.round(n / 3.3058 * 10) / 10).toString();
}

type FilterKey = "all" | Severity;

/** 천단위 콤마 — "5000" → "5,000" */
// 대출 입력: 숫자는 3자리마다 쉼표 (글자가 섞여 있어도 숫자 덩어리만 처리)
function fmtLoanInput(s: string): string {
  return s.replace(/\d[\d,]*/g, m => {
    const d = m.replace(/,/g, "");
    return d.length >= 4 ? Number(d).toLocaleString() : d;
  });
}
// 대출 표시: 숫자만 적혀 있으면 만원 단위로 표시
function fmtLoanView(s: string): string {
  const v = fmtLoanInput(s.trim());
  return /^[\d,]+$/.test(v) ? `${v}만원` : v;
}

function fmtNum(s: string): string {
  if (!s) return s;
  const n = parseInt(s.replace(/[^\d]/g, ""), 10);
  return isNaN(n) ? s : n.toLocaleString();
}

/** 주소에서 동·호·층을 뺀 단지 이름 */
function complexBase(c: { address?: string; dong?: string; ho?: string }): string {
  return stripUnit(c.address || "", c.dong, c.ho);
}

/** 매물 종류가 비어 있는 계약의 버튼 이름 */
const UNTYPED = "미지정";

/** 계약의 종류 — 주소에 (상가)(오피스텔)(아파트)처럼 괄호가 있으면 그 말을 우선, 없으면 저장된 종류 */
function typeOf(c: { address?: string; propertyType?: string }): string {
  const m = (c.address || "").match(/\((상가|오피스텔|아파트)\)/);
  return m ? m[1] : (c.propertyType || UNTYPED);
}

export default function ExpiryPage() {
  const router = useRouter();
  const { user, loading: authLoading } = useAuth();

  const [contracts, setContracts] = useState<Contract[]>([]);
  const [allProps, setAllProps] = useState<Property[]>([]);
  const holdingOf = useHoldings(allProps, contracts);  // 같은 전화번호 주인의 보유 호실 수 (건의 #212)
  const [loaded, setLoaded] = useState(false);
  const [migratedCount, setMigratedCount] = useState<number | null>(null);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [showClosed, setShowClosed] = useState(false);
  const [query, setQuery] = useState("");

  const [editing, setEditing] = useState<Contract | null>(null);
  const [renewing, setRenewing] = useState<Contract | null>(null);   // 재계약(연장) 모달
  const [smsTarget, setSmsTarget] = useState<{ contract: Contract; target: ContactTarget } | null>(null);
  // 뷰: 카드(기존) / 표(엑셀형) — 마지막 선택 기억
  const [viewStyle, setViewStyleState] = useState<"card" | "table">(() => {
    try { return localStorage.getItem("dealdone_contracts_view") === "table" ? "table" : "card"; } catch { return "card"; }
  });
  const setViewStyle = (v: "card" | "table") => {
    setViewStyleState(v);
    if (v === "table") recordFeatureUse(user?.uid, "expiry_view_table");
    try { localStorage.setItem("dealdone_contracts_view", v); } catch {}
  };
  const [panelId, setPanelId] = useState<string | null>(null);    // 우측 패널 (표/카드 공용)
  const [sortBy, setSortBy] = useState<ContractSort>("endAsc");   // 표 헤더 정렬
  const [colSearch, setColSearch] = useState<Record<string, string>>({});   // 표 컬럼 헤더 검색
  const [selComplex, setSelComplex] = useState("");   // 단지·동·호로 찾기
  const [selDong, setSelDong] = useState("");
  const [selHo, setSelHo] = useState("");
  const [showComplexSearch, setShowComplexSearch] = useState(true);
  const [typeFilter, setTypeFilter] = useState("");   // 매물 종류(아파트·오피스텔 등)별 보기
  const onColSearch = (col: string, term: string) => setColSearch(s => ({ ...s, [col]: term }));
  const [showUpload, setShowUpload] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showSmsSettings, setShowSmsSettings] = useState(false);
  const [customers, setCustomers] = useState<Customer[]>([]);
  // 내 단지 목록 — 내 매물로 넘길 때 등록된 단지인지 확인용
  const [mainComplexes, setMainComplexes] = useState<MyComplex[]>([]);
  useEffect(() => {
    if (!user?.agencyId) return;
    return subscribeMyComplexes(user.agencyId, setMainComplexes);
  }, [user?.agencyId]);

  // 알림용 고객 데이터 (가벼운 구독)
  useEffect(() => {
    if (!user) return;
    const unsub = subscribeCustomers(user.agencyId, setCustomers);
    return () => unsub();
  }, [user]);

  /* 비로그인 → /login 으로 */
  useEffect(() => {
    if (!authLoading && !user) {
      router.replace("/login?redirect=/expiry");
    }
  }, [authLoading, user, router]);

  // 홈 빠른 실행 "계약 추가" 진입 (?new=1) → 추가 모달 바로 열기
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (new URLSearchParams(window.location.search).get("new") === "1") {
      setEditing(emptyContract());
    }
  }, []);

  // 통합 검색에서 들어오면 (?focus=<계약id>) 해당 계약 상세 패널 바로 열기
  useEffect(() => {
    if (typeof window === "undefined") return;
    const focusId = new URLSearchParams(window.location.search).get("focus");
    if (focusId) { setPanelId(focusId); setShowClosed(true); }
    // 홈 검색에서 만기관리에만 있는 건이면 (?q=검색어) 검색칸에 넣고 바로 보여줌
    const qs = new URLSearchParams(window.location.search).get("q");
    if (qs) setQuery(qs);
  }, []);

  /* 데이터 실시간 구독 + 첫 진입 시 localStorage 마이그레이션 */
  useEffect(() => {
    if (!user) return;
    let unsub: (() => void) | undefined;

    (async () => {
      // 1) localStorage에 남아있는 기존 데이터 마이그레이션 (1회)
      try {
        const moved = await migrateFromLocalStorage(user.agencyId);
        if (moved > 0) setMigratedCount(moved);
      } catch (e) {
        console.error("마이그레이션 오류:", e);
      }

      // 2) 실시간 구독 시작 — 다른 기기에서 변경 시 자동 반영
      unsub = subscribeContracts(user.agencyId, (list) => {
        setContracts(list);
        setLoaded(true);
      });
    })();

    return () => { if (unsub) unsub(); };
  }, [user]);

  // 보유 건수 표시용 — 내 매물 목록도 함께 받아 둠 (건의 #212)
  useEffect(() => {
    if (!user?.agencyId) return;
    return subscribeProperties(user.agencyId, setAllProps);
  }, [user?.agencyId]);

  /* ── 정렬 + 필터 ── */
  const filtered = useMemo(() => {
    const withDday = contracts.map(c => ({ c, d: dDay(c.endDate), s: severityOf(dDay(c.endDate)) }));
    const addrTerm = (colSearch.address || "").trim().toLowerCase();
    const regionTerm = (colSearch.region || "").trim().toLowerCase();

    return withDday
      .filter(({ c }) => (showClosed ? c.status !== "active" : c.status === "active"))
      .filter(({ s }) => (filter === "all" ? true : s === filter))
      .filter(({ c }) => !typeFilter || typeOf(c) === typeFilter)
      .filter(({ c }) => !selComplex || complexBase(c) === selComplex)
      .filter(({ c }) => !selDong || (c.dong || "") === selDong)
      .filter(({ c }) => !selHo.trim() || (c.ho || "").includes(selHo.trim()))
      .filter(({ c }) => {
        if (!addrTerm && !regionTerm) return true;
        const addr = [c.address, c.dong, c.ho].filter(Boolean).join(" ").toLowerCase();
        return (!addrTerm || addr.includes(addrTerm)) && (!regionTerm || addr.includes(regionTerm));
      })
      .filter(({ c }) => {
        if (!query.trim()) return true;
        const q = query.trim().toLowerCase();
        return (
          c.address.toLowerCase().includes(q) ||
          c.tenantName.toLowerCase().includes(q) ||
          c.landlordName.toLowerCase().includes(q) ||
          c.tenantPhone.includes(q) ||
          c.landlordPhone.includes(q) ||
          matchAllTokens(q, [c.address, c.dong, c.ho, c.tenantName, c.landlordName, c.tenantPhone, c.landlordPhone])
        );
      })
      .sort((a, b) => {
        if (sortBy === "endDesc") return b.d - a.d;
        if (sortBy === "newest") return b.c.createdAt - a.c.createdAt;
        if (sortBy === "unit") {   // 동호수순 — 단지 이름 → 동 → 호 (숫자 크기대로, 비어 있으면 뒤로)
          const n = (v?: string) => { const m = (v || "").match(/\d+/); return m ? Number(m[0]) : Infinity; };
          const base = complexBase(a.c).localeCompare(complexBase(b.c), "ko");
          if (base) return base;
          const dg = n(a.c.dong) - n(b.c.dong);
          if (dg && !Number.isNaN(dg)) return dg;
          const hg = n(a.c.ho) - n(b.c.ho);
          return hg && !Number.isNaN(hg) ? hg : a.d - b.d;
        }
        return a.d - b.d;   // endAsc (기본) — 만기 빠른순
      });
  }, [contracts, filter, showClosed, query, sortBy, colSearch, typeFilter, selComplex, selDong, selHo]);

  /* 단지·동·호로 찾기 — 선택한 종류의 단지 목록 */
  const complexList = useMemo(() => {
    const m = new Map<string, number>();
    contracts
      .filter(c => (showClosed ? c.status !== "active" : c.status === "active"))
      .filter(c => !typeFilter || typeOf(c) === typeFilter)
      .forEach(c => { const k = complexBase(c); if (k) m.set(k, (m.get(k) || 0) + 1); });
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0], "ko"));
  }, [contracts, showClosed, typeFilter]);
  const dongList = useMemo(() => {
    if (!selComplex) return [];
    const m = new Map<string, number>();
    contracts
      .filter(c => (showClosed ? c.status !== "active" : c.status === "active"))
      .filter(c => complexBase(c) === selComplex && c.dong)
      .forEach(c => m.set(c.dong!, (m.get(c.dong!) || 0) + 1));
    const num = (s: string) => parseInt(s.replace(/\D/g, ""), 10) || 0;
    return Array.from(m.entries()).sort((a, b) => num(a[0]) - num(b[0]));
  }, [contracts, showClosed, selComplex]);

  /* 매물 종류별 버튼 목록 — 등록 화면 순서대로, 종류 없는 계약은 '미지정' */
  const typeList = useMemo(() => {
    const m = new Map<string, number>();
    CONTRACT_PROPERTY_TYPES.forEach(t => m.set(t, 0));   // 계약이 없는 종류도 버튼은 항상 보이게
    contracts
      .filter(c => (showClosed ? c.status !== "active" : c.status === "active"))
      .forEach(c => {
        const k = typeOf(c);
        m.set(k, (m.get(k) || 0) + 1);
      });
    const order: string[] = [...CONTRACT_PROPERTY_TYPES, UNTYPED];
    return Array.from(m.entries()).filter(([k, n]) => n > 0 || k !== UNTYPED).sort((a, b) => {
      const ia = order.indexOf(a[0]), ib = order.indexOf(b[0]);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    });
  }, [contracts, showClosed]);

  /* ── 요약 카운트 ── */
  const counts = useMemo(() => {
    const active = contracts.filter(c => c.status === "active");
    const result = { danger: 0, warning: 0, caution: 0, notice: 0, safe: 0, all: active.length };
    for (const c of active) {
      result[severityOf(dDay(c.endDate))]++;
    }
    return result;
  }, [contracts]);

  /* ── CRUD (Firestore) ── */
  const upsertContract = async (c: Contract): Promise<boolean> => {
    if (!user) return false;
    // 중복 검사 — 같은 주소·동·호 계약이 이미 있으면 경고 (자기 자신·종료 제외)
    const norm = (s: string) => (s || "").replace(/\s+/g, "").toLowerCase();
    const dup = contracts.find(x =>
      x.id !== c.id &&
      x.status !== "closed" &&
      norm(x.address) === norm(c.address) &&
      (x.dong || "") === (c.dong || "") &&
      (x.ho || "") === (c.ho || "") &&
      c.address.trim() !== ""
    );
    if (dup) {
      const where = [dup.address, dup.dong && `${dup.dong}동`, dup.ho && `${dup.ho}호`].filter(Boolean).join(" ");
      if (!confirm(`⚠️ 이미 등록된 계약이 있습니다:\n${where}\n\n그래도 새로 등록할까요?\n(중복이 싫으면 [취소] 후 기존 계약을 수정하세요)`)) {
        return false;
      }
    }
    await fsSaveContract(user.agencyId, c);
    // 고객명단 반영은 기다리지 않음 — 저장 창이 바로 닫히게
    syncPeopleToRoster(user.agencyId, c, true).catch(e => console.warn("[expiry] 명단 반영 실패:", e));
    // 실시간 구독이 자동 반영하지만, 즉시 반응 위해 낙관적 업데이트
    setContracts(prev => {
      const idx = prev.findIndex(x => x.id === c.id);
      if (idx === -1) return [...prev, c];
      const next = [...prev];
      next[idx] = c;
      return next;
    });
    return true;
  };

  const closeContract = async (id: string) => {
    if (!user) return;
    if (!confirm("이 계약을 '관리 종료(보관)'할까요?\n더 이상 관리하지 않는 계약을 목록에서 내려 보관합니다. (삭제 아님 · 종료 보기에서 다시 확인·복구 가능)")) return;
    const target = contracts.find(c => c.id === id);
    if (!target) return;
    await fsSaveContract(user.agencyId, { ...target, status: "closed" });
    recordFeatureUse(user.uid, "contract_close");
  };

  const reopenContract = async (id: string) => {
    if (!user) return;
    const target = contracts.find(c => c.id === id);
    if (!target) return;
    await fsSaveContract(user.agencyId, { ...target, status: "active" });
  };

  const doRenew = async (prev: Contract, term: RenewTerm) => {
    if (!user) return;
    await renewContract(user.agencyId, prev, term);
    recordFeatureUse(user.uid, "contract_renew");
    setRenewing(null);
    setPanelId(null);
  };

  const deleteContract = async (id: string) => {
    if (!user) return;
    if (!confirm("이 계약을 영구 삭제할까요? 되돌릴 수 없습니다.")) return;
    // 고객명단에서는 없어지면 안 되므로, 지우기 전에 명단에 세대를 남겨 둔다 (건의 #198)
    const target = contracts.find(x => x.id === id);
    if (target) { try { await keepUnitInRoster(user.agencyId, target); } catch (e) { console.warn("[expiry] 명단 보존 실패:", e); } }
    await fsDeleteContract(user.agencyId, id);
  };

  /**
   * 매물복사 — 계약 내용(단지·동호수·가격·임차인·메모 등)을 그대로 복사해 새 계약 등록 창을 연다.
   * 새 id/등록일/상태만 새로 만들고, 고객·재계약·매물 연결 정보는 가져오지 않는다.
   */
  const cloneSameComplex = (c: Contract) => {
    const fresh = emptyContract();
    setEditing({
      ...c,
      address: stripUnit(c.address || "", c.dong, c.ho),
      // 화면에 보이는 종류(주소의 (오피스텔) 표시 우선)를 그대로 따라가게
      propertyType: (typeOf(c) === UNTYPED ? c.propertyType : typeOf(c)) as Contract["propertyType"],
      id: fresh.id,
      createdAt: fresh.createdAt,
      status: "active",
      linkedCustomerId: undefined,
      fromPropertyId: undefined,
      renewedFromId: undefined,
    });
  };

  /**
   * 만기관리 → 매물 관리로 되돌리기 (재모집)
   * - Contract를 closed로 변경 (이력 보존)
   * - Property로 새로 생성하여 광고 시작
   */
  const jumpReopenAsProperty = async (c: Contract) => {
    if (!user) return;
    const baseName = complexBase(c);
    if (!mainComplexes.some(m => m.name === baseName)) {
      alert(`⚠️ '${baseName}'은(는) 내 단지 목록에 등록된 단지가 아니에요.\n\n내 매물 화면에서 이 단지를 먼저 등록한 뒤 다시 눌러주세요.`);
      return;
    }
    if (!confirm(
      `${c.address}\n\n매물 관리로 되돌릴까요? (재모집)\n→ 새 매물로 광고 시작\n→ 이 만기 카드는 '종료'로 보존됩니다\n→ 매물 관리 페이지로 이동합니다`,
    )) return;
    try {
      const prop = contractBackToProperty({
        address: c.address, type: c.type, deposit: c.deposit, monthly: c.monthly,
        landlordName: c.landlordName, landlordPhone: c.landlordPhone, landlordCarrier: c.landlordCarrier, extraContacts: c.extraContacts, memo: c.memo,
        dong: c.dong, ho: c.ho, propertyType: c.propertyType,
        area: c.area, unitType: c.unitType, uniqueNo: c.uniqueNo, direction: c.direction, rooms: c.rooms, options: c.options, loan: c.loan,
        tenantName: c.tenantName, tenantPhone: c.tenantPhone, endDate: c.endDate,
      });
      // 1. 새 매물 저장
      await saveProperty(user.agencyId, prop);
      // 2. 원 계약을 closed로 (이력 보존)
      await fsSaveContract(user.agencyId, { ...c, status: "closed" });
      recordFeatureUse(user.uid, "contract_reopen");
      // 3. 매물 관리 페이지로 자동 이동 — 사용자가 결과 즉시 확인
      router.push("/properties");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.error("[reopenAsProperty] 실패:", e);
      alert(`처리 중 오류가 발생했습니다.\n\n${msg}\n\n권한 오류라면 Firebase Console에서 Rules 재배포가 필요할 수 있습니다.`);
    }
  };

  const addMemo = (c: Contract) => async (text: string) => {
    if (!user) return;
    await fsSaveContract(user.agencyId, { ...c, memo: c.memo ? `${c.memo}\n${text}` : text });
  };

  const loadSampleData = async () => {
    if (!user) return;
    if (contracts.length > 0) {
      if (!confirm("기존 계약 데이터가 있습니다. 예시 데이터를 추가할까요? (기존 데이터는 유지됩니다)")) return;
    }
    await saveContractsBatch(user.agencyId, sampleContracts());
  };

  const clearAllData = async () => {
    if (!user) return;
    if (!(await confirmBulkDelete(user.agencyId, "만기 계약", contracts.length))) return;
    try { await keepUnitsInRoster(user.agencyId, contracts); } catch (e) { console.warn("[expiry] 명단 보존 실패:", e); }
    // 직렬 삭제 (한 사용자 범위라 일반 사용량에서 충분)
    for (const c of contracts) {
      await fsDeleteContract(user.agencyId, c.id);
    }
  };

  const handleUploadConfirm = async (toSave: Contract[], strategy: MergeStrategy) => {
    if (!user) return;
    if (strategy === "replace") {
      // 기존 데이터 전부 삭제 후 일괄 저장 — 지우기 전 백업·확인
      if (contracts.length > 0 && !(await confirmBulkDelete(user.agencyId, "기존 만기 계약", contracts.length))) return;
      try { await keepUnitsInRoster(user.agencyId, contracts); } catch (e) { console.warn("[expiry] 명단 보존 실패:", e); }
      for (const c of contracts) {
        await fsDeleteContract(user.agencyId, c.id);
      }
    }
    await saveContractsBatch(user.agencyId, toSave);
  };

  /* 인증 처리 중 / 로그인 안 됨 */
  if (authLoading || !user) {
    return <div className="min-h-screen flex items-center justify-center text-gray-400 text-sm">불러오는 중…</div>;
  }

  /* 만기관리 전화번호 → 폰 연락처용 .vcf (같은 번호는 1번만) */
  const exportContacts = () => {
    const seen = new Set<string>();
    const list: VcardContact[] = [];
    const add = (name: string | undefined, phone: string | undefined, role: string, c: Contract) => {
      const digits = (phone || "").replace(/\D/g, "");
      if (digits.length < 8 || seen.has(digits)) return;
      seen.add(digits);
      const dh = dongHoOf(c.address, c.dong, c.ho);
      const where = [complexOf(c.address, c.dong, c.ho), dh.dong && `${dh.dong}동`, dh.ho && `${dh.ho}호`].filter(Boolean).join(" ");
      list.push({ name: [name || role, where].filter(Boolean).join(" "), phone: (phone || "").trim(), note: role });
    };
    for (const c of contracts) {
      add(c.landlordName, c.landlordPhone, "집주인", c);
      add(c.tenantName, c.tenantPhone, "임차인", c);
      for (const x of c.extraContacts ?? []) add(x.name, x.phone, (!x.relation || x.relation === "기타") ? "집주인" : x.relation, c);
    }
    if (list.length === 0) { alert("내보낼 전화번호가 없습니다."); return; }
    downloadVcf(list, "딜던_연락처.vcf");
    recordFeatureUse(user?.uid, "expiry_vcf");
  };

  return (
    <div className={`transition-[padding] duration-300 ease-out ${panelId ? "xl:pr-[400px]" : ""}`}>
      <div className="w-full">

        {/* 마이그레이션 안내 */}
        {migratedCount !== null && migratedCount > 0 && (
          <div className="bg-green-50 border border-green-200 rounded-2xl px-3 py-2 mb-4 text-xs text-green-800">
            ✅ 기존 기기 저장 데이터 {migratedCount}건을 클라우드로 옮겼습니다. 이제 PC·폰에서 같이 보실 수 있어요.
          </div>
        )}

        {/* Stitch 톤 페이지 헤더 — 좌측 제목 + 우측 액션 (내 매물과 동일 패턴) */}
        <section className="flex flex-col md:flex-row md:justify-between md:items-end gap-4 mb-6">
          <div>
            <h2 className="flex items-center gap-2 text-2xl sm:text-3xl font-bold text-gray-900 dark:text-gray-100">
              <span className="material-symbols-outlined text-blue-600 dark:text-blue-400" style={{ fontSize: "2rem" }}>event_busy</span>
              만기 관리
            </h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mt-1.5">
              만기 5 / 4 / 3 / 2개월 전 자동 분류 — 임차인·임대인에게 바로 연락
            </p>
          </div>

          <div className="flex flex-wrap gap-2 items-center">
            <NotifyBell contracts={contracts} customers={customers} />
            {/* 보조 액션 그룹 */}
            <div className="flex gap-1 bg-gray-100 dark:bg-slate-800 p-1 rounded-xl">
              <button
                onClick={() => setShowSmsSettings(true)}
                title="문자 문구 설정"
                className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-300 hover:bg-white dark:hover:bg-slate-700 transition-colors flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-base">edit_note</span>
                <span className="hidden sm:inline">문구 설정</span>
              </button>
              <button
                data-owner-only onClick={() => setShowUpload(true)}
                title="엑셀 일괄 업로드"
                className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-300 hover:bg-white dark:hover:bg-slate-700 transition-colors flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-base">upload_file</span>
                <span className="hidden sm:inline">엑셀 업로드</span>
              </button>
              <button
                onClick={() => setShowExport(true)}
                title="엑셀 내보내기"
                className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-300 hover:bg-white dark:hover:bg-slate-700 transition-colors flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-base">download</span>
                <span className="hidden sm:inline">내보내기</span>
              </button>
              <button
                onClick={exportContacts}
                title="전화번호를 폰 연락처로 가져올 수 있는 파일(.vcf)을 받습니다"
                className="hidden px-3 py-2 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-300 hover:bg-white dark:hover:bg-slate-700 transition-colors items-center gap-1.5 whitespace-nowrap"
              >
                <span className="material-symbols-outlined text-base">contacts</span>
                <span className="hidden sm:inline">연락처 내보내기</span>
              </button>
              <button
                data-owner-only onClick={loadSampleData}
                title="예시 계약 6건 추가"
                className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-700 dark:text-gray-300 hover:bg-white dark:hover:bg-slate-700 transition-colors flex items-center gap-1.5"
              >
                <span className="material-symbols-outlined text-base">science</span>
                <span className="hidden sm:inline">예시</span>
              </button>
              {contracts.length > 0 && (
                <button
                  data-owner-only onClick={clearAllData}
                  title="모든 계약 데이터 삭제"
                  className="px-3 py-2 rounded-lg text-xs font-semibold text-gray-500 hover:text-red-600 hover:bg-white dark:hover:bg-slate-700 transition-colors flex items-center gap-1.5"
                >
                  <span className="material-symbols-outlined text-base">delete_sweep</span>
                  <span className="hidden sm:inline">전체 삭제</span>
                </button>
              )}
            </div>
            {/* 뷰 토글 — 카드 / 표 */}
            <div className="inline-flex rounded-lg border border-[var(--sidebar-bd)] overflow-hidden text-xs font-semibold">
              <button onClick={() => setViewStyle("card")}
                className={`px-3 py-2 flex items-center gap-1 transition-colors ${viewStyle === "card" ? "bg-[var(--tint-blue-bg)] text-[var(--tint-blue-tx)]" : "bg-white dark:bg-slate-900 text-gray-500 hover:text-gray-800 dark:hover:text-gray-200"}`}>
                <span className="material-symbols-outlined text-[15px] leading-none">grid_view</span>카드
              </button>
              <button onClick={() => setViewStyle("table")}
                className={`px-3 py-2 flex items-center gap-1 border-l border-[var(--sidebar-bd)] transition-colors ${viewStyle === "table" ? "bg-[var(--tint-blue-bg)] text-[var(--tint-blue-tx)]" : "bg-white dark:bg-slate-900 text-gray-500 hover:text-gray-800 dark:hover:text-gray-200"}`}>
                <span className="material-symbols-outlined text-[15px] leading-none">table_rows</span>표
              </button>
            </div>

            {/* 메인 액션 */}
            <button
              data-owner-only onClick={() => setEditing(emptyContract())}
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-bold text-sm flex items-center gap-1.5 transition-all shadow-md hover:scale-[1.02] active:scale-95"
            >
              <span className="material-symbols-outlined text-lg">add</span>
              계약 추가
            </button>
          </div>
        </section>

        {/* 요약 카드 */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 sm:gap-3 mb-5">
          <SummaryCard label="5개월 이내" count={counts.notice} severity="notice" />
          <SummaryCard label="4개월 이내" count={counts.caution} severity="caution" />
          <SummaryCard label="3개월 이내" count={counts.warning} severity="warning" />
          <SummaryCard label="2개월 이내" count={counts.danger} severity="danger" />
          <SummaryCard label="안전 5개월 초과" count={counts.safe} severity="safe" className="col-span-2 sm:col-span-1" />
        </div>

        {/* 필터 / 검색 */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-3 sm:p-4 mb-4">
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <FilterChip active={filter === "all"} onClick={() => setFilter("all")}>
              전체 ({counts.all})
            </FilterChip>
            <FilterChip active={filter === "notice"} onClick={() => setFilter("notice")} severity="notice">
              🔵 5개월 ({counts.notice})
            </FilterChip>
            <FilterChip active={filter === "caution"} onClick={() => setFilter("caution")} severity="caution">
              🟢 4개월 ({counts.caution})
            </FilterChip>
            <FilterChip active={filter === "warning"} onClick={() => setFilter("warning")} severity="warning">
              🟠 3개월 ({counts.warning})
            </FilterChip>
            <FilterChip active={filter === "danger"} onClick={() => setFilter("danger")} severity="danger">
              🔴 2개월 ({counts.danger})
            </FilterChip>
            <div className="flex-1" />
            <label className="flex items-center gap-1.5 text-xs text-gray-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={showClosed}
                onChange={e => setShowClosed(e.target.checked)}
                className="w-3.5 h-3.5 accent-blue-600"
              />
              종료·보관 보기
            </label>
          </div>
          {typeList.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 mb-3">
              <span className="text-[11px] text-gray-400 mr-0.5">종류</span>
              <FilterChip active={!typeFilter} onClick={() => { setTypeFilter(""); setSelComplex(""); setSelDong(""); setSelHo(""); }}>
                전체
              </FilterChip>
              {typeList.map(([name, n]) => (
                <FilterChip key={name} active={typeFilter === name} onClick={() => { setTypeFilter(typeFilter === name ? "" : name); setSelComplex(""); setSelDong(""); setSelHo(""); }}>
                  {name} ({n})
                </FilterChip>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5 mb-3">
            <span className="text-[11px] text-gray-400 mr-0.5">정렬</span>
            {([
              { key: "endAsc", label: "만기 빠른순" },
              { key: "unit", label: "🏢 동호수순" },
              { key: "newest", label: "최근 등록순" },
            ] as const).map(o => (
              <FilterChip key={o.key} active={sortBy === o.key} onClick={() => setSortBy(o.key)}>
                <span className="whitespace-nowrap">{o.label}</span>
              </FilterChip>
            ))}
          </div>
          {complexList.length > 0 && (
            <div className="mb-2">
              <button onClick={() => setShowComplexSearch(v => !v)}
                className="flex items-center gap-1 text-[12px] font-semibold text-blue-600 hover:underline whitespace-nowrap">
                <span className="material-symbols-outlined text-[16px] leading-none">{showComplexSearch ? "expand_less" : "manage_search"}</span>
                단지·동·호로 찾기
                {(selComplex || selDong || selHo) && <span className="ml-1 w-1.5 h-1.5 rounded-full bg-blue-600" />}
              </button>
              {showComplexSearch && (
                <div className="border border-blue-100 rounded-xl bg-blue-50/40 p-2.5 mt-1.5">
                  <div className="grid grid-cols-2 gap-1.5">
                    <select value={selComplex}
                      onChange={e => { setSelComplex(e.target.value); setSelDong(""); setSelHo(""); }}
                      className="col-span-2 min-w-0 border border-gray-200 rounded-lg px-2 py-2 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-blue-400">
                      <option value="">{typeFilter ? `${typeFilter} 단지 전체` : "단지 전체"}</option>
                      {complexList.map(([name, n]) => (
                        <option key={name} value={name}>{name} ({n})</option>
                      ))}
                    </select>
                    <select value={selDong} disabled={!selComplex}
                      onChange={e => setSelDong(e.target.value)}
                      className="min-w-0 border border-gray-200 rounded-lg px-2 py-2 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-blue-400 disabled:bg-gray-100 disabled:text-gray-400">
                      <option value="">동 전체</option>
                      {dongList.map(([d, n]) => (
                        <option key={d} value={d}>{d}동 ({n})</option>
                      ))}
                    </select>
                    <input type="text" value={selHo} onChange={e => setSelHo(e.target.value)} placeholder="호수"
                      className="min-w-0 border border-gray-200 rounded-lg px-2 py-2 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-blue-400" />
                  </div>
                  {(selComplex || selDong || selHo) && (
                    <button onClick={() => { setSelComplex(""); setSelDong(""); setSelHo(""); }}
                      className="mt-1.5 text-[11px] text-gray-500 hover:text-red-600 whitespace-nowrap">✕ 조회 초기화</button>
                  )}
                </div>
              )}
            </div>
          )}
          <input
            type="text"
            placeholder="🔍 주소 · 이름 · 연락처 검색"
            value={query}
            onChange={e => setQuery(e.target.value)}
            className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        {/* 목록 */}
        {!loaded ? (
          <div className="text-center text-gray-400 py-12">불러오는 중…</div>
        ) : filtered.length === 0 ? (
          <EmptyState
            isFirstUse={contracts.length === 0}
            onAdd={() => setEditing(emptyContract())}
          />
        ) : viewStyle === "table" ? (
          <ContractTable
            list={filtered}
            selectedId={panelId || undefined}
            onRowClick={c => setPanelId(c.id)}
            sortBy={sortBy}
            onSortChange={s => { setSortBy(s); recordFeatureUse(user?.uid, "expiry_sort"); }}
            filter={filter}
            onFilterChange={f => { setFilter(f); recordFeatureUse(user?.uid, "expiry_filter"); }}
            colSearch={colSearch}
            onColSearch={onColSearch}
            onPatch={async (c, patch) => { if (user) await fsSaveContract(user.agencyId, { ...c, ...patch }); }}
          />
        ) : (
          <div className="space-y-2.5">
            {filtered.map(({ c, d, s }) => (
              <ContractRow
                key={c.id}
                contract={c}
                holding={holdingOf(c.landlordPhone, c.address, c.dong, c.ho)}
                dday={d}
                severity={s}
                onEdit={() => setEditing({ ...c })}
                onClose={() => closeContract(c.id)}
                onReopen={() => reopenContract(c.id)}
                onDelete={() => deleteContract(c.id)}
                onSms={target => { recordFeatureUse(user?.uid, "expiry_sms"); setSmsTarget({ contract: c, target }); }}
                onJumpCustomer={c.linkedCustomerId && customers.some(cu => cu.id === c.linkedCustomerId)
                  ? () => router.push(`/customers?focus=${c.linkedCustomerId}`)
                  : undefined}
                onReopenAsProperty={() => jumpReopenAsProperty(c)}
                onCloneSameComplex={() => cloneSameComplex(c)}
                onAddMemo={addMemo(c)}
              />
            ))}
          </div>
        )}

        <p className="text-center text-[11px] text-gray-400 mt-6 leading-relaxed">
          ☁️ Google Cloud 서울 리전에 암호화 저장 — PC·폰 자동 동기화
        </p>
      </div>

      {/* 우측 패널 — 표/카드 행 선택 시 상세 */}
      <ContractPanel
        contract={panelId ? contracts.find(x => x.id === panelId) || null : null}
        onClose={() => setPanelId(null)}
        onEdit={c => setEditing({ ...c })}
        onAddMemo={c => addMemo(c)}
        onSms={(c, target) => { recordFeatureUse(user?.uid, "expiry_sms"); setSmsTarget({ contract: c, target }); }}
        onCloneSameComplex={c => { cloneSameComplex(c); setPanelId(null); }}
        onReopenAsProperty={c => jumpReopenAsProperty(c)}
        onCloseContract={c => closeContract(c.id)}
        onRenew={c => setRenewing({ ...c })}
        onJumpCustomer={panelId && (() => {
          const c = contracts.find(x => x.id === panelId);
          return c?.linkedCustomerId && customers.some(cu => cu.id === c.linkedCustomerId);
        })() ? (c => router.push(`/customers?focus=${c.linkedCustomerId}`)) : undefined}
      />

      {/* 추가/수정 모달 */}
      {editing && (
        <EditModal
          contract={editing}
          onClose={() => setEditing(null)}
          onSave={async (c) => {
            const ok = await upsertContract(c);
            if (ok) setEditing(null);
          }}
        />
      )}

      {/* 재계약(연장) 모달 */}
      {renewing && (
        <RenewModal
          contract={renewing}
          onClose={() => setRenewing(null)}
          onSave={term => doRenew(renewing, term)}
        />
      )}

      {/* 문자 모달 */}
      {smsTarget && (
        <SmsModal
          contract={smsTarget.contract}
          target={smsTarget.target}
          onClose={() => setSmsTarget(null)}
          onSent={async note => {
            const latest = contracts.find(x => x.id === smsTarget.contract.id) ?? smsTarget.contract;
            await addMemo(latest)(note);
          }}
        />
      )}

      {/* 엑셀 업로드 모달 */}
      {showUpload && (
        <UploadModal
          existing={contracts}
          onClose={() => setShowUpload(false)}
          onConfirm={handleUploadConfirm}
        />
      )}

      {/* 문구 설정 모달 */}
      {showSmsSettings && (
        <SmsTemplateSettingsModal onClose={() => setShowSmsSettings(false)} />
      )}

      {/* 내보내기 모달 */}
      {showExport && (
        <ExportModal
          type="contracts"
          totalCount={contracts.length}
          activeCount={contracts.filter(c => c.status === "active").length}
          onClose={() => setShowExport(false)}
          onExport={(opt) => { recordFeatureUse(user?.uid, "expiry_export"); return exportContracts(contracts, opt); }}
          onPrintPDF={() => { recordFeatureUse(user?.uid, "expiry_print"); printExpiryBoardHTML(contracts); }}
        />
      )}
    </div>
  );
}

/* ───────── 요약 카드 ───────── */
function SummaryCard({ label, count, severity, className = "" }: { label: string; count: number; severity: Severity; className?: string }) {
  const cls = severityClasses(severity);
  return (
    <div className={`rounded-2xl border p-3 sm:p-4 ${cls.row} ${className}`}>
      <div className="flex items-center gap-2 mb-1">
        <div className={`w-2 h-2 rounded-full ${cls.dot}`} />
        <div className="text-[11px] sm:text-xs text-gray-600">{label}</div>
      </div>
      <div className="text-xl sm:text-2xl font-bold text-gray-900">{count}<span className="text-sm font-normal text-gray-500 ml-1">건</span></div>
    </div>
  );
}

/* ───────── 필터 칩 ───────── */
function FilterChip({
  children,
  active,
  onClick,
  severity,
}: {
  children: React.ReactNode;
  active: boolean;
  onClick: () => void;
  severity?: Severity;
}) {
  const base = "text-xs px-3 py-1.5 rounded-full border transition-colors whitespace-nowrap shrink-0";
  if (active) {
    const cls = severity ? severityClasses(severity) : null;
    return (
      <button
        onClick={onClick}
        className={`${base} font-semibold ${
          cls ? cls.btn : "bg-blue-600 text-white border-blue-600"
        }`}
      >
        {children}
      </button>
    );
  }
  return (
    <button
      onClick={onClick}
      className={`${base} bg-white text-gray-600 border-gray-200 hover:border-blue-400`}
    >
      {children}
    </button>
  );
}

/* ───────── 계약 행 ───────── */
function ContractRow({
  contract: c,
  holding,
  dday,
  severity,
  onEdit,
  onClose,
  onReopen,
  onDelete,
  onSms,
  onReopenAsProperty,
  onCloneSameComplex,
  onAddMemo,
}: {
  holding?: { count: number; label: string; others: string[]; lines: string[] };
  contract: Contract;
  dday: number;
  severity: Severity;
  onEdit: () => void;
  onClose: () => void;
  onReopen: () => void;
  onDelete: () => void;
  onSms: (target: ContactTarget) => void;
  onJumpCustomer?: () => void;        // 연결된 고객 점프
  onReopenAsProperty?: () => void;    // 매물로 되돌리기 (재모집)
  onCloneSameComplex?: () => void;    // 같은 단지 다른 호수 빠른 등록
  onAddMemo: (text: string) => Promise<void>;   // 메모 한 줄 추가
}) {
  const [memoOpen, setMemoOpen] = useState(false);
  const rosterUniqueNo = useRosterUniqueNo();
  const uniqueNo = c.uniqueNo || rosterUniqueNo(c.address, c.dong, c.ho);
  const cls = severityClasses(severity);
  const isClosed = c.status === "closed";

  return (
    <div className={`rounded-2xl border p-3 sm:p-4 ${isClosed ? "bg-gray-50/60 border-gray-200 opacity-70" : `bg-white ${cls.row.replace(/bg-\S+/, "")}`}`}>
      <div className="flex items-start gap-3">
        {/* D-day 배지 */}
        <div className="flex-shrink-0">
          <div className={`inline-flex flex-col items-center justify-center min-w-[64px] px-2 py-1.5 rounded-xl border ${cls.badge} text-center`}>
            <div className="text-[10px] font-medium leading-tight">{severityLabel(severity, dday)}</div>
            <div className="text-sm font-bold leading-tight">{dDayLabel(dday)}</div>
            {c.endDate && <div className="mt-0.5 whitespace-nowrap text-[10px] font-semibold leading-tight">{/^\d{4}-/.test(c.endDate) ? c.endDate.slice(2) : c.endDate}</div>}
          </div>
        </div>

        {/* 메인 정보 */}
        <div className="flex-1 min-w-0">
          {/* 1째줄: 주소(단지·동호) — 길면 끝만 ... (건의 #222) */}
          <div className="min-w-0 truncate text-[12px] font-semibold text-gray-900" title={c.address}>
            <AddressWithUnit text={[c.address, c.dong && !c.address.includes(`${c.dong}동`) ? `${c.dong}동` : "", c.ho && !c.address.includes(`${c.ho}호`) ? `${c.ho}호` : ""].filter(Boolean).join(" ")} />
          </div>
          {/* 2째줄: 안 바뀌는 정보(매물종류 · 전용·평수 · 타입 · 방향 · 방) */}
          <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 min-w-0">
            {c.propertyType && <span className="flex-shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-medium">{c.propertyType}</span>}
            {c.area && (
              <span className="flex-shrink-0 whitespace-nowrap text-[11px] text-gray-600">{(() => { const p = m2ToPyeong(c.area!); return p ? `전용 ${c.area}㎡ · ${p}평` : `전용 ${c.area}㎡`; })()}</span>
            )}
            {c.unitType && <span className="flex-shrink-0 whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-emerald-50 font-semibold text-emerald-700">{c.unitType}타입</span>}
            {c.direction && <span className="flex-shrink-0 whitespace-nowrap text-[11px] font-semibold text-gray-700">{c.direction}</span>}
            {c.rooms && <span className="flex-shrink-0 whitespace-nowrap text-[11px] text-gray-600">방{c.rooms}개</span>}
          </div>
          {(c.options || c.loan || uniqueNo) && (
            <div className="text-[11px] text-gray-500 mt-0.5 flex flex-wrap gap-x-2 min-w-0">
              {uniqueNo && <span className="whitespace-nowrap">고유번호 {uniqueNo}</span>}
              {c.options && <span className="text-gray-600 break-words min-w-0">🏠 옵션: {c.options}</span>}
              {c.loan && <span className="text-gray-600 break-words min-w-0">🏦 대출: {fmtLoanView(c.loan)}</span>}
            </div>
          )}
          {/* 3째줄: 자주 바뀌는 정보(거래종류 · 만기 · 보증금 · 월세 · 종료) */}
          <div className="text-xs text-gray-600 mt-1">
            <span className="whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-600 mr-1.5">{c.type}</span>
            {isClosed && <span className="whitespace-nowrap text-[11px] px-1.5 py-0.5 rounded bg-gray-200 text-gray-600 mr-1.5">종료</span>}
            {/* 만기일은 옆에 크게 표시되므로 카드 본문에서는 숨김 (건의 #222) */}
            보증금 <span className="font-medium text-gray-800">{c.deposit ? `${fmtNum(c.deposit)}만` : "—"}</span>
            {(c.type === "월세" || (c.type === "매매" && c.monthly)) && (
              <>
                <span className="mx-1.5 text-gray-300">·</span>
                월세 <span className="font-medium text-gray-800">{c.monthly ? `${fmtNum(c.monthly)}만` : "—"}</span>
              </>
            )}
          </div>

          {/* 연락처 */}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5">
            <ContactLine
              label="임대인"
              name={c.landlordName}
              carrier={c.landlordCarrier}
              phone={c.landlordPhone}
              onSms={() => onSms("landlord")}
              disabled={isClosed}
            />
            {(c.extraContacts ?? []).filter(x => x.phone).map((x, i) => (
              <ContactLine
                key={i}
                label={!x.relation || x.relation === "기타" ? "임대인" : x.relation}
                name={x.name}
                phone={x.phone}
                disabled={isClosed}
              />
            ))}
            <ContactLine
              label="임차인"
              name={c.tenantName}
              phone={c.tenantPhone}
              onSms={() => onSms("tenant")}
              disabled={isClosed}
            />
          </div>

          {holding && holding.others.length > 0 && (
            <div className="mt-2 flex flex-col items-start gap-1" title={holding.label}>{holding.lines.map((ln, i) => <span key={i} className="inline-block max-w-full break-keep rounded-sm bg-purple-100 text-purple-700 px-2 py-0.5 text-[11px] font-semibold">{i === 0 ? "보유 " : ""}{ln}</span>)}</div>
          )}

          {c.memo && (
            <div className="mt-2 text-[11px] text-gray-500 bg-gray-50 rounded px-2 py-1 border border-gray-100">
              <span className="flex gap-1"><span>💬</span><span className="flex-1 min-w-0"><MemoText memo={c.memo} collapsible /></span></span>
            </div>
          )}
        </div>
      </div>

      {memoOpen && (
        <div className="mt-3 pt-3 border-t border-gray-100">
          <QuickMemoBox onAdd={onAddMemo} onCancel={() => setMemoOpen(false)} />
        </div>
      )}

      {/* 액션 버튼 — 색 구분감 강화: 수정(회) / 같은단지(청록) / 고객(파) / 매물복귀(녹) / 종료(주황) / 삭제(빨) */}
      <div className="flex flex-wrap gap-1.5 mt-3 pt-3 border-t border-gray-100">
        <button
          onClick={onEdit}
          className="text-[11px] px-2.5 py-1 rounded-full border border-gray-300 bg-white text-gray-700 font-medium hover:bg-gray-50 transition-colors"
        >
          ✏️ 수정
        </button>
        <button
          onClick={() => setMemoOpen(v => !v)}
          className="text-[11px] px-2.5 py-1 rounded-full border border-yellow-300 bg-yellow-50 text-yellow-800 font-semibold hover:bg-yellow-100 transition-colors whitespace-nowrap"
        >
          📝 메모 추가
        </button>
        {!isClosed && onCloneSameComplex && (
          <button
            onClick={onCloneSameComplex}
            title="이 계약을 그대로 복사해서 새로 등록"
            className="text-[11px] px-2.5 py-1 rounded-full border border-teal-300 bg-teal-50 text-teal-700 font-semibold hover:bg-teal-100 transition-colors"
          >
            📋 매물복사
          </button>
        )}
        {onReopenAsProperty && !isClosed && (
          <button
            onClick={onReopenAsProperty}
            title="재모집 — 매물 관리로 되돌립니다 (계약 정보는 이력 보존)"
            className="text-[11px] px-2.5 py-1 rounded-full border border-emerald-300 bg-emerald-50 text-emerald-700 font-semibold hover:bg-emerald-100 transition-colors"
          >
            🔄 매물로 되돌리기
          </button>
        )}
        {isClosed ? (
          <button
            onClick={onReopen}
            className="text-[11px] px-2.5 py-1 rounded-full border border-purple-300 bg-purple-50 text-purple-700 font-semibold hover:bg-purple-100 transition-colors"
          >
            ↩️ 진행중으로 복구
          </button>
        ) : (
          <button
            onClick={onClose}
            className="text-[11px] px-2.5 py-1 rounded-full border border-orange-300 bg-orange-50 text-orange-700 font-semibold hover:bg-orange-100 transition-colors"
          >
            ⏹️ 종료
          </button>
        )}
        <button
          onClick={onDelete}
          className="text-[11px] px-2.5 py-1 rounded-full border border-red-300 bg-red-50 text-red-700 font-semibold hover:bg-red-100 transition-colors ml-auto"
        >
          🗑️ 삭제
        </button>
      </div>
    </div>
  );
}

/* ───────── 연락처 줄 ───────── */
function ContactLine({
  label,
  name,
  carrier,
  phone,
  onSms,
  disabled,
}: {
  label: string;
  name: string;
  carrier?: string;
  phone: string;
  onSms?: () => void;
  disabled?: boolean;
}) {
  const hasPhone = !!phone.replace(/\D/g, "");
  return (
    <div className="flex items-center gap-1.5 text-xs whitespace-nowrap">
      <span className="text-gray-500 flex-shrink-0">{label}</span>
      <span className="text-gray-800 truncate max-w-[6rem]">{name || "—"}</span>
      {hasPhone && (
        <>
          <span className="text-gray-700 whitespace-nowrap">{formatPhone(phone)}</span>
          {carrier && <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-500 border border-gray-200 whitespace-nowrap">{carrier}</span>}
          <a
            href={telUrl(phone)}
            className="inline-flex items-center justify-center w-8 h-6 mx-1 rounded bg-sky-100 text-gray-700 whitespace-nowrap"
            aria-disabled={disabled}
           aria-label="통화" title="통화"><span className="material-symbols-outlined thin-icon text-[16px]">call</span></a>
          {onSms && <button
            onClick={onSms}
            disabled={disabled || !hasPhone}
            className="inline-flex items-center justify-center w-8 h-6 mx-1 rounded bg-sky-100 text-gray-700 whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed"
           aria-label="문자" title="문자"><span className="material-symbols-outlined thin-icon text-[16px]">chat</span></button>}
        </>
      )}
    </div>
  );
}

/* ───────── 빈 상태 ───────── */
function EmptyState({ isFirstUse, onAdd }: { isFirstUse: boolean; onAdd: () => void }) {
  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-8 text-center">
      <div className="text-5xl mb-3">{isFirstUse ? "👋" : "🔍"}</div>
      <div className="text-base font-semibold text-gray-900 mb-1">
        {isFirstUse ? "아직 등록된 계약이 없습니다" : "조건에 맞는 계약이 없습니다"}
      </div>
      <div className="text-xs text-gray-500 mb-4">
        {isFirstUse
          ? "새 계약을 추가하면 만기일 기준으로 자동 분류됩니다"
          : "필터를 바꾸거나 검색어를 지워보세요"}
      </div>
      {isFirstUse && (
        <button
          onClick={onAdd}
          className="text-sm px-4 py-2 rounded-full border-2 border-blue-500 bg-blue-50 text-blue-700 font-semibold hover:bg-blue-100 transition-colors"
        >
          + 첫 계약 추가
        </button>
      )}
    </div>
  );
}

/* ───────── 재계약(연장) 모달 ───────── */
function RenewModal({ contract, onClose, onSave }: {
  contract: Contract;
  onClose: () => void;
  onSave: (term: RenewTerm) => void | Promise<void>;
}) {
  const today = kstDateStr();
  const plus2y = (() => { const d = new Date(); d.setFullYear(d.getFullYear() + 2); return localDateStr(d); })();
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(plus2y);
  const [deposit, setDeposit] = useState(contract.deposit || "");
  const [monthly, setMonthly] = useState(contract.monthly || "");
  const [commission, setCommission] = useState("");
  const [saving, setSaving] = useState(false);
  const isWolse = contract.type === "월세";
  const where = [contract.address, contract.dong && `${contract.dong}동`, contract.ho && `${contract.ho}호`].filter(Boolean).join(" ");
  const onlyDigits = (v: string) => v.replace(/[^\d]/g, "");
  const fmt = (s: string) => { const n = parseInt(s.replace(/[^\d]/g, ""), 10); return isNaN(n) ? "" : n.toLocaleString(); };

  const save = async () => {
    if (!startDate || !endDate) { alert("재계약일과 새 만기일을 입력해주세요."); return; }
    if (endDate <= startDate) { alert("새 만기일은 재계약일보다 뒤여야 합니다."); return; }
    setSaving(true);
    try { await onSave({ startDate, endDate, deposit, monthly: isWolse ? monthly : "", commission }); }
    catch (e) { alert("재계약 처리 중 오류: " + (e instanceof Error ? e.message : String(e))); }
    finally { setSaving(false); }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white dark:bg-slate-900 w-full sm:max-w-md rounded-t-2xl sm:rounded-xl shadow-2xl max-h-[calc(100dvh-3rem)] sm:max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="sticky top-0 bg-white dark:bg-slate-900 px-5 py-4 border-b border-gray-100 dark:border-slate-700 flex items-center justify-between z-10">
          <div>
            <h3 className="font-bold text-gray-900 dark:text-gray-100 flex items-center gap-1.5">
              <span className="material-symbols-outlined text-emerald-600">autorenew</span> 재계약(연장)
            </h3>
            <p className="text-[11px] text-gray-500 mt-0.5 truncate max-w-[280px]">{where} · {contract.tenantName || "임차인"}</p>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full flex items-center justify-center text-gray-400 hover:bg-gray-100 dark:hover:bg-slate-800">
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <div className="p-5 space-y-3">
          <div className="rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-100 dark:border-emerald-900/40 px-3 py-2 text-[11px] text-emerald-700 dark:text-emerald-300 leading-relaxed">
            같은 임차인과 새 기간으로 연장합니다. 이전 기간은 이력으로 보존되고, 재계약 수수료는 이 시점의 새 매출로 잡힙니다.
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">재계약일 <span className="text-red-500">*</span></label>
              <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)}
                className="w-full border border-gray-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-emerald-500" />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">새 만기일 <span className="text-red-500">*</span></label>
              <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)}
                className="w-full border border-gray-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-emerald-500" />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">{isWolse ? "보증금" : "보증금/전세금"} (만원)</label>
              <input type="text" inputMode="numeric" value={deposit} onChange={e => setDeposit(onlyDigits(e.target.value))} placeholder="변동 없으면 그대로"
                className="w-full border border-gray-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-emerald-500" />
              {fmt(deposit) && <div className="mt-1 text-[10px] text-gray-500">{fmt(deposit)}만원</div>}
            </div>
            {isWolse && (
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">월세 (만원)</label>
                <input type="text" inputMode="numeric" value={monthly} onChange={e => setMonthly(onlyDigits(e.target.value))}
                  className="w-full border border-gray-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-emerald-500" />
              </div>
            )}
          </div>

          <div>
            <label className="block text-sm font-medium text-emerald-700 dark:text-emerald-400 mb-1">재계약 중개 수수료 (만원)</label>
            <input type="text" inputMode="numeric" value={commission} onChange={e => setCommission(onlyDigits(e.target.value))} placeholder="매출에 잡을 수수료 (없으면 비워두기)"
              className="w-full border border-gray-200 dark:border-slate-700 rounded-xl px-3 py-2.5 text-sm bg-gray-50 dark:bg-slate-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-emerald-500" />
            {fmt(commission) && <div className="mt-1 text-[10px] text-emerald-600">{fmt(commission)}만원 · {startDate.slice(0, 7)} 매출로 집계</div>}
          </div>
        </div>

        <div className="sticky bottom-0 bg-white dark:bg-slate-900 px-5 py-4 border-t border-gray-100 dark:border-slate-700 flex gap-2">
          <button onClick={onClose} className="flex-1 py-2.5 rounded-xl border border-gray-300 dark:border-slate-600 text-gray-600 dark:text-gray-300 font-semibold text-sm">취소</button>
          <button onClick={save} disabled={saving} className="flex-1 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm disabled:opacity-50">
            {saving ? "처리 중…" : "재계약 완료"}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ───────── 추가·수정 모달 ───────── */
function EditModal({
  contract,
  onClose,
  onSave,
}: {
  contract: Contract;
  onClose: () => void;
  onSave: (c: Contract) => Promise<void> | void;
}) {
  const [form, setForm] = useState<Contract>(() => {
    // 동/호가 별도 필드에 없고 주소에만 있는 레거시 데이터 — 진입 시 자동 추출
    if (!contract.dong && !contract.ho && contract.address) {
      const dongMatch = contract.address.match(/(\d+(?:[-.,·~]\d+)*)동/);
      const hoMatch   = contract.address.match(/(\d+(?:[-.,·~]\d+)*)호/);
      return {
        ...contract,
        dong: dongMatch?.[1] || "",
        ho:   hoMatch?.[1]   || "",
      };
    }
    return contract;
  });
  // 빈 계약(emptyContract)으로 생성된 항목은 createdAt이 0에 가까운 최근 시점이지만
  // 사실상 "기존 데이터에 같은 id가 있는지"는 부모가 알고 있으므로,
  // 단순히 contract.address 같은 필드가 비어있으면 신규로 간주
  const isNew = !contract.address;

  const setField = <K extends keyof Contract>(k: K, v: Contract[K]) =>
    setForm(p => ({ ...p, [k]: v }));

  const handleStartDate = (v: string) => {
    setForm(p => {
      const next = { ...p, startDate: v };
      if (!p.endDate && v) next.endDate = defaultEndDate(v, p.type === "전세" ? 2 : 1);
      return next;
    });
  };

  const handleType = (t: ContractType) => {
    setForm(p => {
      const next = { ...p, type: t };
      // 전세로 변경 시 월세 비움
      if (t === "전세") next.monthly = "";
      // 시작일 있고 만기일 비어있으면 자동
      if (p.startDate && !p.endDate) next.endDate = defaultEndDate(p.startDate, t === "전세" ? 2 : 1);
      return next;
    });
  };

  // 고객명단(엑셀)에 같은 단지·동·호수가 있으면 비어 있는 타입·전용면적·향·방수를 자동으로 채움 (같은 호실은 한 번만)
  // 고유번호도 칸이 비어 있으면 고객명단에서 찾아 자동으로 채움
  const rosterUniqueNoForm = useRosterUniqueNo();
  useEffect(() => {
    if (form.uniqueNo) return;
    const found = rosterUniqueNoForm(form.address, form.dong, form.ho);
    if (found) setForm(p => (p.uniqueNo ? p : { ...p, uniqueNo: found }));
  }, [form.address, form.dong, form.ho, form.uniqueNo, rosterUniqueNoForm]);
  const rosterInfo = useRosterUnitInfo();
  const filledKey = useRef("");
  useEffect(() => {
    const info = rosterInfo(form.address, form.dong, form.ho);
    const key = `${form.address}|${form.dong}|${form.ho}`;
    if (!info || filledKey.current === key) return;
    filledKey.current = key;
    setForm(p => ({
      ...p,
      unitType: p.unitType || info.unitType,
      area: p.area || info.area,
      direction: p.direction || info.direction,
      rooms: p.rooms || info.rooms,
      // 임대인·임차인은 새 계약일 때만 채움 — 기존 계약에서 일부러 지운 값이 되살아나지 않게 (건의 #221)
      ...(isNew ? {
        landlordName: p.landlordName || info.ownerName,
        landlordPhone: p.landlordPhone || info.ownerPhone,
        tenantName: p.tenantName || info.tenantName,
        tenantPhone: p.tenantPhone || info.tenantPhone,
      } : {}),
    }));
  }, [form.address, form.dong, form.ho, rosterInfo]);

  const { user: modalUser } = useAuth();
  const [showSaved, setShowSaved] = useState(true);
  // 내 단지 목록 (매물 등록과 같은 목록 — 유형별로 따로 저장)
  const [myComplexes, setMyComplexes] = useState<MyComplex[]>([]);
  useEffect(() => {
    if (!modalUser?.agencyId) return;
    return subscribeMyComplexes(modalUser.agencyId, setMyComplexes);
  }, [modalUser?.agencyId]);
  const typedName = form.address.trim();
  const curType = form.propertyType || "";
  const alreadyMine = myComplexes.some(c => c.propertyType === curType && c.name === typedName);
  const saveMine = async () => {
    if (!typedName) return;
    if (!curType) { alert("위에서 매물 유형(아파트·오피스텔 등)을 먼저 눌러 선택해 주세요."); return; }
    if (!modalUser?.agencyId) { alert("사무실 정보를 불러오는 중이에요. 잠시 후 다시 눌러주세요."); return; }
    try { await addMyComplex(modalUser.agencyId, { name: typedName, propertyType: curType }); setShowSaved(true); }
    catch { alert("단지 저장 중 오류가 났어요. 다시 해주세요."); }
  };
  const removeMine = async (c: MyComplex) => {
    if (!modalUser?.agencyId) return;
    if (!confirm(`'${c.name}'을(를) 내 단지 목록에서 뺄까요?\n(등록된 계약은 그대로예요)`)) return;
    try { await removeMyComplex(modalUser.agencyId, c); }
    catch { alert("삭제 중 오류가 났어요. 다시 해주세요."); }
  };
  const savedMatches = (() => {
    const q = typedName.replace(/\s+/g, "").toLowerCase();
    return myComplexes
      .filter(c => !curType || c.propertyType === curType)
      .filter(c => !q || alreadyMine || c.name.replace(/\s+/g, "").toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name, "ko"))
      .slice(0, 60);
  })();

  const [saving, setSaving] = useState(false);

  const handleAddressChange = (val: string) => setField("address", val);

  const save = async () => {
    if (!form.address.trim()) {
      alert("주소를 입력해주세요");
      return;
    }
    if (!form.endDate) {
      alert("만기일을 입력해주세요");
      return;
    }
    if (isNew && !myComplexes.some(c => c.name === typedName)) {
      if (!confirm(`⚠️ '${typedName}'은(는) 내 단지 목록에 저장된 단지가 아니에요.\n\n그래도 등록할까요?`)) return;
    }
    // 동/호가 주소에 안 들어있으면 자동 합산 — "단지명 101동 1902호" 형태로 저장
    // 수정 전 동·호가 주소에 들어 있으면 먼저 걷어내서, 바꾼 동·호가 목록에 그대로 반영되게 함 (건의 #206)
    const origDong = contract.dong || contract.address.match(/(\d+(?:[-.,·~]\d+)*)동/)?.[1] || "";
    const origHo = contract.ho || contract.address.match(/(\d+(?:[-.,·~]\d+)*)호/)?.[1] || "";
    let mergedAddress = form.address.trim();
    if (!isNew && ((form.dong || "") !== origDong || (form.ho || "") !== origHo)) {
      if (origDong) mergedAddress = mergedAddress.replace(` ${origDong}동`, "").replace(`${origDong}동`, "");
      if (origHo) mergedAddress = mergedAddress.replace(` ${origHo}호`, "").replace(`${origHo}호`, "");
    }
    const dongStr = form.dong ? `${form.dong}동` : "";
    const hoStr = form.ho ? `${form.ho}호` : "";
    if (dongStr && !mergedAddress.includes(dongStr)) mergedAddress += " " + dongStr;
    if (hoStr && !mergedAddress.includes(hoStr))   mergedAddress += " " + hoStr;
    mergedAddress = mergedAddress.replace(/\s+/g, " ").trim();
    setSaving(true);
    try {
      await onSave({ ...form, address: mergedAddress, id: form.id || uid() });
    } catch (e) {
      console.error("계약 저장 오류:", e);
      alert("저장 중 오류가 발생했습니다. 인터넷 연결을 확인하고 다시 시도해주세요.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose} title={isNew ? "계약 추가" : "계약 수정"}>
      <div className="space-y-3">
        {/* 매물 유형 — 내 매물 등록과 동일 */}
        <Field label="매물 유형">
          <div className="grid grid-cols-4 gap-1.5">
            {CONTRACT_PROPERTY_TYPES.map(t => (
              <button
                key={t}
                type="button"
                onClick={() => setField("propertyType", t)}
                className={`py-2 rounded-xl text-[11px] font-medium border transition-colors ${
                  form.propertyType === t
                    ? "bg-blue-600 text-white border-blue-600"
                    : "bg-gray-50 text-gray-600 border-gray-200 hover:border-blue-400"
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </Field>

        {/* 같은 단지 빠른 등록 안내 (신규 등록 시만) */}
        {isNew && (
          <div className="rounded-xl bg-teal-50 border border-teal-200 p-2.5 text-[11px] text-teal-700 leading-relaxed">
            💡 <strong>같은 단지에 여러 호수</strong>가 있으신가요?<br />
            먼저 한 건 등록 후, 그 만기 카드의 <strong>📋 매물복사</strong> 버튼을 누르면<br />
            내용이 그대로 복사되어 다른 부분(동/호수 등)만 고치면 됩니다.
          </div>
        )}

        <div className="border-2 border-sky-400 rounded-2xl p-2.5 bg-sky-50/60 space-y-2 [&_input]:!py-1.5 [&_select]:!py-1.5 [&_input]:!text-xs [&_select]:!text-xs [&_label]:!text-xs [&_label]:!mb-0.5">
          <div className="text-xs font-semibold text-sky-700">📌 1. 매물정보</div>
        <Field label="주소" required>
          <div className="relative">
            <input
              value={form.address}
              onChange={e => { handleAddressChange(e.target.value); setShowSaved(true); }}
              onFocus={() => setShowSaved(true)}
              placeholder="단지명 입력 (예: 힐스테이트 미사역)"
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
              autoComplete="off"
            />
          </div>
          {/* 단지명 아래 안내 문구·"내 단지 목록에 저장" 버튼은 화면에서 숨김 (건의 #195) */}
          {showSaved && savedMatches.length > 0 && (
            <div className="mt-2 rounded-xl border border-teal-200 bg-teal-50/60 p-2">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[11px] font-semibold text-teal-700">📌 내 {curType || "단지"} 목록 (눌러서 선택)</span>
                <button type="button" onClick={() => setShowSaved(false)} className="text-[11px] text-gray-400 whitespace-nowrap">닫기</button>
              </div>
              {showSaved && (
                <div className="flex flex-col gap-1 max-h-56 overflow-y-auto">
                  {savedMatches.map(c => (
                    <span key={`${c.propertyType}|${c.name}`} className="flex w-full items-center rounded-lg bg-white border border-teal-200 text-xs text-gray-800">
                      <button type="button"
                        onClick={() => { setForm(p => ({ ...p, address: c.name, propertyType: (c.propertyType || p.propertyType) as Contract["propertyType"] })); setShowSaved(false); }}
                        className="min-w-0 flex-1 truncate whitespace-nowrap text-left px-2.5 py-1.5 hover:bg-teal-100 rounded-lg">
                        {!curType && c.propertyType && <span className="text-gray-400 mr-1">[{c.propertyType}]</span>}{c.name}
                      </button>
                      <button type="button" onClick={() => removeMine(c)} aria-label="목록에서 빼기"
                        className="px-2 py-1.5 text-gray-400 hover:text-red-500 whitespace-nowrap">✕</button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
        </Field>

        {/* 동/호수 — 별도 필드로 분리 (매물 관리와 동일) */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="동 번호">
            <input
              type="text"
              value={form.dong || ""}
              onChange={e => setField("dong", e.target.value)}
              placeholder="101"
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm text-[15px] font-bold bg-sky-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </Field>
          <Field label="호수">
            <input
              type="text"
              value={form.ho || ""}
              onChange={e => setField("ho", e.target.value)}
              placeholder="1902"
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm text-[15px] font-bold bg-sky-100 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </Field>
        </div>

        {/* 면적 / 평면도 타입 — 내 매물 등록과 동일 */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="전용면적 (㎡)">
            <input
              type="text"
              inputMode={form.propertyType === "오피스텔" ? "text" : "decimal"}
              value={form.area || ""}
              onBlur={() => {
                // 오피스텔: 숫자 4자리만 쓰면 2자리 뒤에 소수점 자동 (2345 → 23.45)
                if (form.propertyType === "오피스텔" && /^\d{4}$/.test(form.area || "")) setField("area", `${form.area!.slice(0, 2)}.${form.area!.slice(2)}`);
              }}
              onChange={e => setField("area", e.target.value.replace(/[^\d.]/g, ""))}
              placeholder="84"
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            {m2ToPyeong(form.area || "") && <div className="mt-1 text-[10px] text-gray-500">≈ {m2ToPyeong(form.area || "")}평</div>}
          </Field>
          <Field label="평면도 타입">
            <input
              type="text"
              value={form.unitType || ""}
              onChange={e => setField("unitType", e.target.value)}
              placeholder="예: 84A, C-3타입"
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </Field>
        </div>

        <Field label="고유번호 (선택)">
          <input
            value={form.uniqueNo || ""}
            onChange={e => setField("uniqueNo", e.target.value)}
            placeholder="예: 1234-5678-901234"
            className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </Field>

        {/* 방향 / 방수 — 내 매물 등록과 동일 */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="방향">
            <select
              value={form.direction || ""}
              onChange={e => setField("direction", e.target.value)}
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="">선택</option>
              {CONTRACT_DIRECTIONS.map(d => <option key={d} value={d}>{d.replace(/향$/, "")}</option>)}
            </select>
          </Field>
          <Field label="방수">
            <input
              type="text"
              inputMode="decimal"
              value={form.rooms || ""}
              onChange={e => setField("rooms", e.target.value.replace(/[^\d.]/g, "").replace(/^(\d*\.?\d*).*$/, "$1"))}
              placeholder="3 (1.5룸은 1.5)"
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </Field>
        </div>

        </div>

        <div className="border-2 border-gray-400 rounded-2xl p-3 bg-gray-50/60 space-y-3">
          <div className="text-xs font-semibold text-gray-700">💰 2. 임대인</div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="보증금 (만원)">
            <input
              type="text"
              inputMode="numeric"
              value={form.deposit}
              onChange={e => setField("deposit", e.target.value.replace(/\D/g, ""))}
              placeholder="29600"
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </Field>
          {form.type === "월세" && (
            <Field label="월세 (만원)">
              <input
                type="text"
                inputMode="numeric"
                value={form.monthly}
                onChange={e => setField("monthly", e.target.value.replace(/\D/g, ""))}
                placeholder="25"
                className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </Field>
          )}
        </div>

        {/* 임대인 먼저 (집주인) → 임차인 (세입자) — 한국 부동산 관행 */}
        <div className="grid grid-cols-2 gap-3">
          <Field label="임대인 이름">
            <input
              value={form.landlordName}
              onChange={e => setField("landlordName", e.target.value)}
              placeholder="박영희"
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </Field>
          <Field label="임대인 연락처">
            <input
              type="tel"
              value={form.landlordPhone}
              onChange={e => setField("landlordPhone", e.target.value)}
              placeholder="010-0000-0000"
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </Field>
        </div>

        <Field label="임대인 통신사 (선택)">
          <div className="grid grid-cols-4 gap-1.5">
            {CARRIERS.map(cr => {
              const cur = form.landlordCarrier || "";
              const { base, mvno } = parseCarrier(cur);
              const on = cr === "알뜰폰" ? mvno : base === cr;
              return (
                <button key={cr} type="button"
                  onClick={() => setField("landlordCarrier", cr === "알뜰폰" ? joinCarrier(base, !mvno) : joinCarrier(base === cr ? "" : cr, mvno))}
                  className={`py-2 rounded-xl text-xs font-medium border transition-colors whitespace-nowrap ${on ? "bg-[var(--brand-blue)] text-white border-[var(--brand-blue)]" : "bg-gray-50 text-gray-600 border-gray-200 hover:border-blue-300"}`}>
                  {cr}
                </button>
              );
            })}
          </div>
        </Field>

        <Field label="임대인 대출 (선택)">
          <input
            value={form.loan || ""}
            onChange={e => setField("loan", fmtLoanInput(e.target.value))}
            placeholder="예: 20,000 (만원 단위) / 국민은행 2억 / 대출 없음"
            className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </Field>

        <Field label="임대인 추가 연락처 (배우자 등)">
          <div className="space-y-2">
            {(form.extraContacts ?? []).map((x, i) => {
              const upd = (patch: Partial<{ relation: string; name: string; phone: string }>) =>
                setField("extraContacts", (form.extraContacts ?? []).map((y, j) => (j === i ? { ...y, ...patch } : y)));
              return (
                <div key={i} className="flex items-center gap-1.5">
                  <input value={x.name} onChange={e => upd({ name: e.target.value })} placeholder="이름"
                    className="w-28 flex-shrink-0 border border-gray-200 rounded-xl px-2 py-2.5 text-sm bg-gray-50" />
                  <input type="tel" value={x.phone} onChange={e => upd({ phone: e.target.value })} placeholder="010-0000-0000"
                    className="min-w-0 flex-1 border border-gray-200 rounded-xl px-2 py-2.5 text-sm bg-gray-50" />
                  <button type="button" onClick={() => setField("extraContacts", (form.extraContacts ?? []).filter((_, j) => j !== i))}
                    className="flex-shrink-0 text-gray-400 px-1 whitespace-nowrap" aria-label="삭제">✕</button>
                </div>
              );
            })}
            <button type="button" onClick={() => setField("extraContacts", [...(form.extraContacts ?? []), { relation: "임대인", name: "", phone: "" }])}
              className="text-xs font-semibold text-blue-600 whitespace-nowrap">+ 추가</button>
          </div>
        </Field>

        </div>

        <div className="border-2 border-orange-400 rounded-2xl p-3 bg-orange-50/40 space-y-3">
          <div className="text-xs font-semibold text-orange-700">🏠 3. 임차인</div>
        <Field label="계약 종류">
          <div className="grid grid-cols-2 gap-1.5">
            {(["전세", "월세"] as ContractType[]).map(t => (
              <button
                key={t}
                onClick={() => handleType(t)}
                className={`py-2 rounded-xl text-xs font-medium border transition-colors ${
                  form.type === t
                    ? "bg-blue-600 text-white border-blue-600"
                    : "bg-gray-50 text-gray-600 border-gray-200 hover:border-blue-400"
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="계약 시작일">
            <KoreanDatePicker value={form.startDate} onChange={handleStartDate} accent="blue" />
          </Field>
          <Field label="만기일" required>
            <KoreanDatePicker value={form.endDate} onChange={v => setField("endDate", v)} accent="blue" />
          </Field>
        </div>

        {/* 만기일 빠른 수정 버튼 (건의 #145) */}
        <div className="hidden flex-wrap items-center gap-1.5 -mt-1">
          <span className="whitespace-nowrap text-[11px] text-gray-500">빠른 입력</span>
          {form.startDate && [1, 2].map(y => (
            <button
              key={`s${y}`}
              type="button"
              onClick={() => setField("endDate", defaultEndDate(form.startDate, y))}
              className="whitespace-nowrap text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 border border-blue-200"
            >
              시작일+{y}년
            </button>
          ))}
          {form.endDate && ([[0.5, "+6개월"], [1, "+1년"], [2, "+2년"]] as const).map(([y, label]) => (
            <button
              key={`e${y}`}
              type="button"
              onClick={() => {
                const d = new Date(form.endDate);
                if (isNaN(d.getTime())) return;
                if (y === 0.5) d.setMonth(d.getMonth() + 6); else d.setFullYear(d.getFullYear() + y);
                setField("endDate", localDateStr(d));
              }}
              className="whitespace-nowrap text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200"
            >
              만기일{label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="임차인 이름">
            <input
              value={form.tenantName}
              onChange={e => setField("tenantName", e.target.value)}
              placeholder="김철수"
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </Field>
          <Field label="임차인 연락처">
            <input
              type="tel"
              value={form.tenantPhone}
              onChange={e => setField("tenantPhone", e.target.value)}
              placeholder="010-0000-0000"
              className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </Field>
        </div>



        </div>

        <Field label="옵션 (선택)">
          <input
            value={form.options || ""}
            onChange={e => setField("options", e.target.value)}
            placeholder="예: 에어컨, 냉장고, 세탁기 / 풀옵션"
            className="w-full border border-gray-200 rounded-xl px-3 py-2.5 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <div className="flex flex-wrap gap-1.5 mt-2">
            {OPTION_PRESETS.map(o => {
              const on = hasOption(form.options || "", o);
              return (
                <button key={o} type="button" onClick={() => setField("options", toggleOption(form.options || "", o))}
                  className={`whitespace-nowrap px-2.5 py-1 rounded-full text-[11px] font-medium border transition-colors ${on ? "bg-blue-600 text-white border-blue-600" : "bg-gray-50 text-gray-600 border-gray-200 hover:border-blue-300"}`}>
                  {on ? "✓ " : "+ "}{o}
                </button>
              );
            })}
          </div>
        </Field>

        <Field label="메모 (선택 · 엔터 = 다음 줄 + 오늘 날짜 자동)">
          <DatedMemo
            value={form.memo}
            onChange={v => setField("memo", v)}
            placeholder="기억해야 할 특이사항"
            rows={3}
            className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 resize-y"
          />
        </Field>

        <div className="flex gap-2 pt-2">
          <button
            onClick={onClose}
            className="flex-1 py-2.5 rounded-xl border border-gray-200 text-gray-600 text-sm hover:bg-gray-50 transition-colors"
          >
            취소
          </button>
          <button
            onClick={save}
            disabled={saving}
            className="flex-1 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 disabled:opacity-60 transition-colors"
          >
            {saving ? "저장 중…" : "저장"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/* ───────── 문자 모달 ───────── */
function SmsModal({
  contract,
  target,
  onClose,
  onSent,
}: {
  contract: Contract;
  target: ContactTarget;
  onClose: () => void;
  onSent?: (note: string) => void | Promise<void>;
}) {
  const [stage, setStage] = useState<NotifyStage>("4m");
  const [text, setText] = useState(() => buildSmsTemplate(contract, target, "4m"));
  const [savedMsg, setSavedMsg] = useState(false);
  const [copied, setCopied] = useState(false);

  const changeStage = (s: NotifyStage) => {
    setStage(s);
    setText(buildSmsTemplate(contract, target, s));
  };

  const phone = target === "tenant" ? contract.tenantPhone : contract.landlordPhone;
  const name = target === "tenant" ? contract.tenantName : contract.landlordName;
  const targetLabel = target === "tenant" ? "임차인" : "임대인";

  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Modal onClose={onClose} title="문자 보내기">
      <div className="space-y-3">
        <div className="bg-blue-50 border border-blue-100 rounded-xl px-3 py-2 text-xs text-gray-700">
          <div><span className="text-gray-500">받는 사람:</span> <span className="font-semibold">{targetLabel} {name || "—"}</span></div>
          <div><span className="text-gray-500">번호:</span> {formatPhone(phone) || "—"}</div>
          <div><span className="text-gray-500">매물:</span> {contract.address}</div>
        </div>

        <Field label="시점">
          <div className="grid grid-cols-3 gap-1.5">
            {(["4m", "3m", "2m"] as NotifyStage[]).map(s => (
              <button
                key={s}
                onClick={() => changeStage(s)}
                className={`py-2 rounded-xl text-xs font-medium border transition-colors ${
                  stage === s
                    ? "bg-blue-600 text-white border-blue-600"
                    : "bg-gray-50 text-gray-600 border-gray-200 hover:border-blue-400"
                }`}
              >
                {s === "4m" ? "4개월 전" : s === "3m" ? "3개월 전" : "2개월 전"}
              </button>
            ))}
          </div>
        </Field>

        <Field label="미리보기 (수정 가능)">
          <textarea
            value={text}
            onChange={e => setText(e.target.value)}
            rows={6}
            className="w-full border border-gray-200 rounded-xl px-3 py-2 text-sm bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 leading-relaxed"
          />
        </Field>

        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              // 현재 텍스트에서 주소·만기일을 플레이스홀더로 바꿔 저장
              const full = fullAddress(contract);
              const tpl = text
                .replace(new RegExp(full.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), "{물건}")
                .replace(new RegExp(contract.address.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), "{주소}")
                .replace(new RegExp(contract.endDate.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), "{만기일}");
              saveCustomSmsTemplate(stage, target, tpl);
              setSavedMsg(true);
              setTimeout(() => setSavedMsg(false), 2000);
            }}
            className="text-[11px] px-3 py-1.5 rounded-full border border-gray-200 text-gray-600 hover:border-blue-400 hover:text-blue-600 transition-colors"
          >
            {savedMsg ? "✓ 저장됨" : "💾 이 문구를 기본값으로 저장"}
          </button>
          <span className="text-[10px] text-gray-400">({target === "tenant" ? "임차인" : "임대인"} {stage === "4m" ? "4개월" : stage === "3m" ? "3개월" : "2개월"} 전 기본값)</span>
        </div>
        <p className="text-[11px] text-gray-400 leading-relaxed">
          💡 폰에서 [문자 보내기] 클릭 시 문자앱이 열립니다 (번호·문구 자동 입력) — 최종 확인 후 직접 전송하세요.
        </p>

        <div className="flex gap-2 pt-1">
          <button
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl border border-gray-200 text-gray-600 text-sm hover:bg-gray-50 transition-colors"
          >
            닫기
          </button>
          <button
            onClick={copy}
            className="flex-1 py-2.5 rounded-xl border border-gray-200 text-gray-700 text-sm font-medium hover:bg-gray-50 transition-colors"
          >
            {copied ? "✓ 복사됨" : "복사"}
          </button>
          <a
            href={smsUrl(phone, text)}
            onClick={() => {
              // 문자 보내기를 누르면 '날짜-N개월 만기 문자전송'을 메모에 자동 기록
              const [, mm, dd] = localDateStr().split("-");
              const label = stage === "4m" ? "4개월" : stage === "3m" ? "3개월" : "2개월";
              const who = target === "tenant" ? "임차인" : "임대인";
              void onSent?.(`${Number(mm)}/${Number(dd)}-${label} 만기 문자전송(${who})`);
            }}
            className="flex-1 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 transition-colors text-center"
          >
            문자 보내기
          </a>
        </div>
      </div>
    </Modal>
  );
}

/* ───────── 공통 모달 ───────── */
function Modal({ children, onClose, title }: { children: React.ReactNode; onClose: () => void; title: string }) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [onClose]);

  // 글자를 끌어서 선택하다 손가락/마우스가 창 밖에서 떼어져도 창이 닫히지 않게 — 바깥을 "눌러서 시작한" 경우만 닫음
  const downOnBackdrop = useRef(false);
  return (
    <div
      className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4"
      onPointerDown={e => { downOnBackdrop.current = e.target === e.currentTarget; }}
      onClick={e => {
        const selecting = (window.getSelection()?.toString() ?? "").length > 0; // 글자 블록을 잡은 상태에서는 닫지 않음
        const ok = e.target === e.currentTarget && downOnBackdrop.current && !selecting;
        downOnBackdrop.current = false;
        if (ok) onClose();
      }}
    >
      <div
        className="bg-white rounded-t-2xl sm:rounded-xl w-full sm:max-w-md max-h-[calc(100dvh-5rem)] sm:max-h-[90vh] overflow-y-auto shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <div className="sticky top-0 bg-white border-b border-gray-100 px-5 py-3 flex items-center justify-between rounded-t-2xl">
          <h2 className="text-base font-semibold text-gray-900">{title}</h2>
          <button
            onClick={onClose}
            className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-gray-100 text-gray-500 text-lg leading-none"
            aria-label="닫기"
          >
            ✕
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

/* ───────── 문자 문구 설정 모달 ───────── */
function SmsTemplateSettingsModal({ onClose }: { onClose: () => void }) {
  const STAGES: NotifyStage[] = ["4m", "3m", "2m"];
  const STAGE_LABELS: Record<NotifyStage, string> = { "4m": "4개월 전", "3m": "3개월 전", "2m": "2개월 전" };
  const TARGETS: ContactTarget[] = ["tenant", "landlord"];
  const TARGET_LABELS: Record<ContactTarget, string> = { tenant: "임차인", landlord: "임대인" };

  const [templates, setTemplates] = useState<Record<string, string>>(() => {
    const saved = loadCustomSmsTemplates();
    const merged: Record<string, string> = {};
    for (const s of STAGES) {
      for (const t of TARGETS) {
        const key = `${s}_${t}`;
        merged[key] = (saved[key] && saved[key].trim() ? saved[key] : DEFAULT_SMS_TEMPLATES[key]) ?? "";
      }
    }
    return merged;
  });
  const [saved, setSaved] = useState(false);

  const handleSave = () => {
    for (const s of STAGES) {
      for (const t of TARGETS) {
        const key = `${s}_${t}`;
        saveCustomSmsTemplate(s, t, templates[key]);
      }
    }
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  const handleReset = (s: NotifyStage, t: ContactTarget) => {
    const key = `${s}_${t}`;
    resetCustomSmsTemplate(s, t);
    setTemplates(prev => ({ ...prev, [key]: DEFAULT_SMS_TEMPLATES[key] ?? "" }));
  };

  return (
    <Modal onClose={onClose} title="📝 문자 문구 설정">
      <div className="space-y-4">
        <div className="text-xs text-gray-500 bg-blue-50 border border-blue-100 rounded-xl px-3 py-2 leading-relaxed">
          💡 <span className="font-medium text-blue-700">{"{물건}"}</span>(단지·동·호수), <span className="font-medium text-blue-700">{"{주소}"}</span>, <span className="font-medium text-blue-700">{"{만기일}"}</span>은 문자 보낼 때 자동으로 실제 값으로 바뀝니다.
        </div>

        {STAGES.map(s => (
          <div key={s} className="border border-gray-200 rounded-2xl overflow-hidden">
            <div className="bg-gray-50 px-4 py-2 text-xs font-semibold text-gray-700 border-b border-gray-200">
              📅 {STAGE_LABELS[s]}
            </div>
            {TARGETS.map(t => (
              <div key={t} className="px-4 py-3 border-b last:border-0 border-gray-100">
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-xs font-medium text-gray-700">{TARGET_LABELS[t]}</span>
                  <button
                    onClick={() => handleReset(s, t)}
                    className="text-[10px] px-2 py-0.5 rounded-full border border-gray-200 text-gray-500 hover:border-red-300 hover:text-red-500 transition-colors"
                  >
                    기본값으로 초기화
                  </button>
                </div>
                <textarea
                  value={templates[`${s}_${t}`]}
                  onChange={e => setTemplates(prev => ({ ...prev, [`${s}_${t}`]: e.target.value }))}
                  rows={3}
                  className="w-full border border-gray-200 rounded-xl px-3 py-2 text-xs bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 leading-relaxed resize-none"
                />
              </div>
            ))}
          </div>
        ))}

        <div className="flex gap-2 pt-1">
          <button onClick={onClose} className="px-4 py-2.5 rounded-xl border border-gray-200 text-gray-600 text-sm hover:bg-gray-50 transition-colors">
            닫기
          </button>
          <button
            onClick={handleSave}
            className="flex-1 py-2.5 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 transition-colors"
          >
            {saved ? "✓ 저장됨" : "전체 저장"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function Field({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-sm font-medium text-gray-700 mb-1">
        {label}
        {required && <span className="text-red-400 ml-0.5">*</span>}
      </label>
      {children}
    </div>
  );
}
