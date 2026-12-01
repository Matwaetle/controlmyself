import type { Budget } from './types.ts';

export type BudgetWarning = 'SLEEP_LOW' | 'RATIO_HIGH';

export interface BudgetResult {
  /** 24시간에서 수면·고정·식사·여가·운동·버퍼를 뺀 개인 작업 시간 (음수면 불가능) */
  workHours: number;
  /** 실제로 계획에 배정할 시간 = workHours × planRatio */
  plannableHours: number;
  infeasible: boolean;
  warnings: BudgetWarning[];
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** 수면과 여가를 먼저 확보하고 남은 시간을 계산한다. 부족해도 수면·여가를 줄이지 않는다. */
export function computeBudget(b: Budget): BudgetResult {
  const reserved = b.sleep + b.fixed + b.meals + b.leisure + b.exercise + b.buffer;
  const workHours = round(24 - reserved);
  const infeasible = workHours < 0;
  const warnings: BudgetWarning[] = [];
  if (b.sleep < 8) warnings.push('SLEEP_LOW');
  if (b.planRatio > 0.85) warnings.push('RATIO_HIGH');
  return {
    workHours,
    plannableHours: infeasible ? 0 : round(workHours * b.planRatio),
    infeasible,
    warnings,
  };
}
