/**
 * 매출 직접 입력 (건의 #242) — 매물·계약에 없는 매출을 매출 관리에서 바로 적는다.
 * 경로: /agencies/{agencyId}/settings/manualSales  { items: ManualSale[] }
 * 삭제는 hidden 표시만 (기록은 남김).
 */
import { doc, onSnapshot, setDoc, type Unsubscribe } from "firebase/firestore";
import { db } from "./firebase";
import type { DealType } from "./properties-db";

export interface ManualSale {
  id: string;
  date: string;          // 잔금일(매출 날짜) YYYY-MM-DD
  dealType: DealType;
  title: string;         // 주소·내용
  commission: string;    // 만원
  hidden?: boolean;      // 명세에서 뺀 건
  createdAt: number;
}

const ref = (agencyId: string) => doc(db, "agencies", agencyId, "settings", "manualSales");

export function subscribeManualSales(agencyId: string, cb: (items: ManualSale[]) => void): Unsubscribe {
  return onSnapshot(ref(agencyId), snap => {
    const raw = snap.exists() ? snap.data().items : null;
    cb(Array.isArray(raw) ? (raw as ManualSale[]).filter(x => x && x.id) : []);
  }, () => cb([]));
}

export async function saveManualSales(agencyId: string, items: ManualSale[]): Promise<void> {
  await setDoc(ref(agencyId), { items, updatedAt: Date.now() });
}
