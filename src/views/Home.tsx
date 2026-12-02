import { useState } from 'react';
import { addGoal, MAX_GOALS, restoreGoal } from '../lib/goals.ts';
import { fmtKoDate, minutesToHHMM, toMin, uid } from '../lib/date.ts';
import { BLOCK_LABEL, MODE_LABEL, PROTECTED_KINDS } from '../lib/types.ts';
import {
  bigParts, completeBlock, extendBlock, extendWhy, homeAlerts, homeState, progress, undoComplete, upcomingBlocks, type Alert, type HomeState,
} from '../lib/today.ts';
import type { ViewProps } from '../ui.tsx';

/** 큰 숫자: 70분 / 2시간 5분 */
function Big({ min, tail }: { min: number; tail: string }) {
  const parts = bigParts(min);
  return (
    <div className={`num ${parts.length > 1 ? 'long' : ''}`}>
      {parts.map(p => (
        <span key={p.u}>
          {p.n}
          <i>{p.u}</i>
        </span>
      ))}
      <span className="left">{tail}</span>
    </div>
  );
}

export function Home({ db, update, today, now, go, notify }: ViewProps) {
  const [cap, setCap] = useState('');
  const [goalText, setGoalText] = useState('');
  const [goalProject, setGoalProject] = useState('');
  const [msg, setMsg] = useState('');

  const st = homeState(db, today, now);
  const clock = minutesToHHMM(now);
  const projName = (id?: string) => db.projects.find(p => p.id === id)?.name;
  const goals = db.goals.filter(g => g.date === today);
  const live = db.projects.filter(p => p.status !== 'DONE' && p.status !== 'STOPPED');
  const newInbox = db.inbox.filter(i => i.status === 'new').length;

  const submitGoal = (text: string, projectId: string, after: () => void) => {
    const r = addGoal(db.goals, today, text, projectId);
    if (!r.ok) {
      setMsg(r.error === 'LIMIT' ? `오늘 목표는 ${MAX_GOALS}개까지예요. 새로 떠오른 건 인박스에 적어 두세요.` : '목표를 한 줄 적어 주세요.');
      return;
    }
    // 화면의 값으로 검사하고, 저장은 최신 값 위에 다시 계산한다.
    update(d => {
      const again = addGoal(d.goals, today, text, projectId);
      return again.ok ? { ...d, goals: again.goals } : d;
    });
    setMsg('');
    after();
    notify(`오늘 목표 ${goals.length + 1}개를 정했어요`);
  };

  const submitCap = (e: React.SyntheticEvent) => {
    e.preventDefault();
    const text = cap.trim();
    if (!text) {
      document.getElementById('home-capture')?.focus();
      return;
    }
    update(d => ({ ...d, inbox: [{ id: uid(), text, createdAt: new Date().toISOString(), status: 'new' }, ...d.inbox] }));
    setCap('');
    notify(`인박스에 담았어요 · 정리 안 한 것 ${newInbox + 1}개`);
  };

  const modeLink = (
    <button type="button" className="link" onClick={() => go('settings')} title="모드 바꾸기 (시간 예산·설정)">
      {MODE_LABEL[db.settings.mode]} 모드
    </button>
  );

  // ── 휴식 ──
  if (st.kind === 'rest') {
    return (
      <main className="home blank">
        <section className="hero rest-hero" aria-label="휴식 중">
          <p className="kick">
            {modeLink} · 지금 {clock}
          </p>
          <h1 className="title">휴식 중</h1>
          <p className="cond">업무 알림과 목표 평가를 잠시 숨겼어요. 떠오르는 걱정은 인박스에 맡기고 쉬세요.</p>
          <div className="blockacts">
            <button type="button" className="pri" onClick={() => update(d => ({ ...d, settings: { ...d.settings, mode: 'balance' } }))}>
              휴식 끝내기
            </button>
          </div>
          <p className="hint">
            떠오르는 건 아무 때나 <b>Ctrl K</b>로 인박스에 적어 둘 수 있어요.
          </p>
        </section>
      </main>
    );
  }

  const alerts = homeAlerts(db, today, now);

  // ── 빈 상태: 블록도 목표도 없음 ──
  if (st.kind === 'empty') {
    const emptyAlerts = alerts.filter(a => a.id !== 'inbox');
    return (
      <main className="home blank">
        <section className="hero" aria-label="오늘 목표 정하기">
          <p className="kick">
            <b>{fmtKoDate(today)}</b> · 지금 {clock}
          </p>
          <div className="num">
            0<i>/ {st.total}</i>
          </div>
          <p className="num-l">오늘 정한 목표</p>
          <h1 className="title">오늘 꼭 할 일 하나를 적어 보세요</h1>
          <p className="cond">목표는 세 개까지. 하나만 적어도 하루가 시작됩니다.</p>
          <form
            className="cap"
            onSubmit={e => {
              e.preventDefault();
              submitGoal(goalText, '', () => setGoalText(''));
            }}
          >
            <input value={goalText} onChange={e => setGoalText(e.target.value)} placeholder="예: 전자기 유도 문제 10개" aria-label="오늘 목표" />
            <button type="submit" className="pri">
              목표로 추가
            </button>
          </form>
          {msg && <p className="msg">{msg}</p>}
          <p className="hint">
            떠오르는 건 아무 때나 <b>Ctrl K</b>로 인박스에 적어 둘 수 있어요.
          </p>
        </section>
        {/* 계획이 없는 날에도 마감·재검토 같은 경고는 놓치지 않게 */}
        {emptyAlerts.length > 0 && (
          <section className="cols solo" aria-label="확인할 것">
            <AlertsCard alerts={emptyAlerts} go={go} />
          </section>
        )}
      </main>
    );
  }

  const upcoming = upcomingBlocks(db.blocks, today, now);
  const doneCount = goals.filter(g => g.done).length;
  const focusBlock = st.kind === 'active' || st.kind === 'waiting' ? st.block : undefined;
  const focusProject = projName(focusBlock?.projectId);

  return (
    <main className="home">
      <section className="hero" aria-label={heroLabel(st, now)}>
        <p className="kick">
          {modeLink}
          {focusProject && ` · ${focusProject}`} · 지금 {clock}
        </p>
        <Hero st={st} now={now} db={db} update={update} notify={notify} />
        <form className="cap" onSubmit={submitCap}>
          <input id="home-capture" value={cap} onChange={e => setCap(e.target.value)} placeholder="떠오른 것 바로 적기 (인박스로)" aria-label="떠오른 것 바로 적기" />
          <kbd>Ctrl K</kbd>
          <button type="submit">적기</button>
        </form>
      </section>

      <section className="cols" aria-label="오늘 요약">
        <div className="card">
          <h2>
            오늘 <span>{fmtKoDate(today)}</span>
          </h2>
          {upcoming.length === 0 ? (
            <p className="full">
              남은 일정이 없어요 —{' '}
              <button type="button" className="link inline-link" onClick={() => go('schedule')}>
                일정 짜기
              </button>
            </p>
          ) : (
            upcoming.map(b => {
              const isNow = toMin(b.start) <= now;
              // 프로젝트 맥락: 제목에 프로젝트 이름이 없으면 "기말고사 — 제목"
              const pn = projName(b.projectId);
              const base = pn && !b.title.includes(pn) ? `${pn} — ${b.title}` : b.title;
              const label = `${base}${PROTECTED_KINDS.includes(b.kind) ? ' · 보호됨' : ''}`;
              return (
                <div key={b.id} className={`li ${isNow ? 'now' : ''}`}>
                  <span>
                    {label}
                    {isNow && b.doneCriteria && <small>{b.doneCriteria}</small>}
                  </span>
                  <span className="r">{isNow ? '지금' : `${b.start}부터`}</span>
                </div>
              );
            })
          )}
        </div>

        <div className="card">
          <h2>
            목표 <span>{goals.length === 0 ? '아직 없음' : `${goals.length}개 중 ${doneCount}개 완료`}</span>
          </h2>
          {goals.map(g => (
            <div key={g.id} className="li goal">
              <label>
                <input
                  type="checkbox"
                  checked={g.done}
                  onChange={() => update(d => ({ ...d, goals: d.goals.map(x => (x.id === g.id ? { ...x, done: !x.done } : x)) }))}
                />
                <span>{g.text}</span>
              </label>
              <span className="end">
                {projName(g.projectId) && <span className="r">{projName(g.projectId)}</span>}
                <button
                  type="button"
                  className="link"
                  aria-label={`목표 빼기: ${g.text}`}
                  onClick={() => {
                    update(d => ({ ...d, goals: d.goals.filter(x => x.id !== g.id) }));
                    notify('목표를 뺐어요', () =>
                      update(d => {
                        const goals = restoreGoal(d.goals, g);
                        if (!goals) {
                          notify(`그 사이 오늘 목표 ${MAX_GOALS}개가 다 차서 되돌리지 못했어요`);
                          return d;
                        }
                        return { ...d, goals };
                      }),
                    );
                  }}
                >
                  빼기
                </button>
              </span>
            </div>
          ))}
          {goals.length < MAX_GOALS ? (
            <form
              className="addgoal"
              onSubmit={e => {
                e.preventDefault();
                submitGoal(goalText, goalProject, () => setGoalText(''));
              }}
            >
              <input value={goalText} onChange={e => setGoalText(e.target.value)} placeholder={goals.length ? '목표 하나 더' : '오늘 목표 하나'} aria-label="새 목표" />
              {live.length > 0 && (
                <select value={goalProject} onChange={e => setGoalProject(e.target.value)} aria-label="연결할 프로젝트">
                  <option value="">프로젝트 없음</option>
                  {live.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              )}
              <button type="submit">추가</button>
            </form>
          ) : (
            <p className="full">세 개 다 정했어요. 새로 떠오른 건 인박스에 적어 두세요.</p>
          )}
          {msg && <p className="msg">{msg}</p>}
        </div>

        <AlertsCard alerts={alerts} go={go} />
      </section>
    </main>
  );
}

function AlertsCard({ alerts, go }: { alerts: Alert[]; go: ViewProps['go'] }) {
  return (
    <div className={`card ${alerts.length ? 'alert' : ''}`}>
      <h2>
        확인할 것 <span>{alerts.length ? `${alerts.length}건` : '없음'}</span>
      </h2>
      {alerts.length === 0 && <p className="full">지금 확인할 것 없어요.</p>}
      {alerts.map(a =>
        a.plain ? (
          <p key={a.id} className="note">
            {a.title} —{' '}
            {a.action && (
              <button type="button" className="link inline-link" onClick={() => go(a.action!.tab)}>
                {a.action.label}
              </button>
            )}
          </p>
        ) : (
          <div key={a.id} className="note warnnote">
            <b>{a.title}</b>
            {a.detail && <small>{a.detail}</small>}
            {a.action && (
              <div className="acts">
                <button type="button" onClick={() => go(a.action!.tab)}>
                  {a.action.label} →
                </button>
              </div>
            )}
          </div>
        ),
      )}
    </div>
  );
}

function heroLabel(st: HomeState, now: number): string {
  switch (st.kind) {
    case 'active':
      return `지금 할 일 ${st.block.title}, 남은 시간 ${toMin(st.block.end) - now}분`;
    case 'waiting':
      return `다음 일정 ${st.block.title}, ${toMin(st.block.start) - now}분 뒤`;
    case 'goals':
      return `오늘 목표 ${st.total}개 중 ${st.done}개 완료`;
    case 'dayDone':
      return '오늘 일정을 다 마쳤어요';
    default:
      return '오늘 목표를 다 끝냈어요';
  }
}

function Hero({ st, now, db, update, notify }: { st: HomeState; now: number } & Pick<ViewProps, 'db' | 'update' | 'notify'>) {
  if (st.kind === 'active') {
    const b = st.block;
    const p = progress(b, now);
    const ext = st.actionable ? extendBlock(db.blocks, b.id) : null;
    const sub = b.doneCriteria
      ? `끝낼 기준 — ${b.doneCriteria}`
      : PROTECTED_KINDS.includes(b.kind)
        ? `${BLOCK_LABEL[b.kind]} · 보호된 시간`
        : BLOCK_LABEL[b.kind];
    const complete = (e: React.MouseEvent) => {
      // 키보드로 눌렀으면(detail 0) 버튼이 사라진 뒤 초점을 적기 칸으로 옮긴다.
      if (e.detail === 0) requestAnimationFrame(() => document.getElementById('home-capture')?.focus());
      const at = new Date().toISOString();
      const after = upcomingBlocks(completeBlock(db.blocks, b.id, at), b.date, now).find(x => x.id !== b.id);
      update(d => ({ ...d, blocks: completeBlock(d.blocks, b.id, at) }));
      notify(after ? `블록 완료 — 다음은 ${after.start} ${after.title}` : '블록 완료 — 오늘 남은 블록 없음', () =>
        update(d => ({ ...d, blocks: undoComplete(d.blocks, b.id) })),
      );
    };
    const extend = () => {
      const r = extendBlock(db.blocks, b.id);
      if (!r.ok) return;
      // 화면의 값으로 검사하고, 저장은 최신 값 위에 다시 계산한다. 최신 값에서 막히면 그 이유를 알린다.
      let again: ReturnType<typeof extendBlock> = r;
      update(d => {
        again = extendBlock(d.blocks, b.id);
        return again.ok ? { ...d, blocks: again.blocks } : d;
      });
      // again 은 update 안에서 바뀌므로 타입 좁히기를 풀어 둔다.
      const done = again as ReturnType<typeof extendBlock>;
      if (!done.ok) {
        notify(extendWhy(done));
        return;
      }
      notify(`${done.from} → ${done.to}으로 늘렸어요`, () =>
        update(d => ({ ...d, blocks: d.blocks.map(x => (x.id === b.id && x.end === done.to ? { ...x, end: done.from } : x)) })),
      );
    };
    return (
      <>
        <Big min={p.left} tail="남음" />
        <h1 className="title">{b.title}</h1>
        <p className="cond">{sub}</p>
        <div className="track">
          <div className="bar" role="progressbar" aria-label="이 블록 진행" aria-valuenow={p.percent} aria-valuemin={0} aria-valuemax={100} aria-valuetext={`${p.total}분 중 ${p.elapsed}분 지남`}>
            <i style={{ '--p': `${p.percent}%` } as React.CSSProperties} />
          </div>
          <div className="ends">
            <span>{p.start} 시작</span>
            <span>
              {p.total}분 중 {p.elapsed}분 지남
            </span>
            <span>{p.end} 끝</span>
          </div>
        </div>
        {st.actionable && (
          <>
            <div className="blockacts">
              <button type="button" className="pri" onClick={complete}>
                블록 완료
              </button>
              <button type="button" onClick={extend} disabled={!ext?.ok} aria-describedby={ext && !ext.ok ? 'ext-why' : undefined}>
                10분 더
              </button>
            </div>
            {ext && !ext.ok && (
              <p className="blockacts-why" id="ext-why">
                {extendWhy(ext)}
              </p>
            )}
          </>
        )}
      </>
    );
  }
  if (st.kind === 'waiting') {
    const b = st.block;
    return (
      <>
        <Big min={toMin(b.start) - now} tail="뒤" />
        <h1 className="title">{b.title}</h1>
        <p className="cond">
          {b.start}부터 · {BLOCK_LABEL[b.kind]}
          {b.doneCriteria && ` · 끝낼 기준 — ${b.doneCriteria}`}
        </p>
      </>
    );
  }
  if (st.kind === 'goals') {
    return (
      <>
        <div className="num">
          {st.done}
          <i>/ {st.total}</i>
        </div>
        <p className="num-l">오늘 목표 완료</p>
        <h1 className="title">{st.goal.text}</h1>
        <p className="cond">남은 일정 블록이 없어서 아직 안 끝낸 목표를 보여 드려요.</p>
      </>
    );
  }
  if (st.kind === 'allDone') {
    return (
      <>
        <div className="num">
          {st.done}
          <i>/ {st.total}</i>
        </div>
        <p className="num-l">오늘 목표 완료</p>
        <h1 className="title">오늘 목표를 다 끝냈어요</h1>
        <p className="cond">남은 시간은 쉬어도 좋아요.</p>
      </>
    );
  }
  if (st.kind === 'dayDone') {
    return (
      <>
        <h1 className="title day-done">오늘 일정을 다 마쳤어요</h1>
        <p className="cond">떠오른 건 아래에 적어 두고, 내일 목표는 내일 정해요.</p>
      </>
    );
  }
  return null;
}

