// AI(Claude Code)용 원격 MCP 서버: POST /mcp, Streamable HTTP, 상태 없음, JSON 응답만. 설계: docs/ai-mcp.md
// 화면과 같은 업무 규칙(src/lib/*)을 그대로 쓴다. node: 모듈을 쓰지 않는다.
import {
  BLOCK_LABEL, MODE_LABEL, STATUS_LABEL,
  type Block, type BlockKind, type DB, type Goal, type InboxItem, type InboxStatus, type Mode, type Project, type ProjectStatus, type Retro,
} from '../src/lib/types.ts';
import { activeLoad, changeStatus, type ActivateChoice } from '../src/lib/wip.ts';
import { checkBlock } from '../src/lib/schedule.ts';
import { MAX_GOALS } from '../src/lib/goals.ts';
import { upsertRetro } from '../src/lib/retro.ts';
import { isValidDB } from './validate.ts';
import { config, defaultDeps, json, readLimited, type Deps } from './auth.ts';
import { current, saveDb, type Env } from './cf.ts';

const BODY_MAX = 256 * 1024;
const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const LATEST = VERSIONS[0];
const SERVER_VERSION = '1.0.0';
const MAX_CHANGES = 50;
const MAX_RANGE_DAYS = 62;
const TEXT_MAX = 2000;

const STATUSES = Object.keys(STATUS_LABEL) as ProjectStatus[];
const KINDS = Object.keys(BLOCK_LABEL) as BlockKind[];
const MODES = Object.keys(MODE_LABEL) as Mode[];
const INBOX_STATUSES: InboxStatus[] = ['new', 'linked', 'queued', 'dropped'];

// ── 시간(KST 고정, 서머타임 없음) ───────────────────────────────────
export function kstNow(ms: number): { today: string; time: string; iso: string } {
  const k = new Date(ms + 9 * 3600_000).toISOString();
  return { today: k.slice(0, 10), time: k.slice(11, 16), iso: new Date(ms).toISOString() };
}
function isDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
function shiftDate(s: string, n: number): string {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400_000);

// ── 도구 오류 ─────────────────────────────────────────────────────
class ToolError extends Error {}
// 함수 선언이어야 TS가 이 호출 뒤를 도달 불가로 좁힌다.
function fail(msg: string): never {
  throw new ToolError(msg);
}

// ── 칸 검사 ───────────────────────────────────────────────────────
type Fields = Record<string, unknown>;
function onlyKeys(f: Fields, allowed: string[], what: string) {
  const bad = Object.keys(f).filter(k => !allowed.includes(k));
  if (bad.length) fail(`${what}: 모르는 칸 ${bad.join(', ')}. 쓸 수 있는 칸: ${allowed.join(', ')}`);
}
function text(v: unknown, name: string, required = false): string {
  if (typeof v !== 'string') fail(`${name}은(는) 문자열이어야 합니다.`);
  const s = (v as string).trim();
  if (required && !s) fail(`${name}이(가) 비었습니다.`);
  if (s.length > TEXT_MAX) fail(`${name}이(가) ${TEXT_MAX}자를 넘습니다.`);
  return s;
}
function date(v: unknown, name: string): string {
  if (!isDate(v)) fail(`${name}은(는) YYYY-MM-DD 형식의 실제 날짜여야 합니다(받은 값: ${JSON.stringify(v)}).`);
  return v as string;
}
function bool(v: unknown, name: string): boolean {
  if (typeof v !== 'boolean') fail(`${name}은(는) true/false 여야 합니다.`);
  return v as boolean;
}
function oneOf<T extends string>(v: unknown, list: readonly T[], name: string): T {
  if (typeof v !== 'string' || !list.includes(v as T)) fail(`${name}은(는) ${list.join(' | ')} 중 하나여야 합니다.`);
  return v as T;
}
const isEmpty = (v: unknown) => v === undefined || v === null || v === '';

// ── 변경 적용 ─────────────────────────────────────────────────────
export interface Change {
  action?: unknown;
  type?: unknown;
  id?: unknown;
  fields?: unknown;
  activate?: unknown;
}
interface Applied { index: number; type: string; action: string; id?: string; note?: string }
export interface ApplyResult { db: DB; applied: Applied[]; warnings: string[] }

/** 복사본에 순서대로 적용한다. 하나라도 틀리면 ToolError(몇 번째·왜). */
export function applyChanges(input: DB, changes: Change[], nowMs: number, newId: () => string = () => crypto.randomUUID()): ApplyResult {
  let db: DB = structuredClone(input);
  const { today, iso } = kstNow(nowMs);
  const created: (string | undefined)[] = [];
  const applied: Applied[] = [];
  const warnings: string[] = [];

  changes.forEach((c, i) => {
    const n = i + 1;
    try {
      if (!c || typeof c !== 'object' || Array.isArray(c)) fail('change는 객체여야 합니다.');
      const action = oneOf(c.action, ['add', 'update', 'delete'] as const, 'action');
      const type = oneOf(c.type, ['project', 'goal', 'block', 'inbox', 'retro', 'settings'] as const, 'type');
      if (c.fields !== undefined && (typeof c.fields !== 'object' || c.fields === null || Array.isArray(c.fields))) fail('fields는 객체여야 합니다.');
      const f: Fields = { ...((c.fields as Fields | undefined) ?? {}) };
      const ref = (v: unknown, name: string): string => {
        if (typeof v !== 'string' || !v) fail(`${name}이(가) 필요합니다.`);
        const m = /^\$(\d+)$/.exec(v as string);
        if (!m) return v as string;
        const k = Number(m[1]);
        const id = k >= 1 && k < n ? created[k - 1] : undefined;
        if (!id) fail(`${name} "${v}"는 이 묶음의 앞쪽 add만 가리킬 수 있습니다.`);
        return id as string;
      };
      const projectRef = (v: unknown): string | undefined => {
        if (isEmpty(v)) return undefined;
        const id = ref(v, 'projectId');
        if (!db.projects.some(p => p.id === id)) fail(`projectId ${id}인 프로젝트가 없습니다.`);
        return id;
      };
      const needId = <T extends { id: string }>(list: T[], what: string): T => {
        if (c.id === undefined) fail(`${what} ${action}에는 id가 필요합니다.`);
        const id = ref(c.id, 'id');
        const item = list.find(x => x.id === id);
        if (!item) fail(`id ${id}인 ${what}이(가) 없습니다. lifeos_read로 먼저 확인하세요.`);
        return item as T;
      };
      if (action === 'add' && c.id !== undefined) fail('add에는 id를 주지 않습니다(서버가 만듭니다).');
      if (c.activate !== undefined && !(type === 'project' && action === 'update')) fail('activate는 project update에만 씁니다.');
      let id: string | undefined;
      let note: string | undefined;

      switch (type) {
        case 'project': {
          const BASIC = ['name', 'field', 'purpose', 'doneCriteria', 'deadline', 'nextAction'];
          const patchBasic = (p: Project) => {
            if ('name' in f) p.name = text(f.name, 'name', true);
            for (const k of ['field', 'purpose', 'doneCriteria', 'nextAction'] as const) if (k in f) p[k] = isEmpty(f[k]) ? '' : text(f[k], k);
            if ('deadline' in f) {
              if (isEmpty(f.deadline)) delete p.deadline;
              else p.deadline = date(f.deadline, 'deadline');
            }
          };
          if (action === 'add') {
            onlyKeys(f, BASIC, 'project add');
            if (!('name' in f)) fail('project add에는 name이 필요합니다.');
            const p: Project = { id: newId(), name: '', field: '', purpose: '', doneCriteria: '', nextAction: '', status: 'QUEUED', createdAt: iso, updatedAt: iso };
            patchBasic(p);
            db.projects = [...db.projects, p];
            id = p.id;
            note = '대기(QUEUED)로 만들었습니다. 활성화하려면 update로 status: ACTIVE.';
          } else if (action === 'update') {
            onlyKeys(f, [...BASIC, 'status', 'stopReason', 'reviewDate', 'resumeCondition'], 'project update');
            const before = needId(db.projects, '프로젝트');
            const p = { ...before };
            id = p.id;
            patchBasic(p);
            if (JSON.stringify(p) !== JSON.stringify(before)) p.updatedAt = iso; // 바뀐 게 없으면 저장도 안 하게
            db.projects = db.projects.map(x => (x.id === p.id ? p : x));
            const stopKeys = ['stopReason', 'reviewDate', 'resumeCondition'].filter(k => k in f);
            const sameStatus = 'status' in f && f.status === p.status && f.status !== 'STOPPED' && f.status !== 'ACTIVE';
            if (sameStatus) {
              if (stopKeys.length) fail(`${stopKeys.join(', ')}는 status: STOPPED와 함께만 씁니다.`);
              if (c.activate !== undefined) fail('activate는 status: ACTIVE와 함께만 씁니다.');
            } else if ('status' in f) {
              const to = oneOf(f.status, STATUSES, 'status');
              if (stopKeys.length && to !== 'STOPPED') fail(`${stopKeys.join(', ')}는 status: STOPPED와 함께만 씁니다.`);
              const choice = to === 'ACTIVE' ? parseActivate(c.activate, ref) : undefined;
              if (to !== 'ACTIVE' && c.activate !== undefined) fail('activate는 status: ACTIVE와 함께만 씁니다.');
              const r = changeStatus(db.projects, p.id, to, today, db.settings.wipLimit, {
                choice,
                now: iso,
                stop: to === 'STOPPED'
                  ? {
                      reason: 'stopReason' in f ? text(f.stopReason, 'stopReason') : '',
                      reviewDate: 'reviewDate' in f && !isEmpty(f.reviewDate) ? date(f.reviewDate, 'reviewDate') : undefined,
                      resumeCondition: 'resumeCondition' in f && !isEmpty(f.resumeCondition) ? text(f.resumeCondition, 'resumeCondition') : undefined,
                    }
                  : undefined,
              });
              if (!r.ok) fail(statusError(r.error, db, today));
              db.projects = r.projects;
              const after = db.projects.find(x => x.id === p.id)!;
              if (to === 'ACTIVE' && after.status === 'QUEUED') note = '활성 자리가 없어 대기열(QUEUED)로 보냈습니다.';
              else if (after.exceptionUntil) note = `한시적 예외로 ${after.exceptionUntil}까지 활성(WIP에 안 셈).`;
            } else if (stopKeys.length) {
              fail(`${stopKeys.join(', ')}는 status: STOPPED와 함께만 씁니다.`);
            } else if (c.activate !== undefined) {
              fail('activate는 status: ACTIVE와 함께만 씁니다.');
            }
          } else {
            onlyKeys(f, [], 'project delete');
            const p = needId(db.projects, '프로젝트');
            id = p.id;
            db = {
              ...db,
              projects: db.projects.filter(x => x.id !== p.id),
              goals: db.goals.map(g => (g.projectId === p.id ? withoutProject(g) : g)),
              blocks: db.blocks.map(b => (b.projectId === p.id ? withoutProject(b) : b)),
              inbox: db.inbox.map(x => (x.projectId === p.id ? { ...withoutProject(x), status: x.status === 'linked' ? 'new' : x.status } : x)),
            };
          }
          break;
        }

        case 'goal': {
          const KEYS = ['text', 'date', 'projectId', 'done'];
          const countOn = (d: string, exceptId?: string) => db.goals.filter(g => g.date === d && g.id !== exceptId).length;
          if (action === 'add') {
            onlyKeys(f, KEYS, 'goal add');
            if (!('text' in f)) fail('goal add에는 text가 필요합니다.');
            const g: Goal = { id: newId(), date: 'date' in f ? date(f.date, 'date') : today, text: text(f.text, 'text', true), done: 'done' in f ? bool(f.done, 'done') : false };
            const pid = projectRef(f.projectId);
            if (pid) g.projectId = pid;
            if (countOn(g.date) >= MAX_GOALS) fail(`${g.date}에는 이미 목표가 ${MAX_GOALS}개입니다(하루 최대 ${MAX_GOALS}개). 하나를 지우거나 다른 날로.`);
            db.goals = [...db.goals, g];
            id = g.id;
          } else if (action === 'update') {
            onlyKeys(f, KEYS, 'goal update');
            const g = { ...needId(db.goals, '목표') };
            id = g.id;
            if ('text' in f) g.text = text(f.text, 'text', true);
            if ('done' in f) g.done = bool(f.done, 'done');
            if ('projectId' in f) {
              const pid = projectRef(f.projectId);
              if (pid) g.projectId = pid;
              else delete g.projectId;
            }
            if ('date' in f) {
              g.date = date(f.date, 'date');
              if (countOn(g.date, g.id) >= MAX_GOALS) fail(`${g.date}에는 이미 목표가 ${MAX_GOALS}개입니다.`);
            }
            db.goals = db.goals.map(x => (x.id === g.id ? g : x));
          } else {
            onlyKeys(f, [], 'goal delete');
            const g = needId(db.goals, '목표');
            id = g.id;
            db.goals = db.goals.filter(x => x.id !== g.id);
          }
          break;
        }

        case 'block': {
          const KEYS = ['date', 'start', 'end', 'title', 'kind', 'projectId', 'doneCriteria', 'done'];
          const patch = (b: Block) => {
            if ('date' in f) b.date = date(f.date, 'date');
            if ('start' in f) b.start = text(f.start, 'start', true);
            if ('end' in f) b.end = text(f.end, 'end', true);
            if ('kind' in f) b.kind = oneOf(f.kind, KINDS, 'kind');
            if ('title' in f) b.title = isEmpty(f.title) ? '' : text(f.title, 'title');
            if (!b.title) b.title = BLOCK_LABEL[b.kind];
            if ('doneCriteria' in f) {
              if (isEmpty(f.doneCriteria)) delete b.doneCriteria;
              else b.doneCriteria = text(f.doneCriteria, 'doneCriteria');
            }
            if ('projectId' in f) {
              const pid = projectRef(f.projectId);
              if (pid) b.projectId = pid;
              else delete b.projectId;
            }
            if ('done' in f) {
              if (bool(f.done, 'done')) b.doneAt = b.doneAt ?? iso;
              else delete b.doneAt;
            }
            const r = checkBlock(db.blocks, b);
            if (!r.ok) {
              if (r.error === 'BAD_TIME') fail(`시각은 HH:MM(00:00~23:59, 끝은 24:00까지)이고 end가 start보다 늦어야 합니다(받은 값 ${b.start}~${b.end}). 자정을 넘으면 두 블록으로 나누세요.`);
              const other = db.blocks.find(x => x.id === r.conflictId);
              const desc = other ? `「${other.title}」 ${other.start}~${other.end} (${BLOCK_LABEL[other.kind]}, id ${other.id})` : r.conflictId;
              fail(r.error === 'PROTECTED_OVERLAP'
                ? `수면·여가 블록과 겹칠 수 없습니다: ${desc}. 수면·여가를 줄이지 말고 다른 시간을 고르세요.`
                : `같은 시간에 이미 블록이 있습니다: ${desc}. 시간을 옮기거나 그 블록을 먼저 바꾸세요.`);
            }
          };
          if (action === 'add') {
            onlyKeys(f, KEYS, 'block add');
            if (!('start' in f) || !('end' in f)) fail('block add에는 start와 end가 필요합니다.');
            const b: Block = { id: newId(), date: today, start: '', end: '', title: '', kind: 'work' };
            patch(b);
            db.blocks = [...db.blocks, b];
            id = b.id;
          } else if (action === 'update') {
            onlyKeys(f, KEYS, 'block update');
            const b = { ...needId(db.blocks, '블록') };
            id = b.id;
            patch(b);
            db.blocks = db.blocks.map(x => (x.id === b.id ? b : x));
          } else {
            onlyKeys(f, [], 'block delete');
            const b = needId(db.blocks, '블록');
            id = b.id;
            db.blocks = db.blocks.filter(x => x.id !== b.id);
          }
          break;
        }

        case 'inbox': {
          const KEYS = ['text', 'status', 'projectId'];
          const patch = (x: InboxItem) => {
            if ('text' in f) x.text = text(f.text, 'text', true);
            if ('status' in f) x.status = oneOf(f.status, INBOX_STATUSES, 'status');
            if ('projectId' in f) {
              const pid = projectRef(f.projectId);
              if (pid) x.projectId = pid;
              else delete x.projectId;
            }
            if (x.status === 'linked' && !x.projectId) fail('status: linked에는 projectId가 필요합니다.');
            if (x.status !== 'linked') delete x.projectId;
          };
          if (action === 'add') {
            onlyKeys(f, KEYS, 'inbox add');
            if (!('text' in f)) fail('inbox add에는 text가 필요합니다.');
            const x: InboxItem = { id: newId(), text: '', createdAt: iso, status: 'new' };
            patch(x);
            db.inbox = [...db.inbox, x];
            id = x.id;
          } else if (action === 'update') {
            onlyKeys(f, KEYS, 'inbox update');
            const x = { ...needId(db.inbox, '받은편지함 항목') };
            id = x.id;
            patch(x);
            db.inbox = db.inbox.map(y => (y.id === x.id ? x : y));
          } else {
            onlyKeys(f, [], 'inbox delete');
            const x = needId(db.inbox, '받은편지함 항목');
            id = x.id;
            db.inbox = db.inbox.filter(y => y.id !== x.id);
          }
          break;
        }

        case 'retro': {
          if (c.id !== undefined) fail('retro는 id 대신 fields.date로 고릅니다.');
          const d = 'date' in f ? date(f.date, 'date') : today;
          if (action === 'delete') {
            onlyKeys(f, ['date'], 'retro delete');
            if (!db.retros.some(r => r.date === d)) fail(`${d} 회고가 없습니다.`);
            db.retros = db.retros.filter(r => r.date !== d);
          } else {
            onlyKeys(f, ['date', 'did', 'notDoneReasons', 'firstAction'], `retro ${action}`);
            const old = db.retros.find(r => r.date === d);
            if (action === 'update' && !old) fail(`${d} 회고가 없습니다. add로 새로 쓰세요.`);
            const r: Retro = {
              date: d,
              done: 'did' in f ? (isEmpty(f.did) ? '' : text(f.did, 'did')) : old?.done ?? '',
              notDoneReasons: 'notDoneReasons' in f ? (isEmpty(f.notDoneReasons) ? '' : text(f.notDoneReasons, 'notDoneReasons')) : old?.notDoneReasons ?? '',
              firstAction: 'firstAction' in f ? (isEmpty(f.firstAction) ? '' : text(f.firstAction, 'firstAction')) : old?.firstAction ?? '',
              updatedAt: iso,
            };
            const same = old && old.done === r.done && old.notDoneReasons === r.notDoneReasons && old.firstAction === r.firstAction;
            if (!same) db.retros = upsertRetro(db.retros, r);
          }
          note = d;
          break;
        }

        case 'settings': {
          if (action !== 'update') fail('settings는 update만 됩니다.');
          if (c.id !== undefined) fail('settings에는 id가 없습니다.');
          onlyKeys(f, ['mode', 'wipLimit'], 'settings update');
          const s = { ...db.settings };
          if ('mode' in f) s.mode = oneOf(f.mode, MODES, 'mode');
          if ('wipLimit' in f) {
            if (typeof f.wipLimit !== 'number' || !Number.isInteger(f.wipLimit) || f.wipLimit < 1 || f.wipLimit > 10) fail('wipLimit은 1~10 정수여야 합니다.');
            s.wipLimit = f.wipLimit as number;
            const load = activeLoad(db.projects, today);
            if (load > s.wipLimit) warnings.push(`활성 프로젝트가 ${load}개라 새 제한 ${s.wipLimit}개를 넘습니다. 일부를 유지·대기로 옮기는 것을 권합니다.`);
          }
          db.settings = s;
          break;
        }
      }
      created[i] = action === 'add' ? id : undefined;
      applied.push({ index: n, type, action, ...(id ? { id } : {}), ...(note ? { note } : {}) });
    } catch (e) {
      if (e instanceof ToolError) throw new ToolError(`${n}번째 change에서 멈춤(아무것도 저장하지 않음): ${e.message}`);
      throw e;
    }
  });
  return { db, applied, warnings };
}

function withoutProject<T extends { projectId?: string }>(x: T): T {
  const y = { ...x };
  delete y.projectId;
  return y;
}

function parseActivate(v: unknown, ref: (v: unknown, name: string) => string): ActivateChoice | undefined {
  if (v === undefined) return undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) fail('activate는 객체여야 합니다.');
  const a = v as Record<string, unknown>;
  const kind = oneOf(a.kind, ['queue', 'swap', 'exception'] as const, 'activate.kind');
  if (kind === 'queue') {
    onlyKeys(a, ['kind'], 'activate');
    return { kind };
  }
  if (kind === 'swap') {
    onlyKeys(a, ['kind', 'demoteId', 'demoteTo'], 'activate');
    return { kind, demoteId: ref(a.demoteId, 'activate.demoteId'), demoteTo: oneOf(a.demoteTo, ['MAINTAIN', 'QUEUED'] as const, 'activate.demoteTo') };
  }
  onlyKeys(a, ['kind', 'until'], 'activate');
  return { kind, until: date(a.until, 'activate.until') };
}

function statusError(e: string, db: DB, today: string): string {
  if (e === 'WIP_FULL') {
    const act = db.projects.filter(p => p.status === 'ACTIVE' && !(p.exceptionUntil && p.exceptionUntil >= today));
    return `활성 자리가 가득 찼습니다(제한 ${db.settings.wipLimit}개). 지금 활성: ${act.map(p => `「${p.name}」(${p.id})`).join(', ')}. ` +
      'activate로 고르세요: {kind:"queue"} 대기열로 / {kind:"swap", demoteId, demoteTo:"MAINTAIN"|"QUEUED"} 하나를 내리고 교체 / {kind:"exception", until:"YYYY-MM-DD"} 그날까지 한시적 예외. 사용자에게 먼저 물어보는 것을 권합니다.';
  }
  return {
    NOT_FOUND: '프로젝트가 없습니다.',
    BAD_SWAP: 'swap의 demoteId는 지금 활성(WIP에 세는) 프로젝트여야 합니다.',
    BAD_EXCEPTION_DATE: '예외 기한(until)은 오늘 이후여야 합니다.',
    STOP_REASON_REQUIRED: 'STOPPED로 바꾸려면 stopReason(그만두는 이유)이 필요합니다.',
  }[e] ?? e;
}

// ── 읽기 ─────────────────────────────────────────────────────────
export function readView(db: DB, args: Record<string, unknown>, nowMs: number) {
  onlyKeys(args, ['from', 'to', 'include_closed'], 'lifeos_read');
  const { today, time } = kstNow(nowMs);
  const from = 'from' in args ? date(args.from, 'from') : shiftDate(today, -1);
  const to = 'to' in args ? date(args.to, 'to') : shiftDate(today, 7);
  if (to < from) fail('to가 from보다 앞입니다.');
  if (dayDiff(from, to) > MAX_RANGE_DAYS) fail(`범위는 최대 ${MAX_RANGE_DAYS}일입니다.`);
  const closed = 'include_closed' in args ? bool(args.include_closed, 'include_closed') : false;
  const inRange = (d: string) => d >= from && d <= to;
  return {
    today,
    now: time,
    timezone: 'Asia/Seoul',
    range: { from, to },
    settings: { mode: db.settings.mode, modeLabel: MODE_LABEL[db.settings.mode] ?? db.settings.mode, wipLimit: db.settings.wipLimit },
    wip: { active: activeLoad(db.projects, today), limit: db.settings.wipLimit },
    budget: db.budget,
    projects: db.projects
      .filter(p => closed || (p.status !== 'DONE' && p.status !== 'STOPPED'))
      .map(p => ({ ...p, statusLabel: STATUS_LABEL[p.status] })),
    goals: db.goals.filter(g => inRange(g.date)).sort((a, b) => a.date.localeCompare(b.date)),
    blocks: db.blocks
      .filter(b => inRange(b.date))
      .sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start))
      .map(b => ({ ...b, kindLabel: BLOCK_LABEL[b.kind], done: !!b.doneAt })),
    inbox: db.inbox.filter(x => closed || x.status === 'new' || x.status === 'queued'),
    retros: db.retros
      .filter(r => inRange(r.date))
      .map(({ done, ...r }) => ({ ...r, did: done })),
  };
}

// ── 도구 정의 ─────────────────────────────────────────────────────
const INSTRUCTIONS = `LIFE OS는 아성의 개인 일정·프로젝트 관리 앱이다. 시간은 모두 한국 시간(KST).
- 먼저 lifeos_read로 오늘 상황을 보고, 바꿀 때는 lifeos_change 한 번에 여러 change를 묶는다(전부 아니면 전무).
- 규칙: 활성(ACTIVE) 프로젝트는 wipLimit개까지(넘으면 activate로 선택 — 사용자에게 물을 것), 하루 목표 최대 3개, 수면·여가 블록과 겹치는 블록 금지, 블록은 하루 안(HH:MM, 자정 넘으면 둘로).
- 새 프로젝트는 대기(QUEUED)로 시작. 같은 묶음의 앞쪽 add가 만든 id는 "$번호"로 가리킨다.
- 생각·할 일을 빨리 적을 땐 lifeos_capture.
- 삭제는 되돌리기 어렵다. 프로젝트를 그만둘 땐 delete 대신 status: STOPPED + stopReason을 권한다.`;

const CHANGE_DESC = `여러 변경을 순서대로, 전부 아니면 전무로 저장한다. change = {action, type, id?, fields?, activate?}.
type별 fields:
- project: name(add 필수), field, purpose, doneCriteria, deadline("YYYY-MM-DD", ""/null이면 기한 없음), nextAction. update에서 status(${STATUSES.join('|')}: 집중|유지|대기|숙성|완료|중단), STOPPED면 stopReason 필수(+reviewDate, resumeCondition). ACTIVE인데 자리가 없으면 activate {kind:"queue"} | {kind:"swap", demoteId, demoteTo:"MAINTAIN"|"QUEUED"} | {kind:"exception", until}.
- goal: text(add 필수), date(기본 오늘), projectId, done(true/false). 하루 최대 3개.
- block: date(기본 오늘), start·end("HH:MM", add 필수), title, kind(${KINDS.join('|')}, 기본 work), projectId, doneCriteria, done(true면 끝냄 표시).
- inbox: text(add 필수), status(new|linked|queued|dropped, linked면 projectId 필수).
- retro: id 없이 fields.date(기본 오늘)로 고름. did(한 일), notDoneReasons, firstAction. update는 준 칸만 바꿈.
- settings: update만, id 없음. mode(${MODES.join('|')}), wipLimit(1~10).
id·projectId·activate.demoteId에 "$2"처럼 쓰면 이 묶음 2번째 add가 만든 id.
예: [{"action":"add","type":"project","fields":{"name":"논문 초안","deadline":"2026-12-20"}},{"action":"update","type":"project","id":"$1","fields":{"status":"ACTIVE"}},{"action":"add","type":"block","fields":{"date":"2026-12-03","start":"09:00","end":"11:00","title":"초안 쓰기","projectId":"$1"}}]`;

const TOOLS = [
  {
    name: 'lifeos_read',
    title: 'LIFE OS 읽기',
    description: '오늘 날짜·지금 시각(KST), 설정, WIP, 프로젝트(기본: 완료·중단 제외), 범위 안 목표·블록·회고, 받은편지함(기본: new·queued)을 돌려준다. 범위 기본은 어제~7일 뒤, 최대 62일.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'YYYY-MM-DD (기본 어제)' },
        to: { type: 'string', description: 'YYYY-MM-DD (기본 7일 뒤)' },
        include_closed: { type: 'boolean', description: '완료·중단 프로젝트와 처리된 받은편지함까지' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: 'lifeos_change',
    title: 'LIFE OS 바꾸기',
    description: CHANGE_DESC,
    inputSchema: {
      type: 'object',
      properties: {
        changes: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_CHANGES,
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['add', 'update', 'delete'] },
              type: { type: 'string', enum: ['project', 'goal', 'block', 'inbox', 'retro', 'settings'] },
              id: { type: 'string', description: 'update·delete 대상(retro·settings 제외). "$번호" 가능' },
              fields: { type: 'object', description: 'type별 칸(설명 참고)' },
              activate: { type: 'object', description: 'project status: ACTIVE인데 자리가 없을 때만' },
            },
            required: ['action', 'type'],
            additionalProperties: false,
          },
        },
      },
      required: ['changes'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  {
    name: 'lifeos_capture',
    title: '받은편지함에 적기',
    description: '생각·할 일·아이디어 하나를 받은편지함(new)에 빠르게 넣는다. 정리는 나중에.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string', description: '적을 내용' } },
      required: ['text'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  },
];

// ── 도구 실행 ─────────────────────────────────────────────────────
type ToolResult = { content: { type: 'text'; text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
const ok = (data: Record<string, unknown>): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
const toolErr = (msg: string): ToolResult => ({ content: [{ type: 'text', text: msg }], isError: true });

async function runChange(env: Env, email: string, changes: Change[], deps: Deps): Promise<ToolResult> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { rev, db } = await current(env, email);
    const r = applyChanges(db, changes, deps.now());
    if (JSON.stringify(r.db) === JSON.stringify(db)) return ok({ saved: false, reason: '바뀐 것이 없습니다.', applied: r.applied, warnings: r.warnings });
    if (!isValidDB(r.db)) return toolErr('결과 데이터 형식이 맞지 않아 저장하지 않았습니다.');
    const s = await saveDb(env, email, rev, r.db, deps.now());
    if (s === 'OK') return ok({ saved: true, applied: r.applied, warnings: r.warnings });
    if (s === 'TOO_LARGE') return toolErr('저장하면 900KB를 넘어 저장하지 않았습니다. 오래된 블록·받은편지함을 정리하세요.');
  }
  return toolErr('다른 곳(화면 등)에서 계속 저장 중이라 저장하지 못했습니다. 잠시 뒤 다시 시도하세요.');
}

async function callTool(env: Env, email: string, name: unknown, args: Record<string, unknown>, deps: Deps): Promise<ToolResult> {
  try {
    if (name === 'lifeos_read') {
      const { db } = await current(env, email);
      return ok(readView(db, args, deps.now()));
    }
    if (name === 'lifeos_change') {
      onlyKeys(args, ['changes'], 'lifeos_change');
      const ch = args.changes;
      if (!Array.isArray(ch) || ch.length < 1 || ch.length > MAX_CHANGES) fail(`changes는 1~${MAX_CHANGES}개 배열이어야 합니다.`);
      return await runChange(env, email, ch as Change[], deps);
    }
    if (name === 'lifeos_capture') {
      onlyKeys(args, ['text'], 'lifeos_capture');
      return await runChange(env, email, [{ action: 'add', type: 'inbox', fields: { text: args.text } }], deps);
    }
  } catch (e) {
    if (e instanceof ToolError) return toolErr(e.message);
    throw e;
  }
  throw new RpcError(-32602, `모르는 도구: ${String(name)}`);
}

// ── JSON-RPC / HTTP ──────────────────────────────────────────────
class RpcError extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}
type Id = string | number | null;
const rpc = (id: Id, result: unknown, status = 200) => json(status, { jsonrpc: '2.0', id, result });
const rpcErr = (id: Id, code: number, message: string, status = 200) => json(status, { jsonrpc: '2.0', id, error: { code, message } });

async function sha256Hex(s: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
  return [...h].map(b => b.toString(16).padStart(2, '0')).join('');
}

const TOKEN_RE = /^bearer\s+(lfo_[A-Za-z0-9_-]{43})$/i;
const unauthorized = () => json(401, { error: 'BAD_TOKEN' }, { 'WWW-Authenticate': 'Bearer realm="lifeos"' });

export async function handleMcp(request: Request, env: Env, deps: Deps = defaultDeps): Promise<Response> {
  try {
    if (request.method !== 'POST') return json(405, { error: 'METHOD_NOT_ALLOWED' }, { Allow: 'POST' });
    const origin = request.headers.get('Origin');
    if (origin !== null && origin !== new URL(request.url).origin) return json(403, { error: 'BAD_ORIGIN' });
    const cfg = config(env);
    if (!cfg || !env.DB) return json(500, { error: 'NOT_CONFIGURED' });

    const m = TOKEN_RE.exec((request.headers.get('Authorization') ?? '').trim());
    if (!m) return unauthorized();
    const hash = await sha256Hex(m[1]);
    const row = await env.DB.prepare('SELECT email, last_used_at FROM ai_tokens WHERE hash = ?1').bind(hash)
      .first<{ email: string; last_used_at: string | null }>();
    if (!row) return unauthorized();
    const email = String(row.email).toLowerCase();
    if (!cfg.allowed.has(email)) return unauthorized();
    const nowMs = deps.now();
    if (!row.last_used_at || nowMs - Date.parse(row.last_used_at) > 3600_000) {
      try {
        await env.DB.prepare('UPDATE ai_tokens SET last_used_at = ?1 WHERE hash = ?2').bind(new Date(nowMs).toISOString(), hash).run();
      } catch {
        /* 사용 시각 기록 실패는 요청을 막지 않는다 */
      }
    }

    const pv = request.headers.get('MCP-Protocol-Version');
    if (pv !== null && !VERSIONS.includes(pv)) return rpcErr(null, -32600, `지원하지 않는 MCP-Protocol-Version: ${pv}`, 400);
    if (!(request.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) return json(415, { error: 'JSON_REQUIRED' });
    const raw = await readLimited(request, BODY_MAX);
    if (raw === null) return json(413, { error: 'TOO_LARGE' });

    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      return rpcErr(null, -32700, 'Parse error', 400);
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || (msg as { jsonrpc?: unknown }).jsonrpc !== '2.0') {
      return rpcErr(null, -32600, 'Invalid Request', 400);
    }
    const { id, method, params } = msg as { id?: unknown; method?: unknown; params?: unknown };
    if (method === undefined) return new Response(null, { status: 202 }); // 클라이언트의 응답 메시지
    if (typeof method !== 'string') return rpcErr(null, -32600, 'Invalid Request', 400);
    if (id === undefined) return new Response(null, { status: 202 }); // 알림
    if (typeof id !== 'string' && typeof id !== 'number') return rpcErr(null, -32600, 'Invalid Request', 400);
    const p = (params && typeof params === 'object' && !Array.isArray(params) ? params : {}) as Record<string, unknown>;

    try {
      switch (method) {
        case 'initialize': {
          const want = typeof p.protocolVersion === 'string' ? p.protocolVersion : LATEST;
          return rpc(id, {
            protocolVersion: VERSIONS.includes(want) ? want : LATEST,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'lifeos', title: 'LIFE OS', version: SERVER_VERSION },
            instructions: INSTRUCTIONS,
          });
        }
        case 'ping':
          return rpc(id, {});
        case 'tools/list':
          return rpc(id, { tools: TOOLS });
        case 'tools/call': {
          const args = p.arguments === undefined ? {} : p.arguments;
          if (!args || typeof args !== 'object' || Array.isArray(args)) throw new RpcError(-32602, 'arguments는 객체여야 합니다.');
          return rpc(id, await callTool(env, email, p.name, args as Record<string, unknown>, deps));
        }
        default:
          return rpcErr(id, -32601, `Method not found: ${method}`);
      }
    } catch (e) {
      if (e instanceof RpcError) return rpcErr(id, e.code, e.message);
      console.error('[lifeos-mcp]', e);
      return rpcErr(id, -32603, 'Internal error');
    }
  } catch (e) {
    console.error('[lifeos-mcp]', e);
    return json(500, { error: 'SERVER_ERROR' });
  }
}
