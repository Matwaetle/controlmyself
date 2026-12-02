import type { Goal } from './types.ts';
import { uid } from './date.ts';

/** 기획서: 오늘의 핵심 목표는 최대 3개. 무한히 추가하지 않는다. */
export const MAX_GOALS = 3;

export type GoalResult = { ok: true; goals: Goal[] } | { ok: false; error: 'LIMIT' | 'EMPTY' };

export function addGoal(goals: Goal[], date: string, text: string, projectId?: string): GoalResult {
  const t = text.trim();
  if (!t) return { ok: false, error: 'EMPTY' };
  if (goals.filter(g => g.date === date).length >= MAX_GOALS) return { ok: false, error: 'LIMIT' };
  return { ok: true, goals: [...goals, { id: uid(), date, text: t, projectId: projectId || undefined, done: false }] };
}

/** "빼기"를 되돌린다. 그 사이 그날 목표가 다 찼으면 되살리지 않고 null. 이미 있으면 그대로. */
export function restoreGoal(goals: Goal[], g: Goal): Goal[] | null {
  if (goals.some(x => x.id === g.id)) return goals;
  if (goals.filter(x => x.date === g.date).length >= MAX_GOALS) return null;
  return [...goals, g];
}
