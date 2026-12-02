const pad = (n: number) => String(n).padStart(2, '0');

/** 로컬 시간 기준 YYYY-MM-DD */
export function dateStr(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return dateStr(new Date(y, m - 1, d + n));
}

/** 'HH:MM' → 자정부터의 분 */
export function toMin(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** 자정부터의 분 → 'HH:MM' (1440 → '24:00') */
export function minutesToHHMM(m: number): string {
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

/** 분 → '54분' · '1시간 54분' · '2시간' */
export function fmtHM(min: number): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return `${r}분`;
  return r === 0 ? `${h}시간` : `${h}시간 ${r}분`;
}

const WEEKDAY = ['일', '월', '화', '수', '목', '금', '토'];

/** 'YYYY-MM-DD' → '12월 2일 수요일' */
export function fmtKoDate(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${m}월 ${d}일 ${WEEKDAY[new Date(y, m - 1, d).getDay()]}요일`;
}

export function nowMin(d: Date = new Date()): number {
  return d.getHours() * 60 + d.getMinutes();
}

export function fmtHours(h: number): string {
  return `${Math.round(h * 100) / 100}시간`;
}

export function uid(): string {
  return crypto.randomUUID();
}
