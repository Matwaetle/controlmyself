import type { Project, ProjectStatus } from './types.ts';

/** 활성이면서 한시적 예외 기간이 아닌 프로젝트만 WIP 제한에 센다. */
export function countsTowardWip(p: Project, today: string): boolean {
  return p.status === 'ACTIVE' && !(p.exceptionUntil && p.exceptionUntil >= today);
}

export function activeLoad(projects: Project[], today: string): number {
  return projects.filter(p => countsTowardWip(p, today)).length;
}

export function isOverLimit(projects: Project[], today: string, limit: number): boolean {
  return activeLoad(projects, today) > limit;
}

export type ActivateChoice =
  | { kind: 'queue' }
  | { kind: 'swap'; demoteId: string; demoteTo: 'MAINTAIN' | 'QUEUED' }
  | { kind: 'exception'; until: string };

export interface StopInfo {
  reason: string;
  reviewDate?: string;
  resumeCondition?: string;
}

export type StatusError = 'NOT_FOUND' | 'WIP_FULL' | 'BAD_SWAP' | 'BAD_EXCEPTION_DATE' | 'STOP_REASON_REQUIRED';

export type StatusResult = { ok: true; projects: Project[] } | { ok: false; error: StatusError };

function withStatus(p: Project, to: ProjectStatus, now: string, extra: Partial<Project> = {}): Project {
  const next: Project = { ...p, status: to, updatedAt: now, ...extra };
  if (to !== 'ACTIVE') delete next.exceptionUntil;
  return next;
}

/**
 * 프로젝트 상태를 바꾼다. 활성 자리가 가득 찼을 때는 choice(대기열/교체/한시적 예외)가 있어야 한다.
 */
export function changeStatus(
  projects: Project[],
  id: string,
  to: ProjectStatus,
  today: string,
  limit: number,
  opts: { choice?: ActivateChoice; stop?: StopInfo; now?: string } = {},
): StatusResult {
  const now = opts.now ?? new Date().toISOString();
  const target = projects.find(p => p.id === id);
  if (!target) return { ok: false, error: 'NOT_FOUND' };
  const replace = (list: Project[], p: Project) => list.map(x => (x.id === p.id ? p : x));

  if (to === 'STOPPED') {
    const reason = opts.stop?.reason.trim();
    if (!reason) return { ok: false, error: 'STOP_REASON_REQUIRED' };
    return {
      ok: true,
      projects: replace(projects, withStatus(target, 'STOPPED', now, {
        stopReason: reason,
        reviewDate: opts.stop?.reviewDate || undefined,
        resumeCondition: opts.stop?.resumeCondition?.trim() || undefined,
      })),
    };
  }

  if (to !== 'ACTIVE') return { ok: true, projects: replace(projects, withStatus(target, to, now)) };

  // 이미 정식 활성이면 바꿀 것이 없다. (예외 기한이 지난 활성은 아래에서 다시 판단: 자리가 있으면 정식 활성, 없으면 선택)
  if (countsTowardWip(target, today) && !target.exceptionUntil) return { ok: true, projects };

  const others = projects.filter(p => p.id !== id);
  if (activeLoad(others, today) < limit) {
    const activated = withStatus(target, 'ACTIVE', now);
    delete activated.exceptionUntil;
    return { ok: true, projects: replace(projects, activated) };
  }

  const choice = opts.choice;
  if (!choice) return { ok: false, error: 'WIP_FULL' };

  switch (choice.kind) {
    case 'queue':
      return { ok: true, projects: replace(projects, withStatus(target, 'QUEUED', now)) };
    case 'swap': {
      const demote = others.find(p => p.id === choice.demoteId);
      if (!demote || !countsTowardWip(demote, today)) return { ok: false, error: 'BAD_SWAP' };
      const activated = withStatus(target, 'ACTIVE', now);
      delete activated.exceptionUntil;
      return { ok: true, projects: replace(replace(projects, withStatus(demote, choice.demoteTo, now)), activated) };
    }
    case 'exception':
      if (!choice.until || choice.until < today) return { ok: false, error: 'BAD_EXCEPTION_DATE' };
      return { ok: true, projects: replace(projects, withStatus(target, 'ACTIVE', now, { exceptionUntil: choice.until })) };
  }
}
