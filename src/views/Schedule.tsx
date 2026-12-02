import { useState } from 'react';
import { checkBlock, dayBlocks, workMinutes } from '../lib/schedule.ts';
import { computeBudget } from '../lib/budget.ts';
import { addDays, fmtHours, minutesToHHMM, toMin, uid } from '../lib/date.ts';
import { BLOCK_LABEL, type Block, type BlockKind } from '../lib/types.ts';
import type { ViewProps } from '../ui.tsx';
import { undoComplete } from '../lib/today.ts';

const KINDS = Object.keys(BLOCK_LABEL) as BlockKind[];

export function Schedule({ db, update, today, now }: ViewProps) {
  const [date, setDate] = useState(today);
  const [form, setForm] = useState({ start: '19:00', end: '20:00', kind: 'work' as BlockKind, title: '', projectId: '', doneCriteria: '' });
  const [msg, setMsg] = useState('');

  const blocks = dayBlocks(db.blocks, date);
  const planned = workMinutes(db.blocks, date) / 60;
  const budget = computeBudget(db.budget);
  const overload = planned > budget.plannableHours;
  const projects = db.projects.filter(p => p.status !== 'DONE' && p.status !== 'STOPPED');
  const titleOf = (id: string) => db.blocks.find(b => b.id === id)?.title ?? '';

  const explain = (b: Block): string | null => {
    const r = checkBlock(db.blocks, b);
    if (r.ok) return null;
    if (r.error === 'BAD_TIME') return '끝 시간이 시작보다 늦어야 해요. 자정을 넘으면 두 블록으로 나눠 주세요.';
    if (r.error === 'PROTECTED_OVERLAP')
      return `'${titleOf(r.conflictId)}'(수면·여가)와 겹쳐요. 보호 시간은 줄이지 않아요 — 다른 시간에 넣거나, 연기하거나, 범위를 줄여 보세요.`;
    return `'${titleOf(r.conflictId)}'와 시간이 겹쳐요. 한 시간대에는 한 가지만.`;
  };

  const add = (e: React.SyntheticEvent) => {
    e.preventDefault();
    const b: Block = {
      id: uid(),
      date,
      start: form.start,
      end: form.end,
      kind: form.kind,
      title: form.title.trim() || BLOCK_LABEL[form.kind],
      projectId: form.projectId || undefined,
      doneCriteria: form.doneCriteria.trim() || undefined,
    };
    const err = explain(b);
    if (err) return setMsg(err);
    update(d => ({ ...d, blocks: [...d.blocks, b] }));
    setMsg('');
    setForm(f => ({ ...f, start: f.end === '24:00' ? '23:00' : f.end, end: minutesToHHMM(Math.min(toMin(f.end) + 60, 24 * 60)), title: '', projectId: '', doneCriteria: '' }));
  };

  const copyFromPrevDay = () => {
    const prev = dayBlocks(db.blocks, addDays(date, -1));
    let skipped = 0;
    update(d => {
      let next = d.blocks;
      for (const b of prev) {
        // 완료 기록은 그날의 것이라 복사하지 않는다.
        const { doneAt: _done, ...rest } = b;
        const copy: Block = { ...rest, id: uid(), date };
        if (checkBlock(next, copy).ok) next = [...next, copy];
        else skipped++;
      }
      return { ...d, blocks: next };
    });
    setMsg(prev.length === 0 ? '전날 일정이 없어요.' : skipped ? `${skipped}개는 겹쳐서 건너뛰었어요.` : '');
  };

  return (
    <div>
      <div className="pagehead">
        <h2>일정</h2>
        <button className="link" onClick={() => setDate(addDays(date, -1))} aria-label="전날">
          ◀
        </button>
        <input type="date" value={date} onChange={e => e.target.value && setDate(e.target.value)} aria-label="날짜" />
        <button className="link" onClick={() => setDate(addDays(date, 1))} aria-label="다음날">
          ▶
        </button>
        {date !== today && (
          <button className="link" onClick={() => setDate(today)}>
            오늘
          </button>
        )}
        <button onClick={copyFromPrevDay}>전날 일정 복사</button>
      </div>

      <p className={overload ? 'warn' : 'muted'}>
        작업 블록 {fmtHours(planned)} / 배정 가능 {fmtHours(budget.plannableHours)}
        {overload && ' — 과부하예요. 수면·여가는 그대로 두고 작업을 연기·위임하거나 범위를 줄이세요.'}
      </p>

      <div className="schedule">
        <ul className="blocks big">
          {blocks.length === 0 && <li className="muted">블록이 없어요.</li>}
          {blocks.map(b => {
            const isNow = !b.doneAt && date === today && toMin(b.start) <= now && now < toMin(b.end);
            const past = date < today || (date === today && toMin(b.end) <= now);
            return (
              <li key={b.id} className={`kind-${b.kind} ${isNow ? 'current' : ''} ${past ? 'past' : ''}`}>
                <span className="time">
                  {b.start}–{b.end}
                </span>
                <span className="tag">{BLOCK_LABEL[b.kind]}</span>
                <span className="grow">
                  {b.title}
                  {b.projectId && <small> · {db.projects.find(p => p.id === b.projectId)?.name}</small>}
                  {b.doneCriteria && <small className="muted"> · 완료 조건: {b.doneCriteria}</small>}
                </span>
                {b.doneAt && (
                  <span className="done-mark">
                    완료됨
                    <button className="link" onClick={() => update(d => ({ ...d, blocks: undoComplete(d.blocks, b.id) }))}>
                      되돌리기
                    </button>
                  </span>
                )}
                <button className="link" onClick={() => update(d => ({ ...d, blocks: d.blocks.filter(x => x.id !== b.id) }))}>
                  삭제
                </button>
              </li>
            );
          })}
        </ul>

        <form className="card form" onSubmit={add}>
          <h3>블록 추가</h3>
          <div className="fields">
            <label>
              시작 <input type="time" value={form.start} onChange={e => setForm({ ...form, start: e.target.value })} required />
            </label>
            <label>
              끝
              <input
                type="time"
                value={form.end === '24:00' ? '' : form.end}
                disabled={form.end === '24:00'}
                onChange={e => setForm({ ...form, end: e.target.value })}
                required={form.end !== '24:00'}
              />
              <span className="unit">
                <input
                  type="checkbox"
                  checked={form.end === '24:00'}
                  onChange={e => setForm({ ...form, end: e.target.checked ? '24:00' : '23:00' })}
                />
                자정(24:00)까지
              </span>
            </label>
            <label>
              종류
              <select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value as BlockKind })}>
                {KINDS.map(k => (
                  <option key={k} value={k}>
                    {BLOCK_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              제목 <input value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} placeholder="예: 일반물리 전자기 유도" />
            </label>
            <label>
              프로젝트
              <select value={form.projectId} onChange={e => setForm({ ...form, projectId: e.target.value })}>
                <option value="">없음</option>
                {projects.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              완료 조건 <input value={form.doneCriteria} onChange={e => setForm({ ...form, doneCriteria: e.target.value })} placeholder="예: 개념 정리 + 문제 10개" />
            </label>
          </div>
          <button type="submit">추가</button>
          {msg && <p className="error">{msg}</p>}
        </form>
      </div>
    </div>
  );
}
