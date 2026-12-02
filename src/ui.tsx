import { useEffect, useRef, type ReactNode } from 'react';
import type { DB } from './lib/types.ts';
import type { Update } from './lib/store.ts';

export interface ViewProps {
  db: DB;
  update: Update;
  today: string;
  now: number; // 자정부터 분
  go: (tab: Tab) => void;
  /** 화면 아래 짧은 알림. undo 가 있으면 [되돌리기] 버튼이 붙는다. */
  notify: (msg: string, undo?: () => void) => void;
}

export type Tab = 'home' | 'projects' | 'schedule' | 'inbox' | 'retro' | 'settings';

/** 네이티브 <dialog> 모달. open 이 true 인 동안 열려 있고, Esc·배경 닫기는 onClose 로 전달한다. */
export function Modal({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="modal" onClose={onClose} aria-labelledby="modal-title">
      {open && (
        <>
          <h3 id="modal-title">{title}</h3>
          {children}
        </>
      )}
    </dialog>
  );
}

export function daysUntil(today: string, date: string): number {
  const [a, b] = [today, date].map(s => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  });
  return Math.round((b - a) / 86400000);
}

export function DDay({ today, date }: { today: string; date?: string }) {
  if (!date) return null;
  const n = daysUntil(today, date);
  const cls = n < 0 ? 'badge danger' : n <= 7 ? 'badge warn' : 'badge';
  return <span className={cls}>{n === 0 ? 'D-day' : n > 0 ? `D-${n}` : `D+${-n}`}</span>;
}
