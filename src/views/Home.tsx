import { useState } from 'react';
import { computeBudget } from '../lib/budget.ts';
import { addGoal, MAX_GOALS } from '../lib/goals.ts';
import { remainingBlocks, workMinutes } from '../lib/schedule.ts';
import { activeLoad, isOverLimit } from '../lib/wip.ts';
import { weeklySummary } from '../lib/retro.ts';
import { toMin, fmtHours } from '../lib/date.ts';
import { BLOCK_LABEL, MODE_LABEL } from '../lib/types.ts';
import { daysUntil, DDay, type ViewProps } from '../ui.tsx';

export function Home({ db, update, today, now, go }: ViewProps) {
  const [text, setText] = useState('');
  const [projectId, setProjectId] = useState('');
  const [msg, setMsg] = useState('');

  const resting = db.settings.mode === 'rest';
  const goals = db.goals.filter(g => g.date === today);
  const budget = computeBudget(db.budget);
  const planned = workMinutes(db.blocks, today) / 60;
  const remaining = remainingBlocks(db.blocks, today, now);
  const current = remaining.find(b => toMin(b.start) <= now);
  const nextBlock = remaining.find(b => toMin(b.start) > now);
  const firstOpenGoal = goals.find(g => !g.done);
  const load = activeLoad(db.projects, today);
  const over = isOverLimit(db.projects, today, db.settings.wipLimit);
  const projName = (id?: string) => db.projects.find(p => p.id === id)?.name;
  const live = db.projects.filter(p => p.status !== 'DONE' && p.status !== 'STOPPED');
  const deadlineRisks = live
    .filter(p => p.deadline && daysUntil(today, p.deadline) <= 7)
    .sort((a, b) => a.deadline!.localeCompare(b.deadline!));
  const reviewDue = db.projects.filter(p => p.status === 'STOPPED' && p.reviewDate && p.reviewDate <= today);
  const week = weeklySummary(db.goals, db.retros, today);
  const newInbox = db.inbox.filter(i => i.status === 'new').length;

  const add = (e: React.SyntheticEvent) => {
    e.preventDefault();
    const r = addGoal(db.goals, today, text, projectId);
    if (!r.ok) {
      setMsg(r.error === 'LIMIT' ? `오늘 목표는 ${MAX_GOALS}개까지예요. 더 넣고 싶으면 하나를 빼거나 인박스에 적어 두세요.` : '');
      return;
    }
    update(d => ({ ...d, goals: r.goals }));
    setText('');
    setMsg('');
  };

  if (resting) {
    return (
      <section className="card rest">
        <h2>휴식 중</h2>
        <p>업무 알림, 목표 평가, 지표를 잠시 숨겼어요. 다른 프로젝트 걱정은 인박스에 맡기고 쉬세요.</p>
        <button
          onClick={() => update(d => ({ ...d, settings: { ...d.settings, mode: 'balance' } }))}
        >
          휴식 끝내기 (균형 모드로)
        </button>
      </section>
    );
  }

  return (
    <div className="grid">
      <section className="card now">
        <div className="label">지금 할 일 · {MODE_LABEL[db.settings.mode]} 모드</div>
        {current ? (
          <>
            <h2>{current.title}</h2>
            <p>
              {current.start}–{current.end} · {BLOCK_LABEL[current.kind]}
              {projName(current.projectId) && ` · ${projName(current.projectId)}`}
            </p>
            {current.doneCriteria && <p className="criteria">완료 조건: {current.doneCriteria}</p>}
          </>
        ) : firstOpenGoal ? (
          <>
            <h2>{firstOpenGoal.text}</h2>
            <p className="muted">지금 잡힌 일정 블록이 없어서 오늘 목표 중 첫 번째를 보여줘요.</p>
          </>
        ) : (
          <>
            <h2>정해진 일이 없어요</h2>
            <p className="muted">
              오늘 목표를 정하거나 <a href="#schedule" onClick={() => go('schedule')}>일정</a>에 블록을 넣어 보세요.
            </p>
          </>
        )}
        {nextBlock && (
          <p className="next">
            다음: {nextBlock.start} {nextBlock.title}
          </p>
        )}
      </section>

      <section className="card metrics">
        <div className={`metric ${over ? 'bad' : ''}`}>
          <b>
            {load}/{db.settings.wipLimit}
          </b>
          <span>활성 프로젝트</span>
        </div>
        <div className={`metric ${planned > budget.plannableHours ? 'bad' : ''}`}>
          <b>
            {fmtHours(planned)} / {fmtHours(budget.plannableHours)}
          </b>
          <span>오늘 작업 계획 / 배정 가능</span>
        </div>
        <div className="metric">
          <b>{fmtHours(db.budget.leisure)}</b>
          <span>보호된 여가</span>
        </div>
        <div className="metric">
          <b>
            {week.goalsDone}/{week.goalsTotal}
          </b>
          <span>최근 7일 목표 완료</span>
        </div>
      </section>

      <section className="card">
        <h3>오늘의 목표 (최대 {MAX_GOALS}개)</h3>
        <ul className="goals">
          {goals.map(g => (
            <li key={g.id} className={g.done ? 'done' : ''}>
              <label>
                <input
                  type="checkbox"
                  checked={g.done}
                  onChange={() => update(d => ({ ...d, goals: d.goals.map(x => (x.id === g.id ? { ...x, done: !x.done } : x)) }))}
                />
                {g.text}
                {projName(g.projectId) && <span className="tag">{projName(g.projectId)}</span>}
              </label>
              <button className="link" aria-label="목표 삭제" onClick={() => update(d => ({ ...d, goals: d.goals.filter(x => x.id !== g.id) }))}>
                삭제
              </button>
            </li>
          ))}
        </ul>
        {goals.length < MAX_GOALS ? (
          <form className="row" onSubmit={add}>
            <input value={text} onChange={e => setText(e.target.value)} placeholder="핵심 목표 하나" aria-label="새 목표" />
            <select value={projectId} onChange={e => setProjectId(e.target.value)} aria-label="연결할 프로젝트">
              <option value="">프로젝트 없음</option>
              {live.map(p => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button type="submit">추가</button>
          </form>
        ) : (
          <p className="muted">오늘 목표 {MAX_GOALS}개가 다 찼어요. 새로 떠오른 건 인박스에 적어 두세요.</p>
        )}
        {msg && <p className="error">{msg}</p>}
      </section>

      <section className="card">
        <h3>남은 일정</h3>
        {remaining.length === 0 ? (
          <p className="muted">남은 블록이 없어요.</p>
        ) : (
          <ul className="blocks">
            {remaining.map(b => (
              <li key={b.id} className={`kind-${b.kind}`}>
                <span className="time">
                  {b.start}–{b.end}
                </span>
                {b.title}
              </li>
            ))}
          </ul>
        )}
        {planned > budget.plannableHours && (
          <p className="warn">
            오늘 작업 블록이 배정 가능 시간보다 {fmtHours(planned - budget.plannableHours)} 많아요. 수면·여가를 줄이지 말고 연기·위임·범위
            축소를 검토하세요.
          </p>
        )}
      </section>

      {(over || deadlineRisks.length > 0 || reviewDue.length > 0 || newInbox > 0) && (
        <section className="card alerts">
          <h3>확인할 것</h3>
          <ul>
            {over && (
              <li>
                활성 프로젝트가 제한({db.settings.wipLimit}개)을 넘었어요. 한시적 예외가 끝났을 수 있어요.{' '}
                <a href="#projects" onClick={() => go('projects')}>정리하기</a>
              </li>
            )}
            {deadlineRisks.map(p => (
              <li key={p.id}>
                마감 임박: {p.name} <DDay today={today} date={p.deadline} />
              </li>
            ))}
            {reviewDue.map(p => (
              <li key={p.id}>
                재검토일이 된 중단 프로젝트: {p.name} (재개 조건: {p.resumeCondition || '없음'})
              </li>
            ))}
            {newInbox > 0 && (
              <li>
                처리하지 않은 인박스 {newInbox}개 <a href="#inbox" onClick={() => go('inbox')}>보기</a>
              </li>
            )}
          </ul>
        </section>
      )}
    </div>
  );
}
