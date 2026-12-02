export type ProjectStatus = 'ACTIVE' | 'MAINTAIN' | 'QUEUED' | 'INCUBATE' | 'DONE' | 'STOPPED';

export const STATUS_LABEL: Record<ProjectStatus, string> = {
  ACTIVE: '집중',
  MAINTAIN: '유지',
  QUEUED: '대기',
  INCUBATE: '숙성',
  DONE: '완료',
  STOPPED: '중단',
};

export const STATUS_ORDER: ProjectStatus[] = ['ACTIVE', 'MAINTAIN', 'QUEUED', 'INCUBATE', 'DONE', 'STOPPED'];

export interface Project {
  id: string;
  name: string;
  field: string;
  purpose: string;
  doneCriteria: string;
  deadline?: string; // YYYY-MM-DD
  nextAction: string;
  status: ProjectStatus;
  /** 한시적 예외로 활성화된 경우, 이 날짜(포함)까지는 WIP 제한에 세지 않는다. */
  exceptionUntil?: string;
  stopReason?: string;
  reviewDate?: string;
  resumeCondition?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Goal {
  id: string;
  date: string; // YYYY-MM-DD
  text: string;
  projectId?: string;
  done: boolean;
}

export type BlockKind = 'work' | 'fixed' | 'leisure' | 'sleep' | 'exercise' | 'rest';

export const BLOCK_LABEL: Record<BlockKind, string> = {
  work: '작업',
  fixed: '고정 일정',
  leisure: '여가',
  sleep: '수면',
  exercise: '운동',
  rest: '휴식',
};

/** 이 종류의 블록과 겹치게 다른 블록을 넣을 수 없다(수면·여가를 몰래 줄이지 않는다). */
export const PROTECTED_KINDS: BlockKind[] = ['sleep', 'leisure'];

export interface Block {
  id: string;
  date: string;
  start: string; // HH:MM
  end: string; // HH:MM, start 보다 커야 함(자정 넘는 블록은 둘로 나눈다)
  title: string;
  kind: BlockKind;
  projectId?: string;
  doneCriteria?: string;
  /** 블록을 끝냈다고 누른 시각(ISO). 일정 시각은 그대로 두고 홈의 "지금·남은 일정"에서만 뺀다. */
  doneAt?: string;
}

export type InboxStatus = 'new' | 'linked' | 'queued' | 'dropped';

export interface InboxItem {
  id: string;
  text: string;
  createdAt: string;
  status: InboxStatus;
  projectId?: string;
}

export interface Retro {
  date: string;
  done: string;
  notDoneReasons: string;
  firstAction: string;
  updatedAt: string;
}

export interface Budget {
  sleep: number;
  fixed: number;
  meals: number;
  leisure: number;
  exercise: number;
  buffer: number;
  /** 남은 작업 시간 중 실제로 계획에 배정할 비율 (기획서 초기 정책 0.80~0.85) */
  planRatio: number;
}

export type Mode = 'exam' | 'research' | 'dev' | 'balance' | 'rest';

export const MODE_LABEL: Record<Mode, string> = {
  exam: '시험 집중',
  research: '연구',
  dev: '개발',
  balance: '균형',
  rest: '휴식',
};

export interface Settings {
  mode: Mode;
  wipLimit: number;
}

export interface DB {
  version: 1;
  projects: Project[];
  goals: Goal[];
  blocks: Block[];
  inbox: InboxItem[];
  retros: Retro[];
  budget: Budget;
  settings: Settings;
}

export function emptyDB(): DB {
  return {
    version: 1,
    projects: [],
    goals: [],
    blocks: [],
    inbox: [],
    retros: [],
    budget: { sleep: 8.5, fixed: 9, meals: 2, leisure: 2, exercise: 0.5, buffer: 0.5, planRatio: 0.85 },
    settings: { mode: 'balance', wipLimit: 3 },
  };
}
