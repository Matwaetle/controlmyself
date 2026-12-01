import { describe, expect, it } from 'vitest';
import type { Block, Goal, Project } from './types.ts';
import { activeLoad, changeStatus, isOverLimit } from './wip.ts';
import { computeBudget } from './budget.ts';
import { addGoal, MAX_GOALS } from './goals.ts';
import { checkBlock, remainingBlocks, workMinutes } from './schedule.ts';
import { upsertRetro, weeklySummary } from './retro.ts';
import { addDays } from './date.ts';

const TODAY = '2026-12-01';

function proj(id: string, status: Project['status'], extra: Partial<Project> = {}): Project {
  return {
    id, name: id, field: '', purpose: '', doneCriteria: '', nextAction: '', status,
    createdAt: '', updatedAt: '', ...extra,
  };
}

const three = [proj('a', 'ACTIVE'), proj('b', 'ACTIVE'), proj('c', 'ACTIVE'), proj('d', 'QUEUED')];

describe('WIP 제한', () => {
  it('활성 3개 미만이면 바로 활성화된다', () => {
    const r = changeStatus([proj('a', 'ACTIVE'), proj('d', 'QUEUED')], 'd', 'ACTIVE', TODAY, 3);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.projects.find(p => p.id === 'd')!.status).toBe('ACTIVE');
  });

  it('3개가 차 있으면 선택 없이 활성화할 수 없다', () => {
    const r = changeStatus(three, 'd', 'ACTIVE', TODAY, 3);
    expect(r).toEqual({ ok: false, error: 'WIP_FULL' });
  });

  it('대기열 선택: 대기 상태로 남는다', () => {
    const r = changeStatus(three, 'd', 'ACTIVE', TODAY, 3, { choice: { kind: 'queue' } });
    expect(r.ok && r.projects.find(p => p.id === 'd')!.status).toBe('QUEUED');
    expect(r.ok && activeLoad(r.projects, TODAY)).toBe(3);
  });

  it('교체 선택: 기존 하나가 내려가고 새 프로젝트가 활성화된다', () => {
    const r = changeStatus(three, 'd', 'ACTIVE', TODAY, 3, { choice: { kind: 'swap', demoteId: 'b', demoteTo: 'MAINTAIN' } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.projects.find(p => p.id === 'b')!.status).toBe('MAINTAIN');
    expect(r.projects.find(p => p.id === 'd')!.status).toBe('ACTIVE');
    expect(activeLoad(r.projects, TODAY)).toBe(3);
  });

  it('교체 대상이 활성 프로젝트가 아니면 거부한다', () => {
    const r = changeStatus(three, 'd', 'ACTIVE', TODAY, 3, { choice: { kind: 'swap', demoteId: 'd', demoteTo: 'QUEUED' } });
    expect(r).toEqual({ ok: false, error: 'BAD_SWAP' });
  });

  it('한시적 예외: 기간 동안 제한에 세지 않고, 지나면 초과로 표시된다', () => {
    const until = addDays(TODAY, 3);
    const r = changeStatus(three, 'd', 'ACTIVE', TODAY, 3, { choice: { kind: 'exception', until } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(activeLoad(r.projects, TODAY)).toBe(3);
    expect(isOverLimit(r.projects, until, 3)).toBe(false);
    expect(isOverLimit(r.projects, addDays(until, 1), 3)).toBe(true);
  });

  it('기한이 지난 예외는 다시 고를 수 있다(연장·대기열)', () => {
    const ps = [...three, proj('d', 'ACTIVE', { exceptionUntil: '2026-11-30' })];
    expect(changeStatus(ps, 'd', 'ACTIVE', TODAY, 3)).toEqual({ ok: false, error: 'WIP_FULL' });
    const ext = changeStatus(ps, 'd', 'ACTIVE', TODAY, 3, { choice: { kind: 'exception', until: '2026-12-05' } });
    expect(ext.ok && ext.projects.find(p => p.id === 'd')!.exceptionUntil).toBe('2026-12-05');
    const q = changeStatus(ps, 'd', 'ACTIVE', TODAY, 3, { choice: { kind: 'queue' } });
    expect(q.ok && q.projects.find(p => p.id === 'd')!.status).toBe('QUEUED');
    // 자리가 나 있으면 정식 활성으로 바뀐다
    const roomy = [proj('a', 'ACTIVE'), proj('d', 'ACTIVE', { exceptionUntil: '2026-11-30' })];
    const full = changeStatus(roomy, 'd', 'ACTIVE', TODAY, 3);
    expect(full.ok && full.projects.find(p => p.id === 'd')!.exceptionUntil).toBeUndefined();
  });

  it('예외 기한이 오늘 이전이면 거부한다', () => {
    const r = changeStatus(three, 'd', 'ACTIVE', TODAY, 3, { choice: { kind: 'exception', until: '2026-11-30' } });
    expect(r).toEqual({ ok: false, error: 'BAD_EXCEPTION_DATE' });
  });

  it('중단에는 이유가 필요하고, 재검토일·재개 조건이 보존된다', () => {
    expect(changeStatus(three, 'a', 'STOPPED', TODAY, 3)).toEqual({ ok: false, error: 'STOP_REASON_REQUIRED' });
    const r = changeStatus(three, 'a', 'STOPPED', TODAY, 3, {
      stop: { reason: '시험 기간', reviewDate: '2026-12-20', resumeCondition: '기말 끝나면' },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const a = r.projects.find(p => p.id === 'a')!;
    expect(a).toMatchObject({ status: 'STOPPED', stopReason: '시험 기간', reviewDate: '2026-12-20', resumeCondition: '기말 끝나면' });
  });

  it('활성에서 내려가면 예외 기한이 지워진다', () => {
    const ps = [proj('a', 'ACTIVE', { exceptionUntil: '2026-12-10' })];
    const r = changeStatus(ps, 'a', 'MAINTAIN', TODAY, 3);
    expect(r.ok && r.projects[0].exceptionUntil).toBeUndefined();
  });
});

describe('시간 예산', () => {
  it('기획서 예시: 24 - 8.5 - 9 - 2 - 2 - 0.5 - 0.5 = 1.5시간', () => {
    const b = computeBudget({ sleep: 8.5, fixed: 9, meals: 2, leisure: 2, exercise: 0.5, buffer: 0.5, planRatio: 0.85 });
    expect(b.workHours).toBeCloseTo(1.5);
    expect(b.plannableHours).toBeCloseTo(1.275);
    expect(b.infeasible).toBe(false);
    expect(b.warnings).toEqual([]);
  });

  it('합계가 24를 넘으면 수면·여가를 줄이지 않고 불가능으로 판정한다', () => {
    const b = computeBudget({ sleep: 9, fixed: 12, meals: 2, leisure: 2, exercise: 0.5, buffer: 0.5, planRatio: 0.85 });
    expect(b.infeasible).toBe(true);
    expect(b.workHours).toBeCloseTo(-2);
    expect(b.plannableHours).toBe(0);
  });

  it('수면 8시간 미만, 배정 비율 85% 초과를 경고한다', () => {
    const b = computeBudget({ sleep: 7, fixed: 9, meals: 2, leisure: 2, exercise: 0.5, buffer: 0.5, planRatio: 0.95 });
    expect(b.warnings).toEqual(['SLEEP_LOW', 'RATIO_HIGH']);
  });
});

describe('오늘 목표', () => {
  it(`하루 최대 ${MAX_GOALS}개`, () => {
    let goals: Goal[] = [];
    for (let i = 0; i < MAX_GOALS; i++) {
      const r = addGoal(goals, TODAY, `목표 ${i}`);
      expect(r.ok).toBe(true);
      if (r.ok) goals = r.goals;
    }
    expect(addGoal(goals, TODAY, '넷째')).toEqual({ ok: false, error: 'LIMIT' });
    expect(addGoal(goals, addDays(TODAY, 1), '내일').ok).toBe(true);
  });

  it('빈 목표는 거부한다', () => {
    expect(addGoal([], TODAY, '   ')).toEqual({ ok: false, error: 'EMPTY' });
  });
});

describe('일정', () => {
  const blk = (id: string, start: string, end: string, kind: Block['kind'], date = TODAY): Block =>
    ({ id, date, start, end, kind, title: id });

  it('시작이 끝보다 늦으면 거부한다', () => {
    expect(checkBlock([], blk('x', '21:00', '20:00', 'work'))).toEqual({ ok: false, error: 'BAD_TIME' });
  });

  it('없는 시각은 거부하고, 끝 시각 24:00 은 허용한다', () => {
    expect(checkBlock([], blk('x', '23:00', '99:99', 'work'))).toEqual({ ok: false, error: 'BAD_TIME' });
    expect(checkBlock([], blk('x', '24:00', '24:00', 'work'))).toEqual({ ok: false, error: 'BAD_TIME' });
    expect(checkBlock([], blk('x', '23:00', '24:00', 'leisure')).ok).toBe(true);
  });

  it('여가·수면과 겹치면 보호 충돌로 거부한다', () => {
    const r = checkBlock([blk('l', '23:00', '23:59', 'leisure')], blk('w', '22:30', '23:30', 'work'));
    expect(r).toEqual({ ok: false, error: 'PROTECTED_OVERLAP', conflictId: 'l' });
  });

  it('다른 블록과 겹치면 충돌로 거부하고, 맞닿는 것은 허용한다', () => {
    const existing = [blk('k', '21:10', '23:00', 'work')];
    expect(checkBlock(existing, blk('w', '22:00', '22:30', 'fixed'))).toEqual({ ok: false, error: 'OVERLAP', conflictId: 'k' });
    expect(checkBlock(existing, blk('w', '20:50', '21:10', 'rest')).ok).toBe(true);
    expect(checkBlock(existing, blk('w', '22:00', '22:30', 'fixed', '2026-12-02')).ok).toBe(true);
  });

  it('작업 시간 합계와 남은 블록', () => {
    const bs = [blk('a', '19:00', '20:50', 'work'), blk('b', '20:50', '21:10', 'rest'), blk('c', '21:10', '23:00', 'work')];
    expect(workMinutes(bs, TODAY)).toBe(220);
    expect(remainingBlocks(bs, TODAY, 21 * 60).map(b => b.id)).toEqual(['b', 'c']);
  });
});

describe('회고', () => {
  it('같은 날짜는 덮어쓴다', () => {
    let rs = upsertRetro([], { date: TODAY, done: 'a', notDoneReasons: '', firstAction: '', updatedAt: '1' });
    rs = upsertRetro(rs, { date: TODAY, done: 'b', notDoneReasons: '', firstAction: '', updatedAt: '2' });
    expect(rs).toHaveLength(1);
    expect(rs[0].done).toBe('b');
  });

  it('주간 요약: 최근 7일 목표 완료율과 회고 일수', () => {
    const goals: Goal[] = [
      { id: '1', date: TODAY, text: '', done: true },
      { id: '2', date: addDays(TODAY, -6), text: '', done: false },
      { id: '3', date: addDays(TODAY, -7), text: '', done: true }, // 범위 밖
    ];
    const s = weeklySummary(goals, [{ date: TODAY, done: '', notDoneReasons: '', firstAction: '', updatedAt: '' }], TODAY);
    expect(s).toEqual({ goalsDone: 1, goalsTotal: 2, retroDays: 1, from: addDays(TODAY, -6), to: TODAY });
  });
});

describe('날짜', () => {
  it('월·연 경계를 넘는다', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });
});
