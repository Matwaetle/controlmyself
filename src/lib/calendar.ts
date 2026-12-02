import { BLOCK_LABEL, type Block, type BlockKind } from './types.ts';
import { addDays, minutesToHHMM, toMin, uid } from './date.ts';
import { checkBlock } from './schedule.ts';

/** 일정 격자(일간·주간·월간)에서 쓰는 순수 계산. 겹침·보호 규칙은 schedule.ts 의 checkBlock 그대로. */

export const DAY_MIN = 24 * 60;
export const SNAP = 15;

export const snap = (m: number, step = SNAP) => Math.round(m / step) * step;
export const clampDay = (m: number) => Math.max(0, Math.min(DAY_MIN, m));

const dow = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).getDay();
};

/** 월요일 시작 주 */
export function weekStart(date: string): string {
  return addDays(date, -((dow(date) + 6) % 7));
}

export function weekDays(date: string): string[] {
  const s = weekStart(date);
  return Array.from({ length: 7 }, (_, i) => addDays(s, i));
}

/** 그달 1일이 든 주의 월요일부터, 말일이 든 주의 일요일까지(5~6주) */
export function monthGrid(date: string): string[] {
  const first = `${date.slice(0, 8)}01`;
  const [y, m] = date.split('-').map(Number);
  const last = addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`, -1);
  const out: string[] = [];
  for (let d = weekStart(first); d <= last || out.length % 7 !== 0; d = addDays(d, 1)) out.push(d);
  return out;
}

export function addMonths(date: string, n: number): string {
  const [y, m] = date.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}-01`;
}

export const duration = (b: Pick<Block, 'start' | 'end'>) => toMin(b.end) - toMin(b.start);

/** 길이를 유지한 채 다른 날·시각으로. 하루 밖으로 나가지 않게 자른다. */
export function moveBlock(b: Block, date: string, startMin: number): Block {
  const len = duration(b);
  const s = Math.max(0, Math.min(DAY_MIN - len, snap(startMin)));
  return { ...b, date, start: minutesToHHMM(s), end: minutesToHHMM(s + len) };
}

/** 끝 시각만 바꾼다(최소 15분, 최대 24:00). */
export function resizeBlock(b: Block, endMin: number): Block {
  const e = Math.max(toMin(b.start) + SNAP, Math.min(DAY_MIN, snap(endMin)));
  return { ...b, end: minutesToHHMM(e) };
}

export type Draft = Omit<Block, 'id' | 'date' | 'start' | 'end'>;

/** 끝이 시작보다 이르면 자정을 넘긴 것: 그날 ~24:00 과 다음 날 00:00~ 두 블록으로 나눈다. */
export function splitOvernight(draft: Draft, date: string, start: string, end: string, id = uid()): Block[] {
  const s = toMin(start);
  const e = end === '00:00' ? DAY_MIN : toMin(end);
  if (e > s) return [{ ...draft, id, date, start, end: minutesToHHMM(e) }];
  return [
    { ...draft, id, date, start, end: '24:00' },
    { ...draft, id: uid(), date: addDays(date, 1), start: '00:00', end },
  ];
}

/** checkBlock 결과를 사람 말로. 문제가 없으면 null. */
export function blockError(existing: Block[], b: Block): string | null {
  const r = checkBlock(existing, b);
  if (r.ok) return null;
  if (r.error === 'BAD_TIME') return '끝 시간이 시작보다 늦어야 해요.';
  const other = existing.find(x => x.id === r.conflictId)?.title ?? '';
  if (r.error === 'PROTECTED_OVERLAP')
    return `'${other}'(수면·여가)와 겹쳐요. 보호 시간은 줄이지 않아요 — 다른 시간에 넣거나 범위를 줄여 보세요.`;
  return `'${other}'와 시간이 겹쳐요. 한 시간대에는 한 가지만.`;
}

/** 여러 블록을 차례로 넣거나 바꾼다(같은 id 는 교체). 하나라도 규칙에 걸리면 전부 취소. */
export function putBlocks(existing: Block[], next: Block[]): { ok: true; blocks: Block[] } | { ok: false; error: string } {
  let acc = existing;
  for (const b of next) {
    const err = blockError(acc, b);
    if (err) return { ok: false, error: err };
    acc = acc.some(x => x.id === b.id) ? acc.map(x => (x.id === b.id ? b : x)) : [...acc, b];
  }
  return { ok: true, blocks: acc };
}

/** from 날짜의 블록을 to 날짜로 복사. 완료 기록은 그날 것이라 빼고, 겹치는 것은 건너뛴다. */
export function copyDay(blocks: Block[], from: string, to: string): { blocks: Block[]; copied: number; skipped: number } {
  let acc = blocks;
  let copied = 0;
  let skipped = 0;
  for (const b of blocks.filter(x => x.date === from)) {
    const { doneAt: _d, ...rest } = b;
    const c: Block = { ...rest, id: uid(), date: to };
    if (checkBlock(acc, c).ok) {
      acc = [...acc, c];
      copied++;
    } else skipped++;
  }
  return { blocks: acc, copied, skipped };
}

const KIND_WORDS: [RegExp, BlockKind][] = [
  [/^(수면|잠|취침)$/, 'sleep'],
  [/^(여가|놀기|쉼)$/, 'leisure'],
  [/^(운동|산책|헬스|달리기)$/, 'exercise'],
  [/^(휴식|낮잠)$/, 'rest'],
  [/^(수업|자습|고정|식사|점심|저녁|아침)$/, 'fixed'],
];

export function guessKind(title: string): BlockKind {
  const first = title.trim().split(/\s+/)[0] ?? '';
  for (const [re, k] of KIND_WORDS) if (re.test(first)) return k;
  return 'work';
}

export interface Quick {
  date: string;
  start: string;
  end: string;
  title: string;
  kind: BlockKind;
}

const T = String.raw`(오전|오후|아침|저녁|밤)?\s*(\d{1,2})(?:\s*(?::|시)\s*(\d{1,2}|반)?\s*분?)?`;
const RANGE = new RegExp(String.raw`${T}\s*(?:-|~|–|부터)\s*${T}\s*(?:까지)?`);
/** 시각 하나는 ':'나 '시'가 있어야 한다("국어 3" 의 3은 시각이 아님). */
const SINGLE = /(오전|오후|아침|저녁|밤)?\s*(\d{1,2})\s*(?::|시)\s*(\d{1,2}|반)?\s*분?/;

function hm(mer: string | undefined, h: string, m: string | undefined): number | null {
  let hour = Number(h);
  const min = m === '반' ? 30 : m ? Number(m) : 0;
  if (hour > 24 || min > 59) return null;
  if ((mer === '오후' || mer === '저녁' || mer === '밤') && hour < 12) hour += 12;
  else if (mer === '밤' && hour === 12) hour = 24; // 밤 12시 = 자정(24:00)
  if ((mer === '오전' || mer === '아침') && hour === 12) hour = 0;
  return hour * 60 + min;
}

/**
 * 빠른 추가: "19-20:30 물리 복습", "내일 7시~8시반 운동", "오후 3시 국어" (한 시간).
 * 시각이 없으면 null. 오전·오후를 안 쓰고 끝이 시작보다 이르면 끝에 12시간을 더해 본다("11-1" → 11:00~13:00).
 */
export function parseQuick(text: string, date: string): Quick | null {
  let rest = text.trim();
  let d = date;
  const day = /^(오늘|내일|모레)\s+/.exec(rest);
  if (day) {
    d = addDays(date, day[1] === '내일' ? 1 : day[1] === '모레' ? 2 : 0);
    rest = rest.slice(day[0].length);
  }
  let s: number | null;
  let e: number | null;
  let r = RANGE.exec(rest);
  // ':'·'시'·오전/오후가 없는 '3-5' 꼴은 문장 맨 앞·맨 뒤일 때만 시각으로 본다("물리 3-5장 복습"의 3-5는 범위가 아님).
  if (r && !/[:시]/.test(r[0]) && !r[1] && !r[4] && r.index !== 0 && r.index + r[0].length !== rest.length) r = null;
  if (r) {
    s = hm(r[1], r[2], r[3]);
    e = hm(r[4] ?? (r[1] === '오후' || r[1] === '저녁' || r[1] === '밤' ? r[1] : undefined), r[5], r[6]);
    if (s === null || e === null) return null;
    if (!r[4] && e <= s && e + 720 > s && e < 720) e += 720;
    rest = (rest.slice(0, r.index) + ' ' + rest.slice(r.index + r[0].length)).trim();
  } else {
    const one = SINGLE.exec(rest);
    if (!one) return null;
    s = hm(one[1], one[2], one[3]);
    if (s === null || s >= DAY_MIN) return null;
    e = Math.min(DAY_MIN, s + 60);
    rest = (rest.slice(0, one.index) + ' ' + rest.slice(one.index + one[0].length)).trim();
  }
  if (s >= DAY_MIN || e > DAY_MIN || s === e) return null;
  const title = rest.replace(/\s+/g, ' ').trim();
  const kind = guessKind(title);
  // 끝이 시작보다 이르면(자정 넘김) 호출하는 쪽이 splitOvernight 으로 나눈다.
  return { date: d, start: minutesToHHMM(s), end: minutesToHHMM(e), title: title || BLOCK_LABEL[kind], kind };
}

/** 'HH:MM' 이나 'H', 'HMM', 'H:M' 을 'HH:MM' 으로. 끝 시각이면 24:00 도 허용. 못 읽으면 null. */
export function normTime(v: string, isEnd = false): string | null {
  const t = v.trim().replace(/\s|분/g, '');
  const x = /^(\d{1,2})(?:[:시](\d{1,2})?)?$/.exec(t) ?? /^(\d{1,2})(\d{2})$/.exec(t);
  if (!x) return null;
  const h = Number(x[1]);
  const m = Number(x[2] ?? 0);
  if (m > 59) return null;
  if (h === 24 && m === 0 && isEnd) return '24:00';
  if (h > 23) return null;
  return minutesToHHMM(h * 60 + m);
}

/**
 * putBlocks 로 넣은 것을 되돌린다. 그 뒤 손대지 않은 블록만: 새로 넣은 것은 빼고, 바꾼 것은 이전 모습으로.
 * 이전 모습이 지금 다른 블록과 겹치면 그 하나는 그대로 둔다(skipped).
 */
export function undoPut(current: Block[], put: Block[], prev: (Block | undefined)[]): { blocks: Block[]; skipped: number } {
  let acc = current;
  let skipped = 0;
  put.forEach((b, i) => {
    const now = acc.find(x => x.id === b.id);
    if (!now || JSON.stringify(now) !== JSON.stringify(b)) return void skipped++;
    const old = prev[i];
    if (!old) acc = acc.filter(x => x.id !== b.id);
    else if (checkBlock(acc, old).ok) acc = acc.map(x => (x.id === b.id ? old : x));
    else skipped++;
  });
  return { blocks: acc, skipped };
}

/** 지운 블록 되살리기. 그 사이 같은 시간에 다른 블록이 들어왔으면 null. */
export function restoreBlock(current: Block[], b: Block): Block[] | null {
  if (current.some(x => x.id === b.id)) return current;
  return checkBlock(current, b).ok ? [...current, b] : null;
}
