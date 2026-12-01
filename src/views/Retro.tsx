import { useEffect, useState } from 'react';
import { upsertRetro, weeklySummary } from '../lib/retro.ts';
import { addGoal } from '../lib/goals.ts';
import { addDays } from '../lib/date.ts';
import type { ViewProps } from '../ui.tsx';

export function RetroView({ db, update, today }: ViewProps) {
  const [date, setDate] = useState(today);
  const existing = db.retros.find(r => r.date === date);
  const [form, setForm] = useState({ done: '', notDoneReasons: '', firstAction: '' });
  const [msg, setMsg] = useState('');

  // 날짜를 바꾸면 그날 저장된 회고를 불러온다.
  useEffect(() => {
    setForm({
      done: existing?.done ?? '',
      notDoneReasons: existing?.notDoneReasons ?? '',
      firstAction: existing?.firstAction ?? '',
    });
    setMsg('');
  }, [date]);

  const goals = db.goals.filter(g => g.date === date);
  const week = weeklySummary(db.goals, db.retros, today);
  const tomorrow = addDays(date, 1);

  const save = (e: React.SyntheticEvent) => {
    e.preventDefault();
    update(d => ({ ...d, retros: upsertRetro(d.retros, { date, ...form, updatedAt: new Date().toISOString() }) }));
    setMsg('저장했어요.');
  };

  const firstActionToGoal = () => {
    if (db.goals.some(g => g.date === tomorrow && g.text === form.firstAction.trim())) {
      return setMsg(`${tomorrow} 목표에 이미 있어요.`);
    }
    const r = addGoal(db.goals, tomorrow, form.firstAction);
    if (!r.ok) return setMsg(r.error === 'LIMIT' ? '내일 목표가 이미 3개예요.' : '첫 행동을 먼저 적어 주세요.');
    update(d => ({ ...d, goals: r.goals }));
    setMsg(`${tomorrow} 목표에 추가했어요.`);
  };

  return (
    <div className="grid">
      <section className="card">
        <div className="pagehead">
          <h2>저녁 회고 (3분)</h2>
          <input type="date" value={date} max={today} onChange={e => e.target.value && setDate(e.target.value)} aria-label="회고 날짜" />
        </div>
        <p className="muted">실패를 탓하지 않고 다음 계획을 고칠 재료로만 써요.</p>
        {goals.length > 0 && (
          <ul className="goals compact">
            {goals.map(g => (
              <li key={g.id} className={g.done ? 'done' : ''}>
                {g.done ? '✓' : '○'} {g.text}
              </li>
            ))}
          </ul>
        )}
        <form className="fields" onSubmit={save}>
          <label>
            완료한 것
            <textarea rows={2} value={form.done} onChange={e => setForm({ ...form, done: e.target.value })} />
          </label>
          <label>
            못 한 것과 원인
            <textarea
              rows={2}
              value={form.notDoneReasons}
              onChange={e => setForm({ ...form, notDoneReasons: e.target.value })}
              placeholder="예상보다 오래 걸림 / 끼어든 일 / 피곤함 …"
            />
          </label>
          <label>
            내일의 첫 행동
            <input value={form.firstAction} onChange={e => setForm({ ...form, firstAction: e.target.value })} />
          </label>
          <div className="row">
            <button type="submit">저장</button>
            <button type="button" onClick={firstActionToGoal} disabled={!form.firstAction.trim()}>
              첫 행동을 내일 목표로
            </button>
          </div>
          {msg && <p className="muted">{msg}</p>}
        </form>
      </section>

      <section className="card">
        <h3>
          최근 7일 ({week.from.slice(5)} ~ {week.to.slice(5)})
        </h3>
        <div className="metrics">
          <div className="metric">
            <b>
              {week.goalsDone}/{week.goalsTotal}
            </b>
            <span>핵심 목표 완료</span>
          </div>
          <div className="metric">
            <b>{week.retroDays}/7</b>
            <span>회고한 날</span>
          </div>
        </div>
        <h3>지난 회고</h3>
        {db.retros.length === 0 && <p className="muted">아직 없어요.</p>}
        <ul className="retros">
          {db.retros.slice(0, 14).map(r => (
            <li key={r.date}>
              <button className="link" onClick={() => setDate(r.date)}>
                {r.date}
              </button>
              {r.firstAction && <span className="muted"> · 다음 첫 행동: {r.firstAction}</span>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
