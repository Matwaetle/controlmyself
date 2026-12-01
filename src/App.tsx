import { useEffect, useRef, useState } from 'react';
import { useStore } from './lib/store.ts';
import { dateStr, nowMin, uid } from './lib/date.ts';
import { MODE_LABEL, type Mode } from './lib/types.ts';
import type { Tab } from './ui.tsx';
import { Home } from './views/Home.tsx';
import { Projects } from './views/Projects.tsx';
import { Schedule } from './views/Schedule.tsx';
import { Inbox } from './views/Inbox.tsx';
import { RetroView } from './views/Retro.tsx';
import { Settings } from './views/Settings.tsx';

const TABS: { id: Tab; label: string }[] = [
  { id: 'home', label: '홈' },
  { id: 'projects', label: '프로젝트' },
  { id: 'schedule', label: '일정' },
  { id: 'inbox', label: '인박스' },
  { id: 'retro', label: '회고' },
  { id: 'settings', label: '시간 예산·설정' },
];

const SAVE_LABEL = {
  loading: '불러오는 중…',
  saved: '저장됨',
  saving: '저장 중…',
  error: '저장 실패 — 서버가 켜져 있는지 확인',
  conflict: '저장 충돌',
} as const;

function tabFromHash(): Tab {
  const h = location.hash.slice(1) as Tab;
  return TABS.some(t => t.id === h) ? h : 'home';
}

export function App() {
  const { db, update, state, loadError, retry, reload, keepMine, keepLatest } = useStore();
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [clock, setClock] = useState(() => new Date());
  const [capture, setCapture] = useState('');
  const [captured, setCaptured] = useState(false);
  const captureRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 30_000);
    const onHash = () => setTab(tabFromHash());
    // Quick Capture: Ctrl+K 또는 입력 중이 아닐 때 '/'
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable]');
      if ((e.ctrlKey && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing)) {
        e.preventDefault();
        captureRef.current?.focus();
      }
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(t);
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const go = (t: Tab) => {
    location.hash = t;
    setTab(t);
  };

  if (!db) {
    return (
      <div className="boot">
        <h1>LIFE OS</h1>
        {loadError ? (
          <>
            <p className="error">{loadError}</p>
            <button onClick={() => void reload()}>다시 시도</button>
          </>
        ) : (
          <p>불러오는 중…</p>
        )}
      </div>
    );
  }

  const today = dateStr(clock);
  const now = nowMin(clock);

  const submitCapture = (e: React.SyntheticEvent) => {
    e.preventDefault();
    const text = capture.trim();
    if (!text) return;
    update(d => ({ ...d, inbox: [{ id: uid(), text, createdAt: new Date().toISOString(), status: 'new' }, ...d.inbox] }));
    setCapture('');
    setCaptured(true);
    setTimeout(() => setCaptured(false), 1500);
  };

  const newInbox = db.inbox.filter(i => i.status === 'new').length;
  const props = { db, update, today, now, go };

  return (
    <div className={`app mode-${db.settings.mode}`}>
      <header className="top">
        <div className="brand">
          LIFE OS
          <select
            aria-label="현재 모드"
            value={db.settings.mode}
            onChange={e => update(d => ({ ...d, settings: { ...d.settings, mode: e.target.value as Mode } }))}
          >
            {(Object.keys(MODE_LABEL) as Mode[]).map(m => (
              <option key={m} value={m}>
                {MODE_LABEL[m]} 모드
              </option>
            ))}
          </select>
        </div>
        <form className="capture" onSubmit={submitCapture}>
          <input
            ref={captureRef}
            value={capture}
            onChange={e => setCapture(e.target.value)}
            placeholder="떠오른 아이디어·할 일 바로 적기 (Ctrl+K 또는 /)"
            aria-label="빠른 기록"
          />
          <button type="submit">{captured ? '적었어요 ✓' : '인박스로'}</button>
        </form>
        <span className={`save save-${state}`} role="status">
          {SAVE_LABEL[state]}
          {state === 'error' && (
            <button className="link" onClick={() => void retry()}>
              재시도
            </button>
          )}
        </span>
      </header>
      {state === 'conflict' && (
        <div className="conflict" role="alert">
          다른 탭(또는 창)에서 먼저 저장해서 이 탭의 최근 변경이 저장되지 않았어요. 지금 화면은 최신 저장본이에요.
          <button onClick={keepMine}>이 탭 버전으로 덮어쓰기</button>
          <button className="link" onClick={keepLatest}>
            최신 저장본 유지 (이 탭 변경 버리기)
          </button>
        </div>
      )}
      <nav className="tabs">
        {TABS.map(t => (
          <a key={t.id} href={`#${t.id}`} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}>
            {t.label}
            {t.id === 'inbox' && newInbox > 0 && <span className="count">{newInbox}</span>}
          </a>
        ))}
      </nav>
      <main>
        {tab === 'home' && <Home {...props} />}
        {tab === 'projects' && <Projects {...props} />}
        {tab === 'schedule' && <Schedule {...props} />}
        {tab === 'inbox' && <Inbox {...props} />}
        {tab === 'retro' && <RetroView {...props} />}
        {tab === 'settings' && <Settings {...props} />}
      </main>
    </div>
  );
}
