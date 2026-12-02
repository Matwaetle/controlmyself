import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from './lib/store.ts';
import { dateStr, nowMin, uid } from './lib/date.ts';
import { Modal, type Tab } from './ui.tsx';
import { Backdrop } from './Backdrop.tsx';
import { pushToast, type Toast } from './lib/toast.ts';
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
  { id: 'settings', label: '시간 예산' },
];

const SAVE_LABEL = {
  loading: '불러오는 중…',
  saved: '저장됨',
  saving: '저장 중…',
  error: '저장 실패 — 서버가 켜져 있는지 확인',
  conflict: '저장 충돌',
} as const;

const TOAST_MS = 6000;

function tabFromHash(): Tab {
  const h = location.hash.slice(1) as Tab;
  return TABS.some(t => t.id === h) ? h : 'home';
}

/** 개발 모드에서만: ?now=2026-12-02T19:40 으로 시각을 고정한다(시안과 같은 장면을 찍기 위해). 배포 빌드에서는 무시. */
function fixedClock(): Date | null {
  if (!import.meta.env.DEV) return null;
  const v = new URLSearchParams(location.search).get('now');
  if (!v || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v)) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}


export function App() {
  const { db, update, state, loadError, retry, reload, keepMine, keepLatest } = useStore();
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [clock, setClock] = useState(() => fixedClock() ?? new Date());
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);
  const [capOpen, setCapOpen] = useState(false);
  const [capText, setCapText] = useState('');

  useEffect(() => {
    const fixed = fixedClock();
    const tick = () => setClock(new Date());
    const t = fixed ? undefined : setInterval(tick, 15_000);
    // 절전·다른 탭에서 돌아오면 바로 시각을 맞춘다(인터벌은 숨은 탭에서 늦어진다).
    const onWake = () => !fixed && document.visibilityState === 'visible' && tick();
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    const onHash = () => setTab(tabFromHash());
    // 빠른 기록: Ctrl+K, 또는 입력 중이 아닐 때 '/'.
    // 홈 본문에 적기 칸이 있으면 거기로, 없으면(다른 탭·빈 상태·휴식) 작은 기록 창.
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable]');
      if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing && !e.ctrlKey && !e.altKey && !e.metaKey)) {
        e.preventDefault();
        const inline = document.getElementById('home-capture');
        if (inline) inline.focus();
        else setCapOpen(true);
      }
    };
    window.addEventListener('hashchange', onHash);
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('hashchange', onHash);
      window.removeEventListener('keydown', onKey);
    };
  }, []);


  // 알림은 쌓인다(최대 3개, 넘치면 되돌리기 없는 것부터 뺌). 새 알림이 와도 앞 알림의 [되돌리기]가 6초 전에 사라지지 않게.
  const notify = useCallback(
    (msg: string, undo?: () => void) => setToasts(ts => pushToast(ts, { id: ++toastSeq.current, msg, undo })),
    [],
  );
  const dismiss = useCallback((id: number) => setToasts(ts => ts.filter(t => t.id !== id)), []);

  const go = (t: Tab) => {
    location.hash = t;
    setTab(t);
  };

  if (!db) {
    return (
      <>
        <Backdrop />
        <div className="boot">
          <div className="logo" style={{ justifyContent: 'center' }}>
            Life <i>OS</i>
          </div>
          {loadError ? (
            <>
              <p className="error">{loadError}</p>
              <button onClick={() => void reload()}>다시 시도</button>
            </>
          ) : (
            <p className="muted">불러오는 중…</p>
          )}
        </div>
      </>
    );
  }

  const today = dateStr(clock);
  const now = nowMin(clock);
  const newInbox = db.inbox.filter(i => i.status === 'new').length;
  const props = { db, update, today, now, go, notify };

  const submitCap = (e: React.SyntheticEvent) => {
    e.preventDefault();
    const text = capText.trim();
    if (!text) return;
    update(d => ({ ...d, inbox: [{ id: uid(), text, createdAt: new Date().toISOString(), status: 'new' }, ...d.inbox] }));
    setCapText('');
    setCapOpen(false);
    notify(`인박스에 담았어요 · 정리 안 한 것 ${newInbox + 1}개`);
  };

  return (
    <>
      <Backdrop />
      <div className={`app mode-${db.settings.mode}`}>
        <header className="top">
          <div className="logo">
            <span>
              Life <i>OS</i>
            </span>
            {/* 저장됨일 때는 비워 둔다(조용히). 오류·충돌·저장 중만 보인다. */}
            {/* 화면 낭독기에는 오류·충돌만 알린다("저장 중"이 편집마다 읽히지 않게). */}
            <span className={`save save-${state}`} aria-live={state === 'error' || state === 'conflict' ? 'polite' : 'off'}>
              {state !== 'saved' && SAVE_LABEL[state]}
              {state === 'error' && (
                <button className="link" onClick={() => void retry()}>
                  재시도
                </button>
              )}
            </span>
          </div>
          <nav className="pill" aria-label="주 메뉴">
            {TABS.map(t => (
              <a
                key={t.id}
                href={`#${t.id}`}
                className={t.id === 'settings' ? 'wide' : undefined}
                aria-current={tab === t.id ? 'page' : undefined}
                onClick={() => setTab(t.id)}
              >
                {t.label}
                {t.id === 'inbox' && newInbox > 0 && <sup aria-label={`정리 안 한 것 ${newInbox}개`}>{newInbox}</sup>}
              </a>
            ))}
            <a
              href="#settings"
              className="more"
              aria-label="더보기: 시간 예산·설정"
              aria-current={tab === 'settings' ? 'page' : undefined}
              onClick={() => setTab('settings')}
            >
              더보기
            </a>
          </nav>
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
        {tab === 'home' && <Home {...props} />}
        {tab !== 'home' && (
          <main>
            {tab === 'projects' && <Projects {...props} />}
            {tab === 'schedule' && <Schedule {...props} />}
            {tab === 'inbox' && <Inbox {...props} />}
            {tab === 'retro' && <RetroView {...props} />}
            {tab === 'settings' && <Settings {...props} />}
          </main>
        )}
      </div>

      <Modal open={capOpen} title="떠오른 것 바로 적기" onClose={() => setCapOpen(false)}>
        <div className="capdialog">
          <p className="muted">인박스에 담아 두고 나중에 정리해요.</p>
          <form onSubmit={submitCap}>
            <input autoFocus value={capText} onChange={e => setCapText(e.target.value)} aria-label="떠오른 것" placeholder="예: KYPT 실험 장비 목록" />
            <button type="submit">적기</button>
          </form>
        </div>
      </Modal>

      <div className="toasts" role="region" aria-label="알림">
        <div role="status">
          {toasts.map(t => (
            <ToastItem key={t.id} toast={t} onClose={dismiss} />
          ))}
        </div>
      </div>
    </>
  );
}

/** 알림 하나. 6초 뒤 사라지고, 마우스가 올라가 있거나 초점이 있으면 기다린다. */
function ToastItem({ toast, onClose }: { toast: Toast; onClose: (id: number) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      timer = setTimeout(() => {
        const el = ref.current;
        if (el && (el.contains(document.activeElement) || el.matches(':hover'))) arm();
        else onClose(toast.id);
      }, TOAST_MS);
    };
    arm();
    return () => clearTimeout(timer);
  }, [toast.id, onClose]);
  return (
    <div className="toast" ref={ref}>
      <span>{toast.msg}</span>
      {toast.undo && (
        <button
          onClick={() => {
            onClose(toast.id);
            toast.undo!();
          }}
        >
          되돌리기
        </button>
      )}
      <button className="x" aria-label="알림 닫기" onClick={() => onClose(toast.id)}>
        ✕
      </button>
    </div>
  );
}
