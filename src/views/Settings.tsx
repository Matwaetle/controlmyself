import { useState } from 'react';
import { computeBudget } from '../lib/budget.ts';
import { fmtHM } from '../lib/date.ts';
import { signedIn } from '../lib/store.ts';
import { MODE_LABEL, type Budget, type Mode } from '../lib/types.ts';
import type { ViewProps } from '../ui.tsx';

type Key = Exclude<keyof Budget, 'planRatio'>;

const ROWS: { key: Key; label: string; hint: string; protect?: boolean }[] = [
  { key: 'sleep', label: '수면', hint: '8~10시간 기회', protect: true },
  { key: 'fixed', label: '고정 일정', hint: '수업·자습·기숙사 — 자습을 여기 넣었으면 작업에서 또 세지 않기' },
  { key: 'meals', label: '식사·이동', hint: '' },
  { key: 'leisure', label: '여가', hint: '성과 경쟁으로 만들지 않기', protect: true },
  { key: 'exercise', label: '운동', hint: '' },
  { key: 'buffer', label: '버퍼', hint: '예상 못 한 일 대비' },
];

const RATIOS = [0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 1];

const MODE_HINT: Record<Mode, string> = {
  exam: '시험 범위 중심',
  research: '실험·자료 정리 중심',
  dev: '만들기 중심',
  balance: '골고루',
  rest: '홈의 목표·경고를 숨겨요',
};

const hrs = (h: number) => fmtHM(h * 60);

export function Settings({ db, update }: ViewProps) {
  const b = db.budget;
  const r = computeBudget(b);
  const set = (key: keyof Budget, v: number) => {
    if (!Number.isFinite(v) || v < 0 || v > 24) return;
    if (key === 'planRatio' && (v < 0.5 || v > 1)) return;
    update(d => ({ ...d, budget: { ...d.budget, [key]: Math.round(v * 100) / 100 } }));
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `lifeos-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const free = Math.max(0, r.workHours);
  const segs = [...ROWS.map(x => ({ key: x.key as string, label: x.label, h: b[x.key], protect: x.protect })), { key: 'work', label: '작업', h: free, protect: false }];
  const total = Math.max(24, segs.reduce((s, x) => s + x.h, 0));

  return (
    <div className="budget">
      <section className="bud-hero" aria-labelledby="bud-h">
        <p className="kick" id="bud-h">
          하루 시간 예산
        </p>
        <div className={`bud-num ${r.infeasible ? 'bad' : ''}`}>
          {r.infeasible ? <span className="neg">{hrs(-r.workHours)} 넘침</span> : <span>{hrs(r.plannableHours)}</span>}
        </div>
        <p className="bud-cap">
          {r.infeasible ? (
            '하루 24시간을 넘었어요. 수면·여가는 줄이지 않아요 — 고정 일정을 다시 보거나 일을 미루세요.'
          ) : (
            <>
              하루에 작업 블록으로 계획할 수 있는 시간
              <br />
              남는 시간 <b>{hrs(free)}</b> × 계획 비율 <b>{Math.round(b.planRatio * 100)}%</b>
            </>
          )}
        </p>

        <div className="day24" role="img" aria-label={segs.map(s => `${s.label} ${hrs(s.h)}`).join(', ')}>
          {segs.map(s =>
            s.h > 0 ? (
              <div key={s.key} className={`seg24 s-${s.key}`} style={{ flexGrow: s.h, flexBasis: 0 }} title={`${s.label} ${hrs(s.h)}`}>
                {(s.h / total >= 0.075 || (s.key === 'work' && s.h / total >= 0.045)) && (
                  <span>
                    {s.label}
                    <i>{s.h}시간</i>
                  </span>
                )}
              </div>
            ) : null,
          )}
        </div>
        <div className="ticks" aria-hidden>
          {[0, 6, 12, 18, 24].map(t => (
            <span key={t}>{t}시</span>
          ))}
        </div>
        <p className="legend24" aria-hidden>
          {segs.map(s => (
            <span key={s.key}>
              <i className={`s-${s.key}`} />
              {s.label} {hrs(s.h)}
            </span>
          ))}
        </p>
        {r.warnings.includes('SLEEP_LOW') && <p className="note-line">수면이 8시간보다 적어요. 기본은 8~10시간 수면 기회예요.</p>}
      </section>

      <div className="bud-cols">
        <section className="bud-rows" aria-label="하루에 먼저 떼어 둘 시간">
          <h3>먼저 떼어 둘 시간</h3>
          <p className="sub">이걸 다 빼고 남는 시간에만 작업을 넣어요.</p>
          <ul>
            {ROWS.map(x => (
              <li key={x.key}>
                <i className={`sw s-${x.key}`} aria-hidden />
                <div className="lbl">
                  <span>
                    {x.label}
                    {x.protect && <em>보호</em>}
                  </span>
                  {x.hint && <small>{x.hint}</small>}
                </div>
                <Stepper value={b[x.key]} step={0.5} min={0} max={24} unit="시간" label={x.label} onChange={v => set(x.key, v)} />
              </li>
            ))}
            <li className="rest">
              <i className="sw s-work" aria-hidden />
              <div className="lbl">
                <span>남는 시간</span>
                <small>24시간에서 위를 뺀 것</small>
              </div>
              <span className="val">{r.infeasible ? '없음' : hrs(free)}</span>
            </li>
          </ul>
        </section>

        <div className="bud-side">
          <section aria-labelledby="ratio-h">
            <h3 id="ratio-h">남는 시간 중 계획에 넣을 비율</h3>
            <p className="sub">다 채우면 하루가 자주 깨져요. 처음엔 80~85%.</p>
            <div className="chips" role="radiogroup" aria-labelledby="ratio-h">
              {[...new Set([...RATIOS, b.planRatio])].sort().map(v => (
                <button key={v} role="radio" aria-checked={b.planRatio === v} onClick={() => set('planRatio', v)}>
                  {Math.round(v * 100)}%{v === 0.85 && <small>권장</small>}
                </button>
              ))}
            </div>
            {r.warnings.includes('RATIO_HIGH') && <p className="note-line">85%를 넘으면 계획이 자주 깨져요.</p>}
            {b.planRatio < 0.8 && <p className="sub">80%보다 낮아요 — 여유가 많은 설정이에요.</p>}
          </section>

          <section aria-labelledby="mode-h">
            <h3 id="mode-h">지금 모드</h3>
            <div className="modes" role="radiogroup" aria-labelledby="mode-h">
              {(Object.keys(MODE_LABEL) as Mode[]).map(m => (
                <button key={m} role="radio" aria-checked={db.settings.mode === m} onClick={() => update(d => ({ ...d, settings: { ...d.settings, mode: m } }))}>
                  <span>{MODE_LABEL[m]}</span>
                  <small>{MODE_HINT[m]}</small>
                </button>
              ))}
            </div>
          </section>

          <section className="wip">
            <div>
              <h3>한 번에 집중할 프로젝트</h3>
              <p className="sub">넘으면 새 프로젝트를 켤 때 하나를 고르게 해요. 기본 3개.</p>
            </div>
            <Stepper
              value={db.settings.wipLimit}
              step={1}
              min={1}
              max={10}
              unit="개"
              label="활성 프로젝트 제한"
              onChange={v => update(d => ({ ...d, settings: { ...d.settings, wipLimit: Math.round(v) } }))}
            />
          </section>

          <section className="data">
            <h3>데이터</h3>
            <p className="sub">
              {signedIn()
                ? '로그인한 계정의 클라우드 저장소(Cloudflare D1)에 저장돼요. 어느 기기에서 열어도 같아요.'
                : '이 컴퓨터에서 띄운 개발 서버라 data/lifeos.json 에 저장돼요(배포판은 계정별 클라우드 저장소).'}
            </p>
            <button onClick={exportJson}>JSON으로 내려받기</button>
          </section>
        </div>
      </div>
    </div>
  );
}

function Stepper({
  value, step, min, max, unit, label, onChange,
}: {
  value: number;
  step: number;
  min: number;
  max: number;
  unit: string;
  label: string;
  onChange: (v: number) => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text !== null) {
      const v = Number(text);
      if (Number.isFinite(v) && v >= min && v <= max) onChange(v);
      setText(null);
    }
  };
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" onClick={() => onChange(Math.max(min, value - step))} disabled={value <= min} aria-label={`${label} ${step}${unit} 줄이기`}>
        −
      </button>
      <input
        value={text ?? String(value)}
        inputMode="decimal"
        aria-label={`${label}(${unit})`}
        onChange={e => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          if (e.key === 'Enter') commit();
          if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            // 적던 숫자가 있으면 그것을 기준으로
            const t = text !== null ? Number(text) : value;
            const base = Number.isFinite(t) ? t : value;
            setText(null);
            onChange(Math.min(max, Math.max(min, base + (e.key === 'ArrowUp' ? step : -step))));
          }
        }}
      />
      <span className="u">{unit}</span>
      <button type="button" onClick={() => onChange(Math.min(max, value + step))} disabled={value >= max} aria-label={`${label} ${step}${unit} 늘리기`}>
        +
      </button>
    </div>
  );
}
