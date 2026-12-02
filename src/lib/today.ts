// 홈 화면 로직 (순수 함수). 상태표와 문구 기준: design/home/PLAN.md
import { BLOCK_LABEL, type Block, type BlockKind, type DB, type Goal } from './types.ts';
import { computeBudget } from './budget.ts';
import { checkBlock, dayBlocks } from './schedule.ts';
import { isOverLimit, activeLoad } from './wip.ts';
import { fmtHM, minutesToHHMM, toMin } from './date.ts';
import { MAX_GOALS } from './goals.ts';

const DAY_END = 24 * 60;
/** "블록 완료"·"10분 더"를 보여 주는 블록 종류. 수면·여가·고정은 시간만 보여 준다. */
export const ACTIONABLE_KINDS: BlockKind[] = ['work', 'exercise'];

/** 오늘, 완료 안 된 블록 (시작 순) */
export function openBlocks(blocks: Block[], date: string): Block[] {
  return dayBlocks(blocks, date).filter(b => !b.doneAt);
}

/** start ≤ now < end 인 완료 안 된 블록 */
export function currentBlock(blocks: Block[], date: string, now: number): Block | undefined {
  return openBlocks(blocks, date).find(b => toMin(b.start) <= now && now < toMin(b.end));
}

/** now 이후에 시작하는 완료 안 된 블록 중 가장 이른 것 */
export function nextBlock(blocks: Block[], date: string, now: number): Block | undefined {
  return openBlocks(blocks, date).find(b => toMin(b.start) > now);
}

/** 홈 "오늘" 카드: 끝나지 않았고 완료 안 된 블록 */
export function upcomingBlocks(blocks: Block[], date: string, now: number): Block[] {
  return openBlocks(blocks, date).filter(b => toMin(b.end) > now);
}

export interface Progress {
  start: string;
  end: string;
  total: number;
  elapsed: number;
  left: number;
  /** 0~100 */
  percent: number;
}

export function progress(b: Block, now: number): Progress {
  const s = toMin(b.start);
  const e = toMin(b.end);
  const total = e - s;
  const elapsed = Math.min(Math.max(now - s, 0), total);
  return { start: b.start, end: b.end, total, elapsed, left: total - elapsed, percent: total ? Math.round((elapsed / total) * 100) : 0 };
}

/** 큰 숫자 조각: 120분 미만은 [{70,'분'}], 이상은 [{2,'시간'},{5,'분'}] (0분이면 생략) */
export function bigParts(min: number): { n: number; u: string }[] {
  const m = Math.max(0, Math.floor(min));
  if (m < 120) return [{ n: m, u: '분' }];
  const h = Math.floor(m / 60);
  const r = m % 60;
  return r ? [{ n: h, u: '시간' }, { n: r, u: '분' }] : [{ n: h, u: '시간' }];
}

export type HomeState =
  | { kind: 'rest' }
  | { kind: 'active'; block: Block; actionable: boolean }
  | { kind: 'waiting'; block: Block }
  | { kind: 'goals'; goal: Goal; done: number; total: number }
  | { kind: 'allDone'; done: number; total: number }
  /** 오늘 블록이 있었고 다 끝났는데 목표는 0개 */
  | { kind: 'dayDone' }
  | { kind: 'empty'; total: number };

export function homeState(db: DB, today: string, now: number): HomeState {
  if (db.settings.mode === 'rest') return { kind: 'rest' };
  const cur = currentBlock(db.blocks, today, now);
  if (cur) return { kind: 'active', block: cur, actionable: ACTIONABLE_KINDS.includes(cur.kind) };
  const next = nextBlock(db.blocks, today, now);
  if (next) return { kind: 'waiting', block: next };
  const goals = db.goals.filter(g => g.date === today);
  if (goals.length === 0) {
    return dayBlocks(db.blocks, today).length > 0 ? { kind: 'dayDone' } : { kind: 'empty', total: MAX_GOALS };
  }
  const done = goals.filter(g => g.done).length;
  const open = goals.find(g => !g.done);
  if (open) return { kind: 'goals', goal: open, done, total: goals.length };
  return { kind: 'allDone', done, total: goals.length };
}

export function completeBlock(blocks: Block[], id: string, at: string): Block[] {
  return blocks.map(b => (b.id === id ? { ...b, doneAt: at } : b));
}

export function undoComplete(blocks: Block[], id: string): Block[] {
  return blocks.map(b => {
    if (b.id !== id) return b;
    const { doneAt: _d, ...rest } = b;
    return rest;
  });
}

export type ExtendResult =
  | { ok: true; blocks: Block[]; from: string; to: string }
  | { ok: false; reason: 'NOT_FOUND' | 'DAY_END' }
  | { ok: false; reason: 'OVERLAP' | 'PROTECTED'; conflict: Block };

/** 끝 시각을 by분 늘린다(24:00까지). 다른 블록과 겹치면 늘리지 않는다. */
export function extendBlock(blocks: Block[], id: string, by = 10): ExtendResult {
  const b = blocks.find(x => x.id === id);
  if (!b) return { ok: false, reason: 'NOT_FOUND' };
  const end = toMin(b.end);
  if (end >= DAY_END) return { ok: false, reason: 'DAY_END' };
  const to = minutesToHHMM(Math.min(end + by, DAY_END));
  const next = { ...b, end: to };
  const r = checkBlock(blocks, next);
  if (!r.ok) {
    if (r.error === 'BAD_TIME') return { ok: false, reason: 'NOT_FOUND' };
    const conflict = blocks.find(x => x.id === r.conflictId)!;
    return { ok: false, reason: r.error === 'PROTECTED_OVERLAP' ? 'PROTECTED' : 'OVERLAP', conflict };
  }
  return { ok: true, blocks: blocks.map(x => (x.id === id ? next : x)), from: b.end, to };
}

/** "10분 더"가 막힌 이유 한 줄. */
export function extendWhy(r: Exclude<ExtendResult, { ok: true }>): string {
  if (r.reason === 'DAY_END') return '24:00까지라 더 늘릴 수 없어요.';
  if (!('conflict' in r)) return '이 블록이 없어졌거나 시각이 올바르지 않아요. 일정에서 확인해 주세요.';
  const c = r.conflict;
  // 완료한 블록은 홈 목록에서 빠져 있으므로 "다음 블록"이라고 하지 않는다(일정 탭에는 남아 있어 겹침은 막는다).
  if (c.doneAt) return `완료한 블록(${c.start} ${c.title})과 겹쳐서 늘릴 수 없어요.`;
  if (r.reason === 'PROTECTED') return `${c.start} ${c.title}(${BLOCK_LABEL[c.kind]})은 줄이지 않아요.`;
  return `다음 블록(${c.start} ${c.title})과 겹쳐서 늘릴 수 없어요.`;
}

export interface Alert {
  id: string;
  /** 결론 한 줄 (굵게). plain 이면 굵게 하지 않는다. */
  title: string;
  detail?: string;
  action?: { label: string; tab: 'projects' | 'schedule' | 'inbox' };
  plain?: boolean;
}

export interface WorkTime {
  /** 지금 이후 남은 작업 블록 분(완료 제외) */
  remaining: number;
  /** 배정 가능 시간 − 오늘 이미 지난 작업 시간 (0 아래면 0) */
  usable: number;
}

export function workTime(db: DB, today: string, now: number): WorkTime {
  const work = dayBlocks(db.blocks, today).filter(b => b.kind === 'work');
  const spent = work.reduce((s, b) => s + Math.max(0, Math.min(toMin(b.end), now) - toMin(b.start)), 0);
  const remaining = work
    .filter(b => !b.doneAt)
    .reduce((s, b) => s + Math.max(0, toMin(b.end) - Math.max(toMin(b.start), now)), 0);
  const plannable = Math.round(computeBudget(db.budget).plannableHours * 60);
  return { remaining, usable: Math.max(0, plannable - spent) };
}

function daysBetween(a: string, b: string): number {
  const [x, y] = [a, b].map(s => {
    const [yy, m, d] = s.split('-').map(Number);
    return Date.UTC(yy, m - 1, d);
  });
  return Math.round((y - x) / 86400000);
}

export function homeAlerts(db: DB, today: string, now: number): Alert[] {
  const out: Alert[] = [];
  const wt = workTime(db, today, now);
  if (wt.remaining > wt.usable) {
    out.push({
      id: 'short',
      title: `오늘 남은 작업이 ${fmtHM(wt.remaining - wt.usable)} 모자랍니다.`,
      detail: `남은 작업 ${fmtHM(wt.remaining)} · 쓸 수 있는 시간 ${fmtHM(wt.usable)}. 수면·여가는 지키고 작업을 줄이세요.`,
      action: { label: '일정에서 조정', tab: 'schedule' },
    });
  }
  const limit = db.settings.wipLimit;
  if (isOverLimit(db.projects, today, limit)) {
    out.push({
      id: 'wip',
      title: `집중 프로젝트가 ${activeLoad(db.projects, today)}개로 제한 ${limit}개를 넘었어요.`,
      detail: '한시적 예외가 끝난 프로젝트가 있을 수 있어요.',
      action: { label: '프로젝트 정리', tab: 'projects' },
    });
  }
  const live = db.projects.filter(p => p.status !== 'DONE' && p.status !== 'STOPPED' && p.deadline);
  for (const p of live.sort((a, b) => a.deadline!.localeCompare(b.deadline!))) {
    const n = daysBetween(today, p.deadline!);
    if (n > 7) continue;
    out.push({
      id: `dl-${p.id}`,
      title: `${p.name} 마감 ${n === 0 ? 'D-day' : n > 0 ? `D-${n}` : `D+${-n}`}`,
      detail: p.nextAction ? `다음 할 일: ${p.nextAction}` : undefined,
      action: { label: '프로젝트 보기', tab: 'projects' },
    });
  }
  for (const p of db.projects.filter(p => p.status === 'STOPPED' && p.reviewDate && p.reviewDate <= today)) {
    out.push({
      id: `rv-${p.id}`,
      title: `${p.name} 재검토할 날이에요.`,
      detail: `재개 조건: ${p.resumeCondition || '없음'}`,
      action: { label: '프로젝트 보기', tab: 'projects' },
    });
  }
  const inbox = db.inbox.filter(i => i.status === 'new').length;
  if (inbox > 0) out.push({ id: 'inbox', title: `정리 안 한 인박스 ${inbox}개`, action: { label: '보기', tab: 'inbox' }, plain: true });
  return out;
}
