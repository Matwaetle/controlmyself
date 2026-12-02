import { useEffect, useRef, useState } from 'react';
import { upsertRetro, weeklySummary } from '../lib/retro.ts';
import { addGoal } from '../lib/goals.ts';
import { addDays } from '../lib/date.ts';
import type { ViewProps } from '../ui.tsx';

const WD = ['일', '월', '화', '수', '목', '금', '토'];
const parts = (d: string) => d.split('-').map(Number);
const wdOf = (d: string) => {
  const [y, m, dd] = parts(d);
  return WD[new Date(y, m - 1, dd).getDay()];
};
const koDate = (d: string) => `${parts(d)[1]}월 ${parts(d)[2]}일`;

/** 못 한 원인을 한 번에 적는 단추. 누르면 칸 끝에 붙는다. */
const CAUSES = ['예상보다 오래 걸림', '끼어든 일', '피곤함', '계획이 너무 컸음', '시작을 미룸'];

type Form = { done: string; notDoneReasons: string; firstAction: string };

export function RetroView({ db, update, today, notify }: ViewProps) {
  const load = (d: string): Form => {
    const r = db.retros.find(x => x.date === d);
    return { done: r?.done ?? '', notDoneReasons: r?.notDoneReasons ?? '', firstAction: r?.firstAction ?? '' };
  };
  const [date, setDateRaw] = useState(today);
  const existing = db.retros.find(r => r.date === date);
  const [form, setForm] = useState<Form>(() => load(today));
  const [saved, setSaved] = useState<'idle' | 'pending' | 'saved'>('idle');
  /** 저장 안 된 입력이 있는지, 있다면 어느 날·어떤 내용인지(타이머·날짜 전환·화면 떠남이 모두 이것을 저장한다) */
  const dirty = useRef(false);
  const cur = useRef({ date: today, form });

  const flush = () => {
    if (!dirty.current) return;
    dirty.current = false;
    const { date: d0, form: f } = cur.current;
    const empty = !f.done.trim() && !f.notDoneReasons.trim() && !f.firstAction.trim();
    // 모두 지우면 그날 회고를 없앤다("회고한 날"로 세지 않게).
    update(d => ({
      ...d,
      retros: empty ? d.retros.filter(r => r.date !== d0) : upsertRetro(d.retros, { date: d0, ...f, updatedAt: new Date().toISOString() }),
    }));
    setSaved('saved');
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  // 다른 탭으로 가며 화면이 사라질 때도 남은 입력을 저장한다.
  useEffect(() => () => flushRef.current(), []);

  // 날짜를 바꾸기 전에 지금 날짜의 입력을 먼저 저장하고, 그날 것을 불러온다.
  const setDate = (d: string) => {
    if (d === date) return;
    flush();
    const f = load(d);
    cur.current = { date: d, form: f };
    setForm(f);
    setSaved('idle');
    setDateRaw(d);
  };

  // 적는 대로 저장(0.7초 쉬면). 열어 보기만 한 날은 저장하지 않는다.
  useEffect(() => {
    if (!dirty.current) return;
    setSaved('pending');
    const t = setTimeout(() => flushRef.current(), 700);
    return () => clearTimeout(t);
  }, [form]);

  const edit = (k: keyof Form, v: string) => {
    dirty.current = true;
    const f = { ...form, [k]: v };
    cur.current = { date, form: f };
    setForm(f);
  };

  const goals = db.goals.filter(g => g.date === date);
  const blocks = db.blocks.filter(b => b.date === date && (b.kind === 'work' || b.kind === 'exercise'));
  const doneBlocks = blocks.filter(b => b.doneAt).length;
  const week = weeklySummary(db.goals, db.retros, today);
  const tomorrow = addDays(date, 1);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(week.from, i));

  const firstActionToGoal = () => {
    const text = form.firstAction.trim();
    if (db.goals.some(g => g.date === tomorrow && g.text === text)) return notify(`${koDate(tomorrow)} 목표에 이미 있어요.`);
    const r = addGoal(db.goals, tomorrow, text);
    if (!r.ok) return notify(r.error === 'LIMIT' ? `${koDate(tomorrow)} 목표가 이미 3개예요.` : '첫 행동을 먼저 적어 주세요.');
    // 최신 목록 위에서 다시 계산하고, 되돌리기는 넣은 그 목표만 뺀다.
    let added: string | undefined;
    update(d => {
      const again = addGoal(d.goals, tomorrow, text);
      if (!again.ok) return d;
      added = again.goals[again.goals.length - 1].id;
      return { ...d, goals: again.goals };
    });
    if (added) notify(`${koDate(tomorrow)} 목표에 넣었어요`, () => update(d => ({ ...d, goals: d.goals.filter(g => g.id !== added) })));
  };

  const addCause = (c: string) => {
    const cur = form.notDoneReasons.trim();
    if (cur.includes(c)) return;
    edit('notDoneReasons', cur ? `${cur} / ${c}` : c);
  };

  return (
    <div className="retro">
      <header className="retro-head">
        <p className="kick">저녁 회고 · 3분</p>
        <div className="retro-date">
          <button className="ghost" onClick={() => setDate(addDays(date, -1))} aria-label="전날">
            ‹
          </button>
          <h2>
            {koDate(date)} <span>{wdOf(date)}요일</span>
          </h2>
          <button className="ghost" onClick={() => setDate(addDays(date, 1))} disabled={date >= today} aria-label="다음날">
            ›
          </button>
          {date !== today && (
            <button className="link" onClick={() => setDate(today)}>
              오늘로
            </button>
          )}
        </div>
        <p className="sub">실패를 탓하지 않고, 다음 계획을 고칠 재료로만 써요.</p>
      </header>

      <div className="retro-body">
        <section className="retro-main" aria-label="회고 적기">
          <div className="retro-day">
            <div>
              <h3>그날의 목표</h3>
              {goals.length === 0 ? (
                <p className="muted">세운 목표가 없어요.</p>
              ) : (
                <ul>
                  {goals.map(g => (
                    <li key={g.id}>
                      <label className={g.done ? 'done' : ''}>
                        <input type="checkbox" checked={g.done} onChange={() => update(d => ({ ...d, goals: d.goals.map(x => (x.id === g.id ? { ...x, done: !x.done } : x)) }))} />
                        <span>{g.text}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {blocks.length > 0 && (
              <div className="retro-blocks">
                <b>
                  {doneBlocks}
                  <i>/{blocks.length}</i>
                </b>
                <span>그날 작업·운동 블록 완료</span>
              </div>
            )}
          </div>

          <label className="prompt">
            <span className="q">
              <i>1</i>무엇을 끝냈나요
            </span>
            <AutoText value={form.done} onChange={v => edit('done', v)} placeholder="작은 것도 적어요" />
          </label>

          <div className="prompt">
            <label htmlFor="retro-why" className="q">
              <i>2</i>못 한 것과 원인
            </label>
            <AutoText id="retro-why" value={form.notDoneReasons} onChange={v => edit('notDoneReasons', v)} placeholder="무엇을, 왜 못 했는지" />
            <div className="causes" aria-label="자주 쓰는 원인">
              {CAUSES.map(c => (
                <button key={c} type="button" className="chipbtn" onClick={() => addCause(c)} aria-pressed={form.notDoneReasons.includes(c)}>
                  {c}
                </button>
              ))}
            </div>
          </div>

          <label className="prompt">
            <span className="q">
              <i>3</i>내일의 첫 행동
            </span>
            <AutoText value={form.firstAction} onChange={v => edit('firstAction', v)} placeholder="5분 안에 시작할 수 있는 한 가지" single />
          </label>

          <div className="retro-foot">
            <span className="autosave" aria-live="polite">
              {saved === 'pending' ? '저장 중…' : saved === 'saved' ? '저장했어요' : existing ? '적는 대로 저장돼요' : '적기 시작하면 저장돼요'}
            </span>
            <button className="pri" onClick={firstActionToGoal} disabled={!form.firstAction.trim()}>
              첫 행동을 {date === today ? '내일' : koDate(tomorrow)} 목표로
            </button>
          </div>
        </section>

        <aside className="retro-side" aria-label="최근 7일">
          <h3>
            최근 7일 <span>{week.from.slice(5).replace('-', '/')} – {week.to.slice(5).replace('-', '/')}</span>
          </h3>
          <ol className="strip">
            {weekDays.map(d => {
              const g = db.goals.filter(x => x.date === d);
              const done = g.filter(x => x.done).length;
              const has = db.retros.some(r => r.date === d);
              return (
                <li key={d}>
                  <button
                    onClick={() => setDate(d)}
                    aria-current={d === date ? 'date' : undefined}
                    aria-label={`${koDate(d)} — 목표 ${done}/${g.length}, ${has ? '회고함' : '회고 안 함'}`}
                  >
                    <span className="wd">{wdOf(d)}</span>
                    <span className="bar" style={{ ['--p' as string]: g.length ? `${(done / g.length) * 100}%` : '0%' }} data-empty={g.length === 0 || undefined} />
                    <span className={`dot ${has ? 'on' : ''}`} />
                  </button>
                </li>
              );
            })}
          </ol>
          <p className="strip-key">
            <span>
              <i className="k-bar" /> 목표 완료
            </span>
            <span>
              <i className="k-dot" /> 회고한 날
            </span>
          </p>
          <div className="stats">
            <div>
              <b>
                {week.goalsDone}
                <i>/{week.goalsTotal}</i>
              </b>
              <span>목표 완료</span>
            </div>
            <div>
              <b>
                {week.retroDays}
                <i>/7</i>
              </b>
              <span>회고한 날</span>
            </div>
          </div>

          <h3 className="past-h">지난 회고</h3>
          {db.retros.length === 0 ? (
            <p className="muted">아직 없어요. 오늘 것이 첫 기록이 돼요.</p>
          ) : (
            <ul className="past">
              {db.retros.slice(0, 10).map(r => (
                <li key={r.date}>
                  <button onClick={() => setDate(r.date)} aria-current={r.date === date ? 'date' : undefined}>
                    <span className="pd">
                      {koDate(r.date)} {wdOf(r.date)}
                    </span>
                    <span className="pa">{r.firstAction ? `→ ${r.firstAction}` : r.done || '—'}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>
      </div>
    </div>
  );
}

/** 내용만큼 자라는 칸 */
function AutoText({ id, value, onChange, placeholder, single }: { id?: string; value: string; onChange: (v: string) => void; placeholder: string; single?: boolean }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      id={id}
      ref={ref}
      rows={1}
      value={value}
      placeholder={placeholder}
      onChange={e => onChange(single ? e.target.value.replace(/\n/g, ' ') : e.target.value)}
      onKeyDown={e => single && e.key === 'Enter' && e.preventDefault()}
    />
  );
}
