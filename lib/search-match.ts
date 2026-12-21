/** 검색어를 띄어쓰기로 나눠, 모든 단어가 (동·호·주소·이름·전화번호 중) 어딘가에 들어 있으면 찾아짐.
 *  "101동 1902호" → "101", "1902" 로 바꿔서 동/호 칸에서 각각 찾음. */
export function termTokens(q: string): string[] {
  return q.trim().toLowerCase().replace(/지하\s+(\d+)\s*층/g, "지하$1층").split(/\s+/).filter(Boolean)
    .map(t => t.replace(/^(\d[\d-]*)(동|호|호수)$/, "$1"))
    .filter(Boolean);
}

/** 띄어쓰기·괄호 차이, "블록"/"블럭" 표기 차이를 무시하고 비교하기 위한 정리 */
function squash(s: string): string {
  return s.toLowerCase().replace(/블록/g, "블럭").replace(/[\s()]/g, "");
}

/** 숫자만(전화번호처럼) 입력한 검색어인지 — 이때만 하이픈·공백 무시하고 숫자끼리 비교 */
export function isDigitQuery(q: string): boolean {
  return /^[\d\s-]+$/.test(q.trim());
}

/** "지하1층"·"지하1"·"지하"·"비1"·"B1" 같은 지하 검색어면 층 숫자(없으면 0), 아니면 null */
function basementQuery(t: string): number | null {
  const m = t.match(/^(?:지하|비|b)(\d*)층?$/);
  if (!m) return null;
  if (!m[1] && t.startsWith("지하") === false) return null; // "비"·"b" 한 글자만은 지하로 보지 않음
  return m[1] ? Number(m[1]) : 0;
}

/** 값 안에 지하 표시(지하1층·비101호·B102·층 칸의 -1)가 있는지 — n층이면 그 숫자로 시작하는 것만 */
function basementHit(v: string, n: number): boolean {
  const neg = v.trim().match(/^-(\d+)(층)?$/);
  if (neg) return !n || Number(neg[1]) === n;
  const re = /(?:^|[^가-힣a-z0-9])(지하|비|b)\s*(\d*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(v))) {
    const d = m[2];
    if (!d) { if (m[1] === "지하") return true; continue; } // "비전"처럼 숫자 없는 '비'·'b'는 지하 아님
    if (!n || d.startsWith(String(n))) return true;
  }
  return false;
}

export function matchAllTokens(q: string, vals: (string | undefined)[]): boolean {
  const tokens = termTokens(q);
  if (!tokens.length) return false;
  const lows = vals.filter(Boolean).map(v => String(v).toLowerCase());
  const squashed = lows.map(squash);
  return tokens.every(t => {
    const d = t.replace(/\D/g, "");
    const st = squash(t);
    const bq = basementQuery(t);
    if (bq !== null && lows.some(v => basementHit(v, bq))) return true;
    return lows.some(v => v.includes(t))
      || squashed.some(v => v.includes(st))
      || (/^[\d-]+$/.test(t) && d.length >= 3 && lows.some(v => v.replace(/\D/g, "").includes(d)));
  });
}
