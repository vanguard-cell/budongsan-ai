import { localDateStr } from "@/lib/kst";
/* 계약 데이터 모델 + localStorage 헬퍼 */

export type ContractType = "전세" | "월세" | "매매";
/** active=관리중 / renewed=재계약돼 이전 기간으로 종료(이력) / closed=종료 */
export type ContractStatus = "active" | "closed" | "renewed";
export type ContactTarget = "tenant" | "landlord";
export type NotifyStage = "4m" | "3m" | "2m";

export interface Contract {
  id: string;
  address: string;        // 단지명 + 동호수 (호환성 위해 통합 보관)
  dong?: string;          // 동 번호 (예: "101")
  ho?: string;            // 호수 (예: "1902")
  type: ContractType;
  deposit: string;        // 보증금 (만원, 문자열로 보관해서 빈값 허용)
  monthly: string;        // 월세 (만원)
  salePrice?: string;     // 매매가 (만원) — 매매 건에서 보증금/월세는 기존 임차인 기준
  startDate: string;      // YYYY-MM-DD
  endDate: string;        // YYYY-MM-DD 만기일
  tenantName: string;
  tenantPhone: string;
  landlordName: string;
  landlordPhone: string;
  landlordCarrier?: string; // 임대인 통신사 (내 매물의 집주인 통신사와 같은 형식)
  extraContacts?: { relation: string; name: string; phone: string }[]; // 추가 연락처 (상담·배우자 등 — 여러 명)
  // 매물 상세 — 내 매물 등록 폼과 동일하게 (어머니 요청)
  propertyType?: string;    // 아파트/오피스텔/빌라 등
  area?: string;            // 전용면적 (㎡) — 숫자만
  unitType?: string;        // 평면도 타입 (예: 84A, C-3타입)
  uniqueNo?: string;        // 고유번호 — 매물↔만기 이동 때 그대로 보존
  direction?: string;       // 방향
  rooms?: string;           // 방수
  loan?: string;            // 대출 — 자유 입력 (내 매물의 대출과 같은 형식)
  options?: string;         // 집 옵션 — 쉼표 구분 (내 매물의 옵션과 같은 형식)
  // 매물에서 이전된 경우 보존되는 계약 진행 정보
  contractDate?: string;    // 계약일
  downPaymentDate?: string; // 중도금일
  balanceDate?: string;     // 잔금일
  commission?: string;      // 중개 수수료 (만원) — 매물에서 이전 시 보존, 매출 집계용
  salesHidden?: boolean;    // true면 매출 관리 명세·집계에서 제외 (계약 정보는 그대로)
  linkedCustomerId?: string; // 고객 관리 연결 ID
  fromPropertyId?: string;   // 어떤 매물에서 이전됐는지 (이력)
  renewedFromId?: string;    // 재계약: 직전 기간 계약 ID (이력 연결)
  memo: string;
  status: ContractStatus;
  createdAt: number;
}

/** 이전 localStorage 키 — 마이그레이션용으로만 참조 */
export const STORAGE_KEY = "budongsan_contracts";

export const uid = () =>
  Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** 로컬 백업 데이터 조회 (마이그레이션용) */
export function loadContracts(): Contract[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/* D-day 계산: 만기일까지 남은 일수 (음수면 이미 지남) */
export function dDay(endDate: string): number {
  if (!endDate) return Infinity;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const end = new Date(endDate);
  end.setHours(0, 0, 0, 0);
  if (isNaN(end.getTime())) return Infinity; // 잘못된 날짜 형식 → 안전으로 처리
  return Math.round((end.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

/* 만기까지 남은 단계: danger 2개월 · warning 3개월 · caution 4개월 · notice 5개월 이내 · safe 그 이후 (건의 #244) */
export type Severity = "danger" | "warning" | "caution" | "notice" | "safe";

/** 오늘로부터 n개월 뒤까지 남은 일수 (달력 기준, 말일 보정) */
function daysUntilMonthsAhead(n: number): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const t = new Date(today.getFullYear(), today.getMonth() + n, 1);
  const lastDay = new Date(t.getFullYear(), t.getMonth() + 1, 0).getDate();
  t.setDate(Math.min(today.getDate(), lastDay));
  return Math.round((t.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}

export function severityOf(dday: number): Severity {
  if (!isFinite(dday)) return "safe";
  if (dday <= daysUntilMonthsAhead(2)) return "danger";   // 이미 만기 / 2개월 이내
  if (dday <= daysUntilMonthsAhead(3)) return "warning";  // 3개월 이내 — 묵시적 갱신 위험
  if (dday <= daysUntilMonthsAhead(4)) return "caution";  // 4개월 이내
  if (dday <= daysUntilMonthsAhead(5)) return "notice";   // 5개월 이내
  return "safe";
}

/** 단계 이름. 남은 일수를 함께 주면 이미 지난 만기는 "지남"으로 표시 */
export function severityLabel(s: Severity, dday?: number): string {
  if (dday !== undefined && dday < 0) return "지남";
  switch (s) {
    case "danger":  return "2개월";
    case "warning": return "3개월";
    case "caution": return "4개월";
    case "notice":  return "5개월";
    case "safe":    return "안전";
  }
}

export function severityClasses(s: Severity): {
  badge: string;
  btn: string;
  row: string;
  dot: string;
} {
  switch (s) {
    case "danger":
      return {
        badge: "bg-red-400 text-black border-red-500",
        btn:   "bg-red-400 text-black border-red-500",
        row:   "bg-red-50/50 border-red-200",
        dot:   "bg-red-500",
      };
    case "warning":
      return {
        badge: "bg-[#F5B50A] text-yellow-950 border-[#D99A00]",
        btn:   "bg-[#F5B50A] text-yellow-950 border-[#D99A00]",
        row:   "bg-orange-50/50 border-orange-200",
        dot:   "bg-orange-500",
      };
    case "caution":
      return {
        badge: "bg-green-500 text-white border-green-600",
        btn:   "bg-green-500 text-white border-green-600",
        row:   "bg-green-50/40 border-green-200",
        dot:   "bg-green-500",
      };
    case "notice":
      return {
        badge: "bg-sky-200 text-sky-950 border-sky-400",
        btn:   "bg-sky-200 text-sky-950 border-sky-400",
        row:   "bg-sky-50/40 border-sky-200",
        dot:   "bg-sky-500",
      };
    case "safe":
      return {
        badge: "bg-gray-100 text-gray-600 border-gray-200",
        btn:   "bg-gray-100 text-gray-600 border-gray-200",
        row:   "bg-white border-gray-200",
        dot:   "bg-gray-400",
      };
  }
}

/* D-day 표시 문자열 */
export function dDayLabel(dday: number): string {
  if (dday === Infinity) return "—";
  if (dday < 0) return `만기+${-dday}일`;
  if (dday === 0) return "오늘 만기";
  return `D-${dday}`;
}

/* 전화번호 포맷 — 01012345678 -> 010-1234-5678 */
export function formatPhone(raw: string): string {
  if (!raw) return "";
  const d = raw.replace(/\D/g, "");
  if (d.length === 11) return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return raw;
}

/* 시작일 + 2년 = 만기일 기본값 */
export function defaultEndDate(startDate: string, years: number = 2): string {
  if (!startDate) return "";
  const d = new Date(startDate);
  if (isNaN(d.getTime())) return "";
  d.setFullYear(d.getFullYear() + years);
  return localDateStr(d);
}

/* 오늘 기준 N일 뒤 날짜 (YYYY-MM-DD) */
function dateOffset(daysFromToday: number): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + daysFromToday);
  return localDateStr(d);
}

/* 예시 계약 6건 — 각 위험도 색상 골고루 + 종료 1건 */
export function sampleContracts(): Contract[] {
  const now = Date.now();
  return [
    {
      id: uid(),
      address: "미사강변동 1100 힐스테이트 미사역 그랑파사쥬 12-1블럭 101동 1902호",
      type: "월세",
      deposit: "5000",
      monthly: "130",
      startDate: dateOffset(-700),
      endDate: dateOffset(15), // 🔴 위험 D-15
      tenantName: "김철수",
      tenantPhone: "010-1234-5678",
      landlordName: "박영희",
      landlordPhone: "010-9876-5432",
      memo: "재계약 의향 미확인 — 빨리 연락 필요",
      status: "active",
      createdAt: now - 1000 * 60 * 60 * 24 * 700,
    },
    {
      id: uid(),
      address: "망월동 1099-1 망월동 공공주택지구 11-1 1023호",
      type: "전세",
      deposit: "22770",
      monthly: "",
      startDate: dateOffset(-680),
      endDate: dateOffset(45), // 🟠 주의 D-45
      tenantName: "조현민",
      tenantPhone: "010-7924-1111",
      landlordName: "정우성",
      landlordPhone: "010-5033-2222",
      memo: "묵시적 갱신 주의",
      status: "active",
      createdAt: now - 1000 * 60 * 60 * 24 * 680,
    },
    {
      id: uid(),
      address: "미사강변동 1087 미사효성 해링턴타워 더퍼스트 101동 2717호",
      type: "월세",
      deposit: "1000",
      monthly: "70",
      startDate: dateOffset(-660),
      endDate: dateOffset(75), // 🟠 주의 D-75 (60~90 사이) → 사실 caution
      tenantName: "권다솜",
      tenantPhone: "010-9242-3333",
      landlordName: "최재현",
      landlordPhone: "010-2480-4444",
      memo: "",
      status: "active",
      createdAt: now - 1000 * 60 * 60 * 24 * 660,
    },
    {
      id: uid(),
      address: "미사강변동 1100 마들렌 제9층 제910호",
      type: "월세",
      deposit: "500",
      monthly: "70",
      startDate: dateOffset(-640),
      endDate: dateOffset(85), // 🟡 예고 D-85
      tenantName: "안순자",
      tenantPhone: "010-8307-5555",
      landlordName: "정수영",
      landlordPhone: "010-9109-6666",
      memo: "예고 단계 — 임차인 의향 확인 시작 권장",
      status: "active",
      createdAt: now - 1000 * 60 * 60 * 24 * 640,
    },
    {
      id: uid(),
      address: "미사강변동 1143-1 미사강변 오벨리스크 제6층 제101-613호",
      type: "월세",
      deposit: "10000",
      monthly: "55",
      startDate: dateOffset(-500),
      endDate: dateOffset(220), // ⚪ 안전 D-220
      tenantName: "민완규",
      tenantPhone: "010-5380-7777",
      landlordName: "최령",
      landlordPhone: "010-5210-8888",
      memo: "",
      status: "active",
      createdAt: now - 1000 * 60 * 60 * 24 * 500,
    },
    {
      id: uid(),
      address: "미사강변동 1100 힐스테이트 미사역 그랑파사쥬 201동 1502호",
      type: "전세",
      deposit: "45000",
      monthly: "",
      startDate: dateOffset(-1100),
      endDate: dateOffset(-30), // 종료 (이미 30일 지남)
      tenantName: "최옥자",
      tenantPhone: "010-9633-9999",
      landlordName: "조서영",
      landlordPhone: "010-9205-0000",
      memo: "거래 종료 — 새 임차인 입주 완료",
      status: "closed",
      createdAt: now - 1000 * 60 * 60 * 24 * 1100,
    },
  ];
}

/* 빈 계약 폼 */
export function emptyContract(): Contract {
  return {
    id: uid(),
    address: "",
    type: "월세",
    deposit: "",
    monthly: "",
    startDate: "",
    endDate: "",
    tenantName: "",
    tenantPhone: "",
    landlordName: "",
    landlordPhone: "",
    propertyType: "아파트",
    area: "",
    unitType: "",
    direction: "",
    rooms: "",
    memo: "",
    status: "active",
    createdAt: Date.now(),
  };
}

/** 매물 유형 목록 — 내 매물 등록과 동일 */
export const CONTRACT_PROPERTY_TYPES = ["아파트", "오피스텔", "상가", "사무실"] as const;
/** 방향 목록 — 내 매물 등록과 동일 */
export const CONTRACT_DIRECTIONS = ["동향", "서향", "남향", "북향", "남동향", "남서향", "북동향", "북서향"] as const;

/* 문자 템플릿 */
export interface SmsTemplate {
  stage: NotifyStage;
  target: ContactTarget;
  text: string;
}

/** 내 사무소 이름 — 로그인 때 lib/office.ts 로 정해짐 (정하지 않았으면 빈 문자열) */
let currentAgencyName = "";
export function setAgencyDisplayName(name: string | null | undefined) {
  currentAgencyName = name?.trim() || "";
}
export function getAgencyDisplayName() { return currentAgencyName; }

/** 문자 인사말 — 사무소 이름이 없으면 이름 없이 인사 */
export function smsGreeting(): string {
  return currentAgencyName ? `안녕하세요, ${currentAgencyName}입니다.` : "안녕하세요.";
}

/* ── SMS 템플릿 기본값 (플레이스홀더: {주소} {만기일}) ── */
export const DEFAULT_SMS_TEMPLATES: Record<string, string> = {
  "4m_tenant": "",
  "3m_tenant": "",
  "2m_tenant": "",
  "4m_landlord": "{인사말}\n\n{물건} 물건\n계약 만기 4개월 전 안내드립니다.\n혹시 만기일이 다른 경우 연락 주시면 수정하겠습니다.\n\n만기 2개월 전까지 계약의 변경이나 종료 사실을 임차인에게 전달해야 합니다.\n그렇지 않을 경우 묵시적 갱신으로 전환되어 임대인의 권리를 행사할 수 없습니다.\n\n기타 궁금하신 사항은 연락 주세요.",
  "3m_landlord": "{인사말}\n\n{물건} 물건\n계약 만기 3개월 전 안내드립니다.\n혹시 만기일이 다른 경우 연락 주시면 수정하겠습니다.\n\n만기 2개월 전까지 계약의 변경이나 종료 사실을 임차인에게 전달해야 합니다.\n그렇지 않을 경우 묵시적 갱신으로 전환되어 임대인의 권리를 행사할 수 없습니다.\n\n기타 궁금하신 사항은 연락 주세요.",
  "2m_landlord": "{인사말}\n\n{물건} 물건\n계약 만기 2개월 전 안내드립니다.\n혹시 만기일이 다른 경우 연락 주시면 수정하겠습니다.\n\n오늘이 계약의 변경이나 종료 사실을 임차인에게 전달해야 하는 마지막 시기입니다.\n그렇지 않을 경우 묵시적 갱신으로 전환되어 임대인의 권리를 행사할 수 없습니다.\n\n기타 궁금하신 사항은 연락 주세요.",
};

const SMS_TEMPLATE_STORAGE_KEY = "budongsan_sms_templates_v3";   // v3: 건의 #101 — 기존 저장 문구 초기화

export function loadCustomSmsTemplates(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(SMS_TEMPLATE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}

export function saveCustomSmsTemplate(stage: NotifyStage, target: ContactTarget, templateText: string): void {
  if (typeof window === "undefined") return;
  const all = loadCustomSmsTemplates();
  all[`${stage}_${target}`] = templateText;
  localStorage.setItem(SMS_TEMPLATE_STORAGE_KEY, JSON.stringify(all));
}

export function resetCustomSmsTemplate(stage: NotifyStage, target: ContactTarget): void {
  if (typeof window === "undefined") return;
  const all = loadCustomSmsTemplates();
  delete all[`${stage}_${target}`];
  localStorage.setItem(SMS_TEMPLATE_STORAGE_KEY, JSON.stringify(all));
}

/** 플레이스홀더({주소}, {만기일})를 실제 값으로 치환 */
/** 단지명 + 동 + 호수 (동·호가 따로 저장된 경우 붙여서) */
export function fullAddress(contract: Contract): string {
  const addr = contract.address || "";
  const d = (contract.dong || "").trim();
  const h = (contract.ho || "").trim();
  return [addr, d && !addr.includes(`${d}동`) && `${d}동`, h && !addr.includes(`${h}호`) && `${h}호`].filter(Boolean).join(" ");
}

/** 문장 중간에서 억지로 줄바꿈된 부분(마침표 없이 끝나는 긴 줄)을 이어 붙여 폰에서 보기 좋게 */
export function reflowSms(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/([^\n.!?。…~)\]]{15,})[ \t]*\n(?=[^\n\s])/g, "$1 ");
}

export function applyTemplate(template: string, contract: Contract): string {
  return reflowSms(template)
    .replace(/\{인사말\}/g, smsGreeting())
    .replace(/\{물건\}/g, fullAddress(contract))
    .replace(/\{주소\}/g, fullAddress(contract))
    // 문구에 "(단지.동.호수)"처럼 글자 그대로 적어 저장한 경우에도 실제 단지·동·호수로 바꿔 넣는다
    .replace(/[(（\[]\s*단지[\s.·,/\-]*동[\s.·,/\-]*호수?\s*[)）\]]/g, fullAddress(contract))
    .replace(/\{만기일\}/g, contract.endDate);
}

export function buildSmsTemplate(
  contract: Contract,
  target: ContactTarget,
  stage: NotifyStage,
): string {
  const key = `${stage}_${target}`;
  const custom = loadCustomSmsTemplates()[key];
  // 비어 있게 저장된 문구는 기본 문구를 쓴다
  const templateText = (custom && custom.trim() ? custom : DEFAULT_SMS_TEMPLATES[key]) ?? "";
  return applyTemplate(templateText, contract);
}

/* SMS URL (mobile) — 번호와 본문을 자동 입력 */
export function smsUrl(phone: string, body: string): string {
  const digits = phone.replace(/\D/g, "");
  // iOS: sms:번호&body=메시지 / Android: sms:번호?body=메시지
  // 가장 호환성 좋은 형태: sms:번호?body=인코딩
  return `sms:${digits}?body=${encodeURIComponent(body)}`;
}

export function telUrl(phone: string): string {
  return `tel:${phone.replace(/\D/g, "")}`;
}
