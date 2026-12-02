import { useEffect, useId, useState } from 'react';
import { activeLoad, changeStatus, countsTowardWip, isOverLimit, type ActivateChoice } from '../lib/wip.ts';
import { addDays, uid } from '../lib/date.ts';
import { STATUS_LABEL, STATUS_ORDER, type Project, type ProjectStatus } from '../lib/types.ts';
import { DDay, Modal, type ViewProps } from '../ui.tsx';

type Draft = Pick<Project, 'name' | 'field' | 'purpose' | 'doneCriteria' | 'deadline' | 'nextAction'>;
const EMPTY: Draft = { name: '', field: '', purpose: '', doneCriteria: '', deadline: '', nextAction: '' };

const STATUS_HELP: Record<ProjectStatus, string> = {
  ACTIVE: '지금 시간을 쓰는 프로젝트',
  MAINTAIN: '최소한의 유지만',
  QUEUED: '자리가 나면 시작',
  INCUBATE: '아이디어 숙성 중',
  DONE: '끝남',
  STOPPED: '중단 (이유·재검토일 보존)',
};

/** 기획서 '초기 분류 예시'. 실제 마감과 협업 요구에 맞게 고쳐 쓰는 출발점. */
const SAMPLE: [string, ProjectStatus, string?][] = [
  ['기말고사', 'ACTIVE'],
  ['KYPT', 'ACTIVE'],
  ['우수 R&E', 'ACTIVE'],
  ['학교 자원 원격 서비스', 'MAINTAIN'],
  ['사업화 계약', 'MAINTAIN'],
  ['대구마라톤 10km', 'MAINTAIN', '2027-02-28'],
  ['Mac Mini', 'QUEUED'],
  ['Unity', 'QUEUED'],
  ['비서 로봇', 'QUEUED'],
  ['학습 프로그램', 'QUEUED'],
  ['음원 발매', 'QUEUED'],
  ['음성 모델', 'INCUBATE'],
  ['사이트 추가 기능', 'INCUBATE'],
];

type Pending =
  | { kind: 'activate'; id: string }
  | { kind: 'stop'; id: string }
  | null;

export function Projects({ db, update, today }: ViewProps) {
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState('');
  const limit = db.settings.wipLimit;
  const load = activeLoad(db.projects, today);
  const over = isOverLimit(db.projects, today, limit);

  const now = () => new Date().toISOString();

  const applyStatus = (id: string, to: ProjectStatus, opts: Parameters<typeof changeStatus>[5] = {}) => {
    const r = changeStatus(db.projects, id, to, today, limit, opts);
    if (r.ok) {
      update(d => ({ ...d, projects: r.projects }));
      setPending(null);
      setError('');
      return;
    }
    if (r.error === 'WIP_FULL') setPending({ kind: 'activate', id });
    else if (r.error === 'STOP_REASON_REQUIRED') setPending({ kind: 'stop', id });
    else setError({ NOT_FOUND: '프로젝트를 찾을 수 없어요.', BAD_SWAP: '교체할 활성 프로젝트를 골라 주세요.', BAD_EXCEPTION_DATE: '예외 기한은 오늘 이후여야 해요.' }[r.error]);
  };

  const create = (e: React.SyntheticEvent) => {
    e.preventDefault();
    if (!draft.name.trim()) return;
    const p: Project = {
      ...draft,
      name: draft.name.trim(),
      deadline: draft.deadline || undefined,
      id: uid(),
      status: 'QUEUED',
      createdAt: now(),
      updatedAt: now(),
    };
    update(d => ({ ...d, projects: [...d.projects, p] }));
    setDraft(EMPTY);
    setAdding(false);
  };

  const loadSample = () => {
    const t = now();
    update(d => ({
      ...d,
      projects: [
        ...d.projects,
        ...SAMPLE.map(([name, status, deadline]) => ({
          id: uid(), name, field: '', purpose: '', doneCriteria: '', nextAction: '', status, deadline, createdAt: t, updatedAt: t,
        })),
      ],
    }));
  };

  const editProject = (id: string, patch: Partial<Project>) =>
    update(d => ({ ...d, projects: d.projects.map(p => (p.id === id ? { ...p, ...patch, updatedAt: now() } : p)) }));

  const remove = (p: Project) => {
    if (!confirm(`'${p.name}' 프로젝트를 삭제할까요? 되돌릴 수 없어요. (그만두는 거라면 '중단'을 쓰면 기록이 남아요)`)) return;
    update(d => ({
      ...d,
      projects: d.projects.filter(x => x.id !== p.id),
      goals: d.goals.map(g => (g.projectId === p.id ? { ...g, projectId: undefined } : g)),
      blocks: d.blocks.map(b => (b.projectId === p.id ? { ...b, projectId: undefined } : b)),
      inbox: d.inbox.map(i => (i.projectId === p.id ? { ...i, projectId: undefined, status: i.status === 'linked' ? 'new' : i.status } : i)),
    }));
  };

  const target = pending && db.projects.find(p => p.id === pending.id);
  const cancel = () => {
    setPending(null);
    setError('');
  };

  return (
    <div>
      <div className="pagehead">
        <h2>프로젝트 포트폴리오</h2>
        <span className={`badge ${over ? 'danger' : load >= limit ? 'warn' : ''}`}>
          활성 {load}/{limit}
        </span>
        <button onClick={() => setAdding(a => !a)}>{adding ? '닫기' : '+ 새 프로젝트'}</button>
      </div>
      {over && <p className="warn">활성 프로젝트가 제한을 넘었어요. 하나를 유지·대기로 내리거나 제한을 조정하세요.</p>}
      {error && !pending && <p className="error">{error}</p>}

      {adding && (
        <form className="card form" onSubmit={create}>
          <ProjectFields draft={draft} set={setDraft} />
          <p className="muted">새 프로젝트는 '대기'로 들어가요. 활성화하려면 상태를 '집중'으로 바꾸세요.</p>
          <button type="submit" disabled={!draft.name.trim()}>
            추가
          </button>
        </form>
      )}

      {db.projects.length === 0 && !adding && (
        <div className="card empty">
          <p>아직 프로젝트가 없어요.</p>
          <button onClick={loadSample}>기획서의 초기 분류 예시 불러오기 (13개)</button>
        </div>
      )}

      {STATUS_ORDER.map(status => {
        const list = db.projects.filter(p => p.status === status);
        if (list.length === 0) return null;
        return (
          <section key={status} className={`status-group st-${status}`}>
            <h3>
              {STATUS_LABEL[status]} <small>{STATUS_HELP[status]} · {list.length}</small>
            </h3>
            <div className="cards">
              {list.map(p => (
                <article key={p.id} className="card project">
                  <header>
                    <strong>{p.name}</strong>
                    {p.field && <span className="tag">{p.field}</span>}
                    {p.status !== 'DONE' && <DDay today={today} date={p.deadline} />}
                    {p.status === 'ACTIVE' && p.exceptionUntil && (
                      <span className={`badge ${countsTowardWip(p, today) ? 'danger' : 'warn'}`}>
                        {countsTowardWip(p, today) ? '예외 기한 지남' : `예외 ~${p.exceptionUntil.slice(5)}`}
                      </span>
                    )}
                    {p.status === 'ACTIVE' && p.exceptionUntil && countsTowardWip(p, today) && (
                      <button className="link" onClick={() => applyStatus(p.id, 'ACTIVE')}>
                        다시 정하기
                      </button>
                    )}
                  </header>
                  {p.nextAction && <p>다음 행동: {p.nextAction}</p>}
                  {p.doneCriteria && <p className="muted">완료 조건: {p.doneCriteria}</p>}
                  {p.status === 'STOPPED' && (
                    <p className="muted">
                      중단 이유: {p.stopReason}
                      {p.reviewDate && ` · 재검토 ${p.reviewDate}`}
                      {p.resumeCondition && ` · 재개 조건: ${p.resumeCondition}`}
                      {p.reviewDate && p.reviewDate <= today && <span className="badge warn">재검토할 때</span>}
                    </p>
                  )}
                  <footer>
                    <select
                      aria-label={`${p.name} 상태`}
                      value={p.status}
                      onChange={e => applyStatus(p.id, e.target.value as ProjectStatus)}
                    >
                      {STATUS_ORDER.map(s => (
                        <option key={s} value={s}>
                          {STATUS_LABEL[s]}
                        </option>
                      ))}
                    </select>
                    <button className="link" onClick={() => setEditing(editing === p.id ? null : p.id)}>
                      {editing === p.id ? '닫기' : '편집'}
                    </button>
                    <button className="link danger" onClick={() => remove(p)}>
                      삭제
                    </button>
                  </footer>
                  {editing === p.id && (
                    <div className="form">
                      <ProjectFields draft={p} set={next => editProject(p.id, { ...next, deadline: next.deadline || undefined })} />
                    </div>
                  )}
                </article>
              ))}
            </div>
          </section>
        );
      })}

      <ActivateDialog
        open={pending?.kind === 'activate' && !!target}
        project={target ?? null}
        actives={db.projects.filter(p => countsTowardWip(p, today))}
        limit={limit}
        today={today}
        error={error}
        onCancel={cancel}
        onChoose={choice => pending && applyStatus(pending.id, 'ACTIVE', { choice })}
      />
      <StopDialog
        open={pending?.kind === 'stop' && !!target}
        project={target ?? null}
        today={today}
        error={error}
        onCancel={cancel}
        onStop={stop => pending && applyStatus(pending.id, 'STOPPED', { stop })}
      />
    </div>
  );
}

function ProjectFields({ draft, set }: { draft: Draft; set: (d: Draft) => void }) {
  const deadlineId = useId();
  const f = (k: keyof Draft) => ({
    value: draft[k] ?? '',
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => set({ ...draft, [k]: e.target.value }),
  });
  return (
    <div className="fields">
      <label>
        이름 <input {...f('name')} required />
      </label>
      <label>
        분야 <input {...f('field')} placeholder="학업 / 연구 / 개발 / 운동 / 창작…" />
      </label>
      <label>
        목적 <input {...f('purpose')} />
      </label>
      <label>
        완료 조건 <input {...f('doneCriteria')} placeholder="무엇이 되면 끝인가" />
      </label>
      <div className="field-deadline">
        <label htmlFor={deadlineId}>마감일</label>
        <input id={deadlineId} type="date" {...f('deadline')} />
        {draft.deadline ? (
          <button type="button" className="link" onClick={() => set({ ...draft, deadline: '' })}>
            기한 없음으로 바꾸기
          </button>
        ) : (
          <span className="muted">비워 두면 기한 없음</span>
        )}
      </div>
      <label>
        다음 행동 <input {...f('nextAction')} placeholder="바로 할 수 있는 한 가지" />
      </label>
    </div>
  );
}

function ActivateDialog(props: {
  open: boolean;
  project: Project | null;
  actives: Project[];
  limit: number;
  today: string;
  error: string;
  onCancel: () => void;
  onChoose: (c: ActivateChoice) => void;
}) {
  const { open, project, actives, limit, today, error, onCancel, onChoose } = props;
  const [swapId, setSwapId] = useState('');
  const [demoteTo, setDemoteTo] = useState<'MAINTAIN' | 'QUEUED'>('MAINTAIN');
  const [until, setUntil] = useState(addDays(today, 7));
  useEffect(() => {
    if (open) {
      setSwapId('');
      setUntil(addDays(today, 7));
    }
  }, [open, today]);
  const others = actives.filter(p => p.id !== project?.id);
  return (
    <Modal open={open} title={`활성 자리가 가득 찼어요 (${limit}/${limit})`} onClose={onCancel}>
      <p>
        <b>{project?.name}</b>을(를) 집중으로 올리려면 하나를 고르세요. 동시에 너무 많이 벌이면 전부 느려져요.
      </p>
      <div className="choices">
        <div className="choice">
          <h4>1. 대기열에 둔다</h4>
          <p className="muted">지금은 시작하지 않고 '대기'로 둬요.</p>
          <button onClick={() => onChoose({ kind: 'queue' })}>대기로 두기</button>
        </div>
        <div className="choice">
          <h4>2. 교체한다</h4>
          <select value={swapId} onChange={e => setSwapId(e.target.value)} aria-label="내릴 프로젝트">
            <option value="">내릴 프로젝트 선택</option>
            {others.map(p => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <select value={demoteTo} onChange={e => setDemoteTo(e.target.value as 'MAINTAIN' | 'QUEUED')} aria-label="내릴 상태">
            <option value="MAINTAIN">유지로</option>
            <option value="QUEUED">대기로</option>
          </select>
          <button disabled={!swapId} onClick={() => onChoose({ kind: 'swap', demoteId: swapId, demoteTo })}>
            교체
          </button>
        </div>
        <div className="choice">
          <h4>3. 한시적 예외</h4>
          <p className="muted">기한까지만 제한에서 빼요. 기한이 지나면 다시 정리하라고 알려줘요.</p>
          <input type="date" value={until} min={today} onChange={e => setUntil(e.target.value)} aria-label="예외 기한" />
          <button onClick={() => onChoose({ kind: 'exception', until })}>예외로 활성화</button>
        </div>
      </div>
      {error && <p className="error">{error}</p>}
      <button className="link" onClick={onCancel}>
        취소
      </button>
    </Modal>
  );
}

function StopDialog(props: {
  open: boolean;
  project: Project | null;
  today: string;
  error: string;
  onCancel: () => void;
  onStop: (s: { reason: string; reviewDate?: string; resumeCondition?: string }) => void;
}) {
  const { open, project, today, error, onCancel, onStop } = props;
  const [reason, setReason] = useState('');
  const [reviewDate, setReviewDate] = useState(addDays(today, 30));
  const [resume, setResume] = useState('');
  // 열릴 때마다 비운다(다른 프로젝트에 이전 입력이 이어지지 않게).
  useEffect(() => {
    if (open) {
      setReason('');
      setResume('');
      setReviewDate(addDays(today, 30));
    }
  }, [open, today]);
  return (
    <Modal open={open} title={`'${project?.name}' 중단`} onClose={onCancel}>
      <p className="muted">포기와 대기를 구분하려고 이유와 재검토일을 남겨요.</p>
      <form
        className="fields"
        onSubmit={e => {
          e.preventDefault();
          onStop({ reason, reviewDate, resumeCondition: resume });
        }}
      >
        <label>
          중단 이유 <input value={reason} onChange={e => setReason(e.target.value)} required autoFocus />
        </label>
        <label>
          재검토일 <input type="date" value={reviewDate} onChange={e => setReviewDate(e.target.value)} />
        </label>
        <label>
          재개 조건 <input value={resume} onChange={e => setResume(e.target.value)} placeholder="예: 기말고사 끝나면" />
        </label>
        {error && <p className="error">{error}</p>}
        <div className="row">
          <button type="submit" disabled={!reason.trim()}>
            중단하기
          </button>
          <button type="button" className="link" onClick={onCancel}>
            취소
          </button>
        </div>
      </form>
    </Modal>
  );
}
