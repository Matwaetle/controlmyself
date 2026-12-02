import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPE } from 'react';
import { dayBlocks, workMinutes } from '../lib/schedule.ts';
import { computeBudget } from '../lib/budget.ts';
import { addDays, fmtHM, minutesToHHMM, toMin } from '../lib/date.ts';
import { BLOCK_LABEL, type Block, type BlockKind } from '../lib/types.ts';
import {
  DAY_MIN, addMonths, clampDay, copyDay, monthGrid, moveBlock, normTime, parseQuick, putBlocks, resizeBlock, restoreBlock, snap, splitOvernight, undoPut,
  weekDays, type Draft,
} from '../lib/calendar.ts';
import { undoComplete } from '../lib/today.ts';
import type { ViewProps } from '../ui.tsx';

/**
 * 일정: 일간·주간 시간 격자 + 월간 달력.
 * 빈 칸을 끌면 그 시간으로 새 블록, 누르면 한 시간짜리. 블록을 끌면 옮기기, 아래 끝을 끌면 늘리기.
 * 겹침·보호 규칙은 putBlocks(checkBlock) — 어기면 제자리로 돌아가고 이유를 알린다.
 */

type View = 'day' | 'week' | 'month';
const KINDS = Object.keys(BLOCK_LABEL) as BlockKind[];
const HOUR = 48; // 한 시간 높이(px)
const WD = ['월', '화', '수', '목', '금', '토', '일'];
const WD_SUN = ['일', '월', '화', '수', '목', '금', '토'];

const ymd = (d: string) => d.split('-').map(Number);
const wdOf = (d: string) => {
  const [y, m, dd] = ymd(d);
  return WD_SUN[new Date(y, m - 1, dd).getDay()];
};
const hourLabel = (h: number) => (h === 0 ? '' : h < 12 ? `오전 ${h}시` : h === 12 ? '오후 12시' : `오후 ${h - 12}시`);
const span = (el: Element) => {
  const r = el.getBoundingClientRect();
  return { l: r.left, r: r.right };
};
const pos = (s: number, e: number) => ({ top: (s / 60) * HOUR, height: Math.max(((e - s) / 60) * HOUR, 14) });

interface Editor {
  id?: string; // 새 블록이면 없음
  date: string;
  start: string;
  end: string;
  title: string;
  kind: BlockKind;
  projectId: string;
  doneCriteria: string;
  /** 띄울 자리(화면 좌표): 이 가로 구간 옆, 높이 y 근처 */
  l: number;
  r: number;
  y: number;
}

type Drag =
  | { type: 'create'; date: string; anchor: number; cur: number; y: number; touch: boolean }
  | { type: 'move'; id: string; grab: number; date: string; start: number; moved: boolean; x0: number; y0: number; l: number; r: number; touch: boolean }
  | { type: 'resize'; id: string; end: number };

function initialView(): View {
  // ?cal=day|week|month 로 바로 열 수 있다(즐겨찾기·화면 검사용). 없으면 지난번 보기.
  const v = new URLSearchParams(location.search).get('cal') ?? localStorage.getItem('lifeos-cal-view');
  if (v === 'day' || v === 'week' || v === 'month') return v;
  return matchMedia('(max-width: 640px)').matches ? 'day' : 'week';
}

export function Schedule({ db, update, today, now, notify }: ViewProps) {
  const [view, setViewRaw] = useState<View>(initialView);
  const [date, setDate] = useState(today);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [quick, setQuick] = useState('');
  const [quickErr, setQuickErr] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const colsRef = useRef<HTMLDivElement>(null);

  const setView = (v: View) => {
    localStorage.setItem('lifeos-cal-view', v);
    setViewRaw(v);
    setEditor(null);
  };

  // 좁은 화면에서 7열은 읽을 수 없어 '주' 보기를 3일로 줄인다.
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 640px)').matches);
  useEffect(() => {
    const m = matchMedia('(max-width: 640px)');
    const f = () => setNarrow(m.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, []);
  const span3 = view === 'week' && narrow;
  const days = view === 'day' ? [date] : span3 ? [date, addDays(date, 1), addDays(date, 2)] : weekDays(date);
  const plannable = computeBudget(db.budget).plannableHours * 60;
  const projects = db.projects.filter(p => p.status !== 'DONE' && p.status !== 'STOPPED');
  const projName = (id?: string) => (id ? db.projects.find(p => p.id === id)?.name : undefined);

  // 날짜·보기를 바꿀 때: 오늘이 들어 있으면 지금 1시간 반 전, 아니면 오전 7시로 스크롤.
  const scrollKey = `${view}:${days[0]}`;
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const focus = days.includes(today) ? Math.max(0, now - 90) : 7 * 60;
    el.scrollTop = (focus / 60) * HOUR;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollKey]);

  /** 규칙을 지키면 저장하고 [되돌리기] 알림. 어기면 이유만 알리고 false. */
  const commit = (next: Block[], ok: string) => {
    const r = putBlocks(db.blocks, next);
    if (!r.ok) {
      notify(r.error);
      return false;
    }
    // 되돌리기는 이 블록들만(그 사이의 다른 편집·완료 기록은 지킨다).
    const prev = next.map(b => db.blocks.find(x => x.id === b.id));
    update(d => {
      const again = putBlocks(d.blocks, next);
      return again.ok ? { ...d, blocks: again.blocks } : d;
    });
    if (ok) notify(ok, () => undo(next, prev));
    return true;
  };
  const undo = (put: Block[], prev: (Block | undefined)[]) => {
    let skipped = 0;
    update(d => {
      const r = undoPut(d.blocks, put, prev);
      skipped = r.skipped;
      return { ...d, blocks: r.blocks };
    });
    if (skipped) notify(`${skipped}개는 그 사이 바뀌었거나 자리가 차서 그대로 뒀어요.`);
  };

  // ── 끌기 ──
  const minAt = (clientY: number) => {
    const el = colsRef.current;
    return el ? ((clientY - el.getBoundingClientRect().top) / HOUR) * 60 : 0;
  };
  const dayAt = (clientX: number) => {
    const el = colsRef.current;
    if (!el || days.length === 1) return days[0];
    const r = el.getBoundingClientRect();
    return days[Math.max(0, Math.min(days.length - 1, Math.floor(((clientX - r.left) / r.width) * days.length)))];
  };

  // 터치는 손가락으로 격자를 스크롤해야 하므로 끌기 대신 '누르기'만: 빈 칸 누르면 한 시간, 블록 누르면 고치기.
  // (늘리기 손잡이만 터치로도 끈다.) 스크롤이 시작되면 브라우저가 pointercancel 을 보내 취소된다.
  const onColDown = (e: RPE<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('.ev')) return;
    const touch = e.pointerType === 'touch';
    if (!touch) {
      e.preventDefault();
      colsRef.current?.setPointerCapture(e.pointerId);
    }
    const m = clampDay(minAt(e.clientY));
    setEditor(null);
    setDrag({ type: 'create', date: dayAt(e.clientX), anchor: m, cur: m, y: e.clientY, touch });
  };

  const onEvDown = (e: RPE<HTMLElement>, b: Block, resize = false) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setEditor(null); // 열린 카드가 옛 시각을 들고 있다가 되돌려 쓰지 않게(누르기면 곧 다시 열린다)
    const touch = e.pointerType === 'touch';
    if (!touch || resize) {
      e.preventDefault();
      colsRef.current?.setPointerCapture(e.pointerId);
    }
    if (resize) setDrag({ type: 'resize', id: b.id, end: toMin(b.end) });
    else setDrag({ type: 'move', id: b.id, grab: minAt(e.clientY) - toMin(b.start), date: b.date, start: toMin(b.start), moved: false, x0: e.clientX, y0: e.clientY, touch, ...span(e.currentTarget) });
  };

  const onMove = (e: RPE<HTMLDivElement>) => {
    if (!drag || (drag.type !== 'resize' && drag.touch)) return;
    if (drag.type === 'create') setDrag({ ...drag, cur: clampDay(minAt(e.clientY)), y: e.clientY });
    else if (drag.type === 'resize') setDrag({ ...drag, end: clampDay(minAt(e.clientY)) });
    else {
      const moved = drag.moved || Math.abs(e.clientY - drag.y0) > 4 || Math.abs(e.clientX - drag.x0) > 4;
      setDrag({ ...drag, moved, date: dayAt(e.clientX), start: minAt(e.clientY) - drag.grab });
    }
  };

  const preview = (dr: Drag | null): Block | null => {
    if (!dr || dr.type === 'create') return null;
    const b = db.blocks.find(x => x.id === dr.id);
    if (!b) return null;
    if (dr.type === 'resize') return resizeBlock(b, dr.end);
    return dr.moved ? moveBlock(b, dr.date, dr.start) : null;
  };

  const createRange = (dr: Extract<Drag, { type: 'create' }>): [number, number] => {
    const a = Math.min(dr.anchor, dr.cur);
    const z = Math.max(dr.anchor, dr.cur);
    if (z - a < 10) {
      const s = Math.min(DAY_MIN - 60, Math.floor(dr.anchor / 30) * 30);
      return [s, s + 60];
    }
    return [snap(a), Math.max(snap(a) + 15, snap(z))];
  };

  const openEdit = (b: Block, l: number, r: number, y: number) =>
    setEditor({ id: b.id, date: b.date, start: b.start, end: b.end, title: b.title, kind: b.kind, projectId: b.projectId ?? '', doneCriteria: b.doneCriteria ?? '', l, r, y });

  /** 그 날짜 칸의 가로 구간 */
  const colSpan = (d: string) => {
    const el = colsRef.current;
    if (!el) return { l: 0, r: 0 };
    const rc = el.getBoundingClientRect();
    const w = rc.width / days.length;
    const i = Math.max(0, days.indexOf(d));
    return { l: rc.left + w * i, r: rc.left + w * (i + 1) };
  };

  const onUp = () => {
    const dr = drag;
    setDrag(null);
    if (!dr) return;
    if (dr.type === 'create') {
      const [s, e] = createRange(dr);
      setEditor({ date: dr.date, start: minutesToHHMM(s), end: minutesToHHMM(e), title: '', kind: 'work', projectId: '', doneCriteria: '', ...colSpan(dr.date), y: Math.min(dr.y, colsRef.current ? colsRef.current.getBoundingClientRect().top + (createRange(dr)[0] / 60) * HOUR : dr.y) });
      return;
    }
    const b = db.blocks.find(x => x.id === dr.id);
    if (!b) return;
    if (dr.type === 'move' && !dr.moved) return openEdit(b, dr.l, dr.r, dr.y0);
    const p = preview(dr);
    if (!p || (p.date === b.date && p.start === b.start && p.end === b.end)) return;
    const where = p.date !== b.date ? `${ymd(p.date)[2]}일(${wdOf(p.date)}) ` : '';
    commit([p], dr.type === 'move' ? `${where}${p.start}–${p.end}로 옮겼어요` : `${p.end}까지로 바꿨어요`);
  };

  // ── 빠른 추가 ──
  // 빠른 추가의 '오늘' 기준: 보고 있는 날(일간), 오늘이 든 주·달이면 오늘, 아니면 보이는 첫날.
  const quickBase = view === 'day' ? date : view === 'month' ? (date.slice(0, 7) === today.slice(0, 7) ? today : date) : days.includes(today) ? today : days[0];
  const qp = quick.trim() ? parseQuick(quick, quickBase) : null;
  const qpBlocks = qp ? splitOvernight({ title: qp.title, kind: qp.kind }, qp.date, qp.start, qp.end, 'preview') : [];
  const qpCheck = qp ? putBlocks(db.blocks, qpBlocks) : null;

  const submitQuick = (e: React.SyntheticEvent) => {
    e.preventDefault();
    const q = qp;
    if (!q) return setQuickErr('시각을 넣어 주세요. 예: 19-20:30 물리 복습 · 내일 7시 운동');
    const next = splitOvernight({ title: q.title, kind: q.kind }, q.date, q.start, q.end);
    const when = q.date === today ? '오늘' : `${ymd(q.date)[1]}/${ymd(q.date)[2]}`;
    if (commit(next, `${when} ${q.start} '${q.title}' 넣었어요`)) {
      setQuick('');
      setQuickErr('');
      if (view !== 'month' && !days.includes(q.date)) setDate(q.date);
    }
  };

  const title = (() => {
    const [y, m, d] = ymd(date);
    if (view === 'day') return { big: `${m}월 ${d}일`, small: `${wdOf(date)}요일${date === today ? ' · 오늘' : ''}` };
    if (view === 'month') return { big: `${m}월`, small: `${y}년` };
    const [, m0, d0] = ymd(days[0]);
    const [, m6, d6] = ymd(days[days.length - 1]);
    return { big: m0 === m6 ? `${m0}월 ${d0}–${d6}일` : `${m0}월 ${d0}일 – ${m6}월 ${d6}일`, small: `${y}년` };
  })();
  const step = (n: number) => {
    setEditor(null);
    setDate(view === 'day' ? addDays(date, n) : view === 'week' ? addDays(date, (span3 ? 3 : 7) * n) : addMonths(date, n));
  };
  const onToday = view === 'day' ? date === today : view === 'week' ? days.includes(today) : date.slice(0, 7) === today.slice(0, 7);

  const copyPrev = () => {
    const from = addDays(date, -1);
    const r = copyDay(db.blocks, from, date);
    if (r.copied === 0) return notify(r.skipped ? '전날 블록이 모두 겹쳐서 넣지 못했어요.' : '전날 일정이 없어요.');
    const copies = r.blocks.slice(db.blocks.length);
    update(d => ({ ...d, blocks: copies.reduce((acc, c) => { const x = putBlocks(acc, [c]); return x.ok ? x.blocks : acc; }, d.blocks) }));
    notify(`전날 블록 ${r.copied}개를 복사했어요${r.skipped ? ` · ${r.skipped}개는 겹쳐서 건너뜀` : ''}`, () => undo(copies, copies.map(() => undefined)));
  };

  const dayWork = workMinutes(db.blocks, date);
  const pv = preview(drag);

  return (
    <div className="cal">
      <div className="cal-head">
        <div className="cal-title">
          <h2>{title.big}</h2>
          <span>{title.small}</span>
        </div>
        <div className="cal-tools">
          <div className="cal-nav">
            <button className="ghost" onClick={() => step(-1)} aria-label="이전">
              ‹
            </button>
            <button className="ghost today" onClick={() => setDate(today)} disabled={onToday}>
              오늘
            </button>
            <button className="ghost" onClick={() => step(1)} aria-label="다음">
              ›
            </button>
          </div>
          <div className="seg" role="tablist" aria-label="보기">
            {(['day', 'week', 'month'] as View[]).map(v => (
              <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)}>
                {v === 'day' ? '일' : v === 'week' ? (narrow ? '3일' : '주') : '월'}
              </button>
            ))}
          </div>
        </div>
      </div>

      <form className="quick" onSubmit={submitQuick}>
        <span className="plus" aria-hidden>
          +
        </span>
        <input
          value={quick}
          onChange={e => {
            setQuick(e.target.value);
            setQuickErr('');
          }}
          aria-label="빠른 추가"
          placeholder="예: 19-20:30 물리 복습"
        />
        <button type="submit" className="pri" disabled={!quick.trim()}>
          넣기
        </button>
      </form>
      {quickErr ? (
        <p className="quick-msg err">{quickErr}</p>
      ) : qp ? (
        <p className={`quick-msg preview ${qpCheck && !qpCheck.ok ? 'err' : ''}`} aria-live="polite">
          → {ymd(qp.date)[1]}월 {ymd(qp.date)[2]}일({wdOf(qp.date)}) {qp.start}–{qp.end === '00:00' ? '24:00' : qp.end} · {BLOCK_LABEL[qp.kind]} · {qp.title}
          {qpBlocks.length > 1 && ' · 자정에서 둘로 나눔'}
          {qpCheck && !qpCheck.ok && <> — {qpCheck.error}</>}
        </p>
      ) : quick.trim() ? (
        <p className="quick-msg">시각을 넣으면 여기서 미리 보여 줘요. 예: 19-20:30, 7시반, 오후 3시</p>
      ) : (
        <p className="quick-msg">{view === 'month' ? '날짜를 누르면 그날 시간표로 가요.' : '빈 칸을 누르거나 끌어서 만들고, 블록은 끌어서 옮기고 아래 끝을 끌어 늘려요.'}</p>
      )}

      {view !== 'month' && (
        <div className={`cal-main m-${view}`}>
        <div className={`grid-wrap v-${view}`}>
          <div className="grid-head" style={{ gridTemplateColumns: `var(--gutter) repeat(${days.length}, minmax(0, 1fr))` }}>
            <div className="corner">
              {view === 'day' && (
                <button className="ghost small" onClick={copyPrev} title="어제 블록을 오늘로 복사(겹치는 것은 건너뜀)">
                  어제 복사
                </button>
              )}
            </div>
            {days.map((d, i) => {
              const w = workMinutes(db.blocks, d);
              const inner = (
                <>
                  <span className="wd">{wdOf(d)}</span>
                  <span className="dn">{ymd(d)[2]}</span>
                  <span className={`wk ${w > plannable ? 'over' : ''}`}>{w > 0 ? `작업 ${fmtHM(w)}` : ' '}</span>
                </>
              );
              return view === 'week' ? (
                <button key={d} className={`dh ${d === today ? 'is-today' : ''}`} onClick={() => (setDate(d), setView('day'))} aria-label={`${ymd(d)[1]}월 ${ymd(d)[2]}일 하루 보기`}>
                  {inner}
                </button>
              ) : (
                <div key={d} className={`dh ${d === today ? 'is-today' : ''}`}>
                  {inner}
                </div>
              );
            })}
          </div>
          <div className="grid-body" ref={scroller}>
            <div className="grid-inner" style={{ height: 24 * HOUR }}>
              <div className="hours" aria-hidden>
                {Array.from({ length: 24 }, (_, h) => (
                  <span key={h} style={{ top: h * HOUR }}>
                    {hourLabel(h)}
                  </span>
                ))}
              </div>
              <div
                className="cols"
                ref={colsRef}
                style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}
                onPointerDown={onColDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={() => setDrag(null)}
              >
                {days.map(d => {
                  const list = dayBlocks(db.blocks, d).filter(b => !(pv && b.id === pv.id));
                  const ghost = drag?.type === 'create' && drag.date === d ? createRange(drag) : null;
                  const pending = editor && !editor.id && editor.date === d && !drag ? [toMin(editor.start), toMin(editor.end) || DAY_MIN] : null;
                  return (
                    <div key={d} className={`col ${d === today ? 'is-today' : ''}`}>
                      {list.map(b => (
                        <Ev key={b.id} b={b} today={today} now={now} proj={projName(b.projectId)} onDown={onEvDown} onOpen={openEdit} />
                      ))}
                      {pv && pv.date === d && <Ev b={pv} today={today} now={now} proj={projName(pv.projectId)} dragging invalid={!putBlocks(db.blocks, [pv]).ok} />}
                      {ghost && (
                        <div className="ev ghost" style={pos(ghost[0], ghost[1])}>
                          <span className="t">
                            {minutesToHHMM(ghost[0])}–{minutesToHHMM(ghost[1])}
                          </span>
                        </div>
                      )}
                      {pending && pending[1] > pending[0] && <div className="ev ghost" style={pos(pending[0], pending[1])} />}
                      {d === today && <div className="nowline" style={{ top: (now / 60) * HOUR }} aria-hidden />}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <p className={`daysum ${view === 'day' && dayWork > plannable ? 'over' : ''}`}>
            {view === 'day' ? (
              <>
                작업 블록 <b>{fmtHM(dayWork)}</b> · 하루 배정 가능 <b>{fmtHM(plannable)}</b>
                {dayWork > plannable && <> → <b>{fmtHM(dayWork - plannable)} 넘침</b>. 수면·여가는 그대로 두고 작업을 미루거나 범위를 줄여요.</>}
              </>
            ) : (
              <>
                하루 배정 가능 <b>{fmtHM(plannable)}</b> · 넘친 날은 날짜 아래 작업 시간이 진하게 보여요.
              </>
            )}
          </p>
        </div>
        {view === 'day' && <DayAside db={db} date={date} today={today} work={dayWork} plannable={plannable} update={update} />}
        </div>
      )}

      <p className="legend" aria-label="블록 종류">
        {KINDS.map(k => (
          <span key={k} className={`k-${k}`}>
            <i aria-hidden />
            {BLOCK_LABEL[k]}
          </span>
        ))}
        <span className="prot">빗금 = 줄이지 않는 보호 시간</span>
      </p>

      {view === 'month' && <Month db={db} date={date} today={today} plannable={plannable} onPick={d => (setDate(d), setView('day'))} />}

      {editor && (
        <EditorCard
          key={editor.id ?? `${editor.date}${editor.start}${editor.end}`}
          ed={editor}
          block={editor.id ? db.blocks.find(b => b.id === editor.id) : undefined}
          projects={projects}
          onClose={() => setEditor(null)}
          onSave={(next, msg) => commit(next, msg) && setEditor(null)}
          onDelete={b => {
            update(d => ({ ...d, blocks: d.blocks.filter(x => x.id !== b.id) }));
            setEditor(null);
            notify(`'${b.title}'을 지웠어요`, () => {
              let ok = true;
              update(d => {
                const r = restoreBlock(d.blocks, b);
                ok = r !== null;
                return r ? { ...d, blocks: r } : d;
              });
              if (!ok) notify('그 사이 같은 시간에 다른 블록이 들어와서 되살리지 못했어요.');
            });
          }}
          onUndoDone={b => {
            update(d => ({ ...d, blocks: undoComplete(d.blocks, b.id) }));
            setEditor(null);
          }}
        />
      )}
    </div>
  );
}

function Ev({
  b, today, now, proj, dragging, invalid, onDown, onOpen,
}: {
  b: Block;
  today: string;
  now: number;
  proj?: string;
  dragging?: boolean;
  invalid?: boolean;
  onDown?: (e: RPE<HTMLElement>, b: Block, resize?: boolean) => void;
  onOpen?: (b: Block, l: number, r: number, y: number) => void;
}) {
  const s = toMin(b.start);
  const e = toMin(b.end);
  const len = e - s;
  const past = b.date < today || (b.date === today && e <= now);
  const isNow = !b.doneAt && b.date === today && s <= now && now < e;
  const cls = ['ev', `k-${b.kind}`, past && 'past', isNow && 'now', b.doneAt && 'done', dragging && 'dragging', invalid && 'invalid', len <= 30 && 'short', len <= 60 && 'compact']
    .filter(Boolean)
    .join(' ');
  return (
    <div
      className={cls}
      style={pos(s, e)}
      role={dragging ? undefined : 'button'}
      tabIndex={dragging ? -1 : 0}
      aria-label={`${b.start}–${b.end} ${BLOCK_LABEL[b.kind]} ${b.title}${b.doneAt ? ' (완료)' : ''}`}
      onPointerDown={ev => onDown?.(ev, b)}
      onKeyDown={ev => {
        if (ev.key === 'Enter' || ev.key === ' ') {
          ev.preventDefault();
          const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
          onOpen?.(b, r.left, r.right, r.top);
        }
      }}
    >
      <span className="n">{b.title}</span>
      <span className="t">
        {b.start}–{b.end}
        {proj && len > 45 ? ` · ${proj}` : ''}
      </span>
      {b.doneCriteria && len >= 90 && <span className="c">완료 조건 · {b.doneCriteria}</span>}
      {!dragging && <span className="grip" onPointerDown={ev => onDown?.(ev, b, true)} aria-hidden />}
    </div>
  );
}

/** 일간 넓은 화면 오른쪽: 그날의 목표·작업 시간·블록 진행 */
function DayAside({ db, date, today, work, plannable, update }: { db: ViewProps['db']; date: string; today: string; work: number; plannable: number; update: ViewProps['update'] }) {
  const goals = db.goals.filter(g => g.date === date);
  const acts = dayBlocks(db.blocks, date).filter(b => b.kind === 'work' || b.kind === 'exercise');
  const over = work - plannable;
  return (
    <aside className="day-aside" aria-label="이날 요약">
      <section>
        <h3>작업 시간</h3>
        <p className="big">
          {fmtHM(work)}
          <small> / {fmtHM(plannable)}</small>
        </p>
        <div className="meter" aria-hidden>
          <i style={{ width: `${Math.min(100, (work / Math.max(1, plannable)) * 100)}%` }} />
        </div>
        <p className={over > 0 ? 'warnline' : 'sub'}>{over > 0 ? `${fmtHM(over)} 넘쳤어요` : work > 0 ? `${fmtHM(-over)} 남았어요` : '아직 작업 블록이 없어요'}</p>
      </section>
      <section>
        <h3>{date === today ? '오늘의 목표' : '그날의 목표'}</h3>
        {goals.length === 0 ? (
          <p className="sub">목표는 홈에서 세워요(하루 3개까지).</p>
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
      </section>
      {acts.length > 0 && (
        <section>
          <h3>할 블록</h3>
          <ul className="acts">
            {acts.map(b => (
              <li key={b.id} className={b.doneAt ? 'done' : ''}>
                <span className="tm">{b.start}</span>
                <span>{b.title}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}

function Month({ db, date, today, plannable, onPick }: { db: ViewProps['db']; date: string; today: string; plannable: number; onPick: (d: string) => void }) {
  const cells = useMemo(() => monthGrid(date), [date]);
  const month = date.slice(0, 7);
  return (
    <div className="month" style={{ gridTemplateRows: `auto repeat(${cells.length / 7}, minmax(0, 1fr))` }}>
      {WD.map(w => (
        <div key={w} className="mh">
          {w}
        </div>
      ))}
      {cells.map(d => {
        // 매일 같은 수면은 칸만 차지하니 빼고, 작업·운동을 먼저 보인다.
        const RANK: Record<BlockKind, number> = { work: 0, exercise: 1, fixed: 2, rest: 3, leisure: 4, sleep: 5 };
        const list = dayBlocks(db.blocks, d)
          .filter(b => b.kind !== 'sleep')
          .sort((a, b) => RANK[a.kind] - RANK[b.kind] || toMin(a.start) - toMin(b.start));
        const w = workMinutes(db.blocks, d);
        const goals = db.goals.filter(g => g.date === d);
        return (
          <button key={d} className={`mc ${d.slice(0, 7) !== month ? 'other' : ''} ${d === today ? 'is-today' : ''}`} onClick={() => onPick(d)} aria-label={`${ymd(d)[1]}월 ${ymd(d)[2]}일, 블록 ${list.length}개`}>
            <span className="mn">{ymd(d)[2]}</span>
            <span className="ml">
              {list.slice(0, 3).map(b => (
                <span key={b.id} className={`chip k-${b.kind} ${b.doneAt ? 'done' : ''}`}>
                  <i>{b.start}</i> {b.title}
                </span>
              ))}
              {list.length > 3 && <span className="more">+{list.length - 3}개</span>}
            </span>
            {(w > 0 || goals.length > 0) && (
              <span className={`mw ${w > plannable ? 'over' : ''}`}>
                {[w > 0 && `작업 ${fmtHM(w)}`, goals.length > 0 && `목표 ${goals.filter(g => g.done).length}/${goals.length}`].filter(Boolean).join(' · ')}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function EditorCard({
  ed, block, projects, onClose, onSave, onDelete, onUndoDone,
}: {
  ed: Editor;
  block?: Block;
  projects: ViewProps['db']['projects'];
  onClose: () => void;
  onSave: (next: Block[], msg: string) => void;
  onDelete: (b: Block) => void;
  onUndoDone: (b: Block) => void;
}) {
  const [f, setF] = useState(ed);
  const [start, setStart] = useState(ed.start);
  const [end, setEnd] = useState(ed.end);
  const [more, setMore] = useState(Boolean(ed.doneCriteria || ed.projectId));
  const [err, setErr] = useState('');
  const card = useRef<HTMLFormElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);

  // 누른 자리 옆에 띄우되 화면 밖으로 나가지 않게. 좁은 화면은 CSS 가 아래 시트로 바꾼다.
  useLayoutEffect(() => {
    const el = card.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = ed.r + 10;
    if (left + w > innerWidth - 12) left = ed.l - w - 10;
    left = Math.max(12, Math.min(innerWidth - w - 12, left));
    const top = Math.max(12, Math.min(innerHeight - h - 12, ed.y - 40));
    setAt({ left, top });
  }, [ed.l, ed.r, ed.y, more]);

  // 자리를 잡아 보이게 된 뒤에 제목 칸으로 초점(숨긴 채로는 autoFocus 가 안 먹는다).
  const placed = at !== null;
  useEffect(() => {
    if (placed) card.current?.querySelector<HTMLInputElement>('.evtitle')?.focus();
  }, [placed]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const onDown = (e: PointerEvent) => {
      const t = e.target as HTMLElement;
      if (card.current && !card.current.contains(t) && !t.closest('.col, .toasts')) onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [onClose]);

  const s = normTime(start);
  const e = normTime(end, true);
  const overnight = Boolean(s && e && e !== '24:00' && toMin(e) <= toMin(s));
  const len = s && e ? (overnight ? DAY_MIN - toMin(s) + toMin(e) : toMin(e) - toMin(s)) : 0;

  const save = (ev: React.SyntheticEvent) => {
    ev.preventDefault();
    if (!s || !e) return setErr('시각을 19:00 이나 1930 처럼 적어 주세요.');
    if (e === s) return setErr('끝 시간이 시작과 같아요.');
    const draft: Draft = {
      title: f.title.trim() || BLOCK_LABEL[f.kind],
      kind: f.kind,
      projectId: f.projectId || undefined,
      doneCriteria: f.doneCriteria.trim() || undefined,
      ...(block?.doneAt ? { doneAt: block.doneAt } : {}),
    };
    onSave(splitOvernight(draft, f.date, s, e, block?.id), overnight ? '자정을 넘겨서 두 블록으로 나눠 넣었어요' : block ? '' : `'${draft.title}' 넣었어요`);
  };

  const [, m, d] = ymd(f.date);

  return (
    <form
      ref={card}
      className="evcard"
      style={at ? { left: at.left, top: at.top } : { visibility: 'hidden' }}
      onSubmit={save}
      role="dialog"
      aria-label={block ? '블록 고치기' : '새 블록'}
    >
      <input
        className="evtitle"
        value={f.title}
        onChange={x => setF({ ...f, title: x.target.value })}
        placeholder={block ? '제목' : `무엇을 할까요? (비우면 '${BLOCK_LABEL[f.kind]}')`}
        aria-label="제목"
      />
      <div className="evtime">
        <span className="evdate">
          {m}월 {d}일 {wdOf(f.date)}
        </span>
        <input value={start} onChange={x => setStart(x.target.value)} onBlur={() => s && setStart(s)} aria-label="시작" inputMode="numeric" className={s ? '' : 'bad'} />
        <span aria-hidden>–</span>
        <input value={end} onChange={x => setEnd(x.target.value)} onBlur={() => e && setEnd(e)} aria-label="끝" inputMode="numeric" className={e ? '' : 'bad'} />
        <span className="evlen">{len > 0 ? fmtHM(len) : ''}</span>
      </div>
      {overnight && <p className="evnote">자정을 넘겨요 — 다음 날 00:00–{e} 블록으로 나눠 저장해요.</p>}
      <div className="kinds" role="radiogroup" aria-label="종류">
        {KINDS.map(k => (
          <button type="button" key={k} role="radio" aria-checked={f.kind === k} className={`kind k-${k}`} onClick={() => setF({ ...f, kind: k })}>
            <i aria-hidden />
            {BLOCK_LABEL[k]}
          </button>
        ))}
      </div>
      {more ? (
        <div className="evmore">
          {projects.length > 0 && (
            <div className="projs" role="radiogroup" aria-label="프로젝트">
              {[{ id: '', name: '프로젝트 없음' }, ...projects].map(p => (
                <button type="button" key={p.id} role="radio" aria-checked={f.projectId === p.id} onClick={() => setF({ ...f, projectId: p.id })}>
                  {p.name}
                </button>
              ))}
            </div>
          )}
          <input value={f.doneCriteria} onChange={x => setF({ ...f, doneCriteria: x.target.value })} placeholder="완료 조건 — 예: 개념 정리 + 문제 10개" aria-label="완료 조건" />
        </div>
      ) : (
        <button type="button" className="link addmore" onClick={() => setMore(true)}>
          + 프로젝트 · 완료 조건
        </button>
      )}
      {err && <p className="evnote err">{err}</p>}
      <div className="evacts">
        {block && (
          <button type="button" className="link danger" onClick={() => onDelete(block)}>
            지우기
          </button>
        )}
        {block?.doneAt && (
          <button type="button" className="link" onClick={() => onUndoDone(block)}>
            완료 되돌리기
          </button>
        )}
        <span className="sp" />
        <button type="button" className="ghost" onClick={onClose}>
          닫기
        </button>
        <button type="submit" className="pri">
          {block ? '저장' : '넣기'}
        </button>
      </div>
    </form>
  );
}
