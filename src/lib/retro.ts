import type { Goal, Retro } from './types.ts';
import { addDays } from './date.ts';

export function upsertRetro(retros: Retro[], r: Retro): Retro[] {
  return [...retros.filter(x => x.date !== r.date), r].sort((a, b) => b.date.localeCompare(a.date));
}

export interface WeeklySummary {
  from: string;
  to: string;
  goalsDone: number;
  goalsTotal: number;
  retroDays: number;
}

/** end 를 포함한 최근 7일 */
export function weeklySummary(goals: Goal[], retros: Retro[], end: string): WeeklySummary {
  const from = addDays(end, -6);
  const inRange = (d: string) => d >= from && d <= end;
  const g = goals.filter(x => inRange(x.date));
  return {
    from,
    to: end,
    goalsDone: g.filter(x => x.done).length,
    goalsTotal: g.length,
    retroDays: retros.filter(r => inRange(r.date)).length,
  };
}
