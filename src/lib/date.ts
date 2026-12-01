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

export function nowMin(d: Date = new Date()): number {
  return d.getHours() * 60 + d.getMinutes();
}

export function fmtHours(h: number): string {
  return `${Math.round(h * 100) / 100}시간`;
}

export function uid(): string {
  return crypto.randomUUID();
}
