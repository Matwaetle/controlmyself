import { computeBudget } from '../lib/budget.ts';
import { fmtHours } from '../lib/date.ts';
import { MODE_LABEL, type Budget, type Mode } from '../lib/types.ts';
import type { ViewProps } from '../ui.tsx';

const FIELDS: { key: keyof Budget; label: string; hint: string }[] = [
  { key: 'sleep', label: '수면', hint: '보호: 8~10시간 기회' },
  { key: 'fixed', label: '고정 일정', hint: '수업·자습·기숙사 일정 (자습을 여기 넣었으면 작업에서 또 세지 않기)' },
  { key: 'meals', label: '식사·이동', hint: '' },
  { key: 'leisure', label: '여가', hint: '보호: 성과 경쟁으로 만들지 않기' },
  { key: 'exercise', label: '운동', hint: '' },
  { key: 'buffer', label: '버퍼', hint: '예상 못 한 일 대비' },
];

export function Settings({ db, update }: ViewProps) {
  const b = db.budget;
  const r = computeBudget(b);
  const setBudget = (key: keyof Budget, v: number) => {
    if (!Number.isFinite(v) || v < 0 || v > 24) return;
    if (key === 'planRatio' && (v < 0.5 || v > 1)) return;
    update(d => ({ ...d, budget: { ...d.budget, [key]: v } }));
  };

  const exportJson = () => {
    const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `lifeos-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div className="grid">
      <section className="card">
        <h2>하루 시간 예산</h2>
        <p className="muted">수면과 여가를 먼저 확보하고 남은 시간에만 작업을 배치해요.</p>
        <div className="fields budget">
          {FIELDS.map(f => (
            <label key={f.key}>
              {f.label}
              <span className="unit">
                <input
                  type="number"
                  min={0}
                  max={24}
                  step={0.5}
                  value={b[f.key]}
                  onChange={e => setBudget(f.key, e.target.valueAsNumber)}
                />
                시간
              </span>
              {f.hint && <small className="muted">{f.hint}</small>}
            </label>
          ))}
          <label>
            계획 배정 비율
            <span className="unit">
              <input
                type="number"
                min={0.5}
                max={1}
                step={0.05}
                value={b.planRatio}
                onChange={e => setBudget('planRatio', e.target.valueAsNumber)}
              />
            </span>
            <small className="muted">남은 시간의 80~85%만 배정 (초기 정책)</small>
          </label>
        </div>
        <div className={`result ${r.infeasible ? 'bad' : ''}`}>
          <div>
            개인 작업 시간 <b>{fmtHours(r.workHours)}</b>
          </div>
          <div>
            실제 배정 가능 <b>{fmtHours(r.plannableHours)}</b>
          </div>
        </div>
        {r.infeasible && (
          <p className="error">
            하루 24시간을 넘었어요. 수면·여가는 줄이지 않아요 — 고정 일정을 다시 확인하거나, 일을 연기·위임하거나, 범위를 줄이세요.
          </p>
        )}
        {r.warnings.includes('SLEEP_LOW') && <p className="warn">수면이 8시간보다 적어요. 기본 제약은 8~10시간 수면 기회예요.</p>}
        {r.warnings.includes('RATIO_HIGH') && <p className="warn">배정 비율이 85%를 넘으면 계획이 자주 깨져요.</p>}
        {b.planRatio < 0.8 && <p className="muted">배정 비율이 초기 정책(80~85%)보다 낮아요. 여유가 많은 설정이에요.</p>}
      </section>

      <section className="card">
        <h2>설정</h2>
        <div className="fields">
          <label>
            지금 모드
            <select
              value={db.settings.mode}
              onChange={e => update(d => ({ ...d, settings: { ...d.settings, mode: e.target.value as Mode } }))}
            >
              {(Object.keys(MODE_LABEL) as Mode[]).map(m => (
                <option key={m} value={m}>
                  {MODE_LABEL[m]} 모드
                </option>
              ))}
            </select>
            <small className="muted">휴식 모드에서는 홈의 목표·경고를 숨겨요</small>
          </label>
          <label>
            활성 프로젝트 제한 (WIP)
            <input
              type="number"
              min={1}
              max={10}
              value={db.settings.wipLimit}
              onChange={e => {
                const v = Math.round(e.target.valueAsNumber);
                if (v >= 1 && v <= 10) update(d => ({ ...d, settings: { ...d.settings, wipLimit: v } }));
              }}
            />
            <small className="muted">기본 3개</small>
          </label>
        </div>
        <h3>데이터</h3>
        <p className="muted">
          모든 데이터는 이 컴퓨터의 <code>data/lifeos.json</code>에만 저장돼요(직전 버전은 <code>lifeos.bak.json</code>).
        </p>
        <button onClick={exportJson}>JSON으로 내보내기</button>
      </section>
    </div>
  );
}
