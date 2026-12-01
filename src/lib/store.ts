import { useCallback, useEffect, useRef, useState } from 'react';
import type { DB } from './types.ts';

export type SaveState = 'loading' | 'saved' | 'saving' | 'error' | 'conflict';
export type Update = (fn: (db: DB) => DB) => void;

/**
 * 서버의 data/lifeos.json 과 동기화한다. 변경은 즉시 화면에 반영하고, 저장은 한 번에 하나씩 순서대로 보낸다.
 * 다른 탭에서 먼저 저장했으면(409) 최신 내용을 불러오고 알린다.
 */
export function useStore() {
  const [db, setDb] = useState<DB | null>(null);
  const [state, setState] = useState<SaveState>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const rev = useRef(0);
  const latest = useRef<DB | null>(null);
  const inflight = useRef(false);
  const dirty = useRef(false);

  const reload = useCallback(async () => {
    try {
      const r = await fetch('/api/db');
      if (!r.ok) throw new Error(`불러오기 실패 (${r.status})`);
      const body = (await r.json()) as { rev: number; db: DB };
      rev.current = body.rev;
      latest.current = body.db;
      setDb(body.db);
      setState('saved');
      setLoadError(null);
    } catch (e) {
      setLoadError((e as Error).message);
      setState('error');
    }
  }, []);

  const flush = useCallback(async () => {
    if (inflight.current || !dirty.current || !latest.current) return;
    inflight.current = true;
    dirty.current = false;
    setState('saving');
    let failed = false;
    try {
      const r = await fetch('/api/db', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rev: rev.current, db: latest.current }),
      });
      if (r.status === 409) {
        const body = (await r.json()) as { rev: number; db: DB };
        rev.current = body.rev;
        latest.current = body.db;
        dirty.current = false;
        setDb(body.db);
        setState('conflict');
        failed = true;
      } else if (!r.ok) {
        throw new Error(String(r.status));
      } else {
        rev.current = ((await r.json()) as { rev: number }).rev;
        setState(dirty.current ? 'saving' : 'saved');
      }
    } catch {
      dirty.current = true; // 다음 변경 때 다시 시도
      setState('error');
      failed = true;
    } finally {
      inflight.current = false;
    }
    if (!failed && dirty.current) void flush();
  }, []);

  const update: Update = useCallback(
    fn => {
      if (!latest.current) return;
      const next = fn(latest.current);
      if (next === latest.current) return;
      latest.current = next;
      setDb(next);
      dirty.current = true;
      void flush();
    },
    [flush],
  );

  useEffect(() => {
    void reload();
    // 다른 탭에서 바꾼 내용을 돌아왔을 때 반영 (저장할 것이 없을 때만)
    const onFocus = () => {
      if (!dirty.current && !inflight.current) void reload();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload]);

  return { db, update, state, loadError, retry: flush, reload };
}
