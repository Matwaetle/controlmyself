import { useState } from 'react';
import { uid } from '../lib/date.ts';
import type { InboxItem, InboxStatus, Project } from '../lib/types.ts';
import type { ViewProps } from '../ui.tsx';

const STATUS_TEXT: Record<InboxStatus, string> = { new: '새 항목', linked: '프로젝트에 연결', queued: '나중에', dropped: '버림' };

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '');

/** 항목 글에 프로젝트 이름이 들어 있으면 연결 후보로 추천한다. */
function suggest(item: InboxItem, projects: Project[]): Project | undefined {
  const t = norm(item.text);
  return projects.find(p => p.name.trim().length >= 2 && t.includes(norm(p.name)));
}

export function Inbox({ db, update }: ViewProps) {
  const [showDone, setShowDone] = useState(false);
  const fresh = db.inbox.filter(i => i.status === 'new');
  const processed = db.inbox.filter(i => i.status !== 'new');
  const projects = db.projects.filter(p => p.status !== 'DONE' && p.status !== 'STOPPED');

  const set = (id: string, patch: Partial<InboxItem>) =>
    update(d => ({ ...d, inbox: d.inbox.map(i => (i.id === id ? { ...i, ...patch } : i)) }));

  const toProject = (item: InboxItem) => {
    const t = new Date().toISOString();
    const p: Project = {
      id: uid(), name: item.text.slice(0, 60), field: '', purpose: item.text, doneCriteria: '', nextAction: '',
      status: 'INCUBATE', createdAt: t, updatedAt: t,
    };
    update(d => ({
      ...d,
      projects: [...d.projects, p],
      inbox: d.inbox.map(i => (i.id === item.id ? { ...i, status: 'linked', projectId: p.id } : i)),
    }));
  };

  const dupCount = (item: InboxItem) => db.inbox.filter(i => i.id !== item.id && norm(i.text) === norm(item.text)).length;

  return (
    <div>
      <div className="pagehead">
        <h2>인박스</h2>
        <span className="muted">위쪽 입력창(Ctrl+K)으로 5초 안에 적고, 여기서 한 번에 정리해요.</span>
      </div>
      {fresh.length === 0 && <p className="card muted">처리할 항목이 없어요.</p>}
      <ul className="inbox">
        {fresh.map(item => {
          const s = suggest(item, projects);
          const dups = dupCount(item);
          return (
            <li key={item.id} className="card">
              <p>
                {item.text}
                {dups > 0 && <span className="badge warn">같은 내용 {dups}개 더 있음</span>}
              </p>
              <div className="row">
                {s && (
                  <button onClick={() => set(item.id, { status: 'linked', projectId: s.id })}>추천: {s.name}에 연결</button>
                )}
                <select
                  value=""
                  aria-label="연결할 프로젝트"
                  onChange={e => e.target.value && set(item.id, { status: 'linked', projectId: e.target.value })}
                >
                  <option value="">프로젝트에 연결…</option>
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <button onClick={() => toProject(item)}>새 프로젝트(숙성)로</button>
                <button onClick={() => set(item.id, { status: 'queued' })}>나중에</button>
                <button className="link danger" onClick={() => set(item.id, { status: 'dropped' })}>
                  버리기
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {processed.length > 0 && (
        <section>
          <button className="link" onClick={() => setShowDone(v => !v)}>
            {showDone ? '처리한 항목 숨기기' : `처리한 항목 ${processed.length}개 보기`}
          </button>
          {showDone && (
            <ul className="inbox done">
              {processed.map(item => (
                <li key={item.id}>
                  <span className="tag">{STATUS_TEXT[item.status]}</span> {item.text}
                  {item.projectId && <small> → {db.projects.find(p => p.id === item.projectId)?.name ?? '(삭제된 프로젝트)'}</small>}
                  <button className="link" onClick={() => set(item.id, { status: 'new', projectId: undefined })}>
                    되돌리기
                  </button>
                  <button
                    className="link danger"
                    onClick={() => update(d => ({ ...d, inbox: d.inbox.filter(i => i.id !== item.id) }))}
                  >
                    삭제
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
