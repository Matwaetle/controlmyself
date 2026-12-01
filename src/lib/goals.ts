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
