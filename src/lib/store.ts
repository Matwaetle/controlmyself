import { useCallback, useEffect, useRef, useState } from 'react';
import type { DB } from './types.ts';

export type SaveState = 'loading' | 'saved' | 'saving' | 'error' | 'conflict';
export type Update = (fn: (db: DB) => DB) => void;

/**
 * 서버의 data/lifeos.json 과 동기화한다. 변경은 즉시 화면에 반영하고, 저장은 한 번에 하나씩 순서대로 보낸다.
 * 다른 탭에서 먼저 저장했으면(409) 서버의 최신 내용을 보여 주고, 이 탭의 버전은 버리지 않고 보관해 둔다.
 * 사용자가 "이 탭 버전으로 덮어쓰기" 또는 "최신 내용 유지"를 고른다.
 */
export function useStore() {
  const [db, setDb] = useState<DB | null>(null);
  const [state, setState] = useState<SaveState>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const rev = useRef(0);
  const latest = useRef<DB | null>(null);
  const inflight = useRef(false);
  const dirty = useRef(false);
  /** 로컬 변경마다 1씩 오른다. 진행 중이던 재로드 응답이 그 사이 변경을 덮어쓰지 않게 한다. */
  const gen = useRef(0);
  /** 충돌로 저장되지 못한 이 탭의 버전 */
  const lost = useRef<DB | null>(null);

  const reload = useCallback(async () => {
    const startGen = gen.current;
    try {
      const r = await fetch('/api/db');
      if (!r.ok) throw new Error(`불러오기 실패 (${r.status})`);
      const body = (await r.json()) as { rev: number; db: DB };
      // 응답을 기다리는 동안 편집이 있었으면 이 응답은 버린다.
      if (gen.current !== startGen || dirty.current || inflight.current) return;
      rev.current = body.rev;
      latest.current = body.db;
      setDb(body.db);
      setState(lost.current ? 'conflict' : 'saved');
      setLoadError(null);
    } catch (e) {
      if (!latest.current) setLoadError((e as Error).message);
      setState('error');
    }
  }, []);

  const flush = useCallback(async () => {
    if (inflight.current || !dirty.current || !latest.current) return;
    inflight.current = true;
    dirty.current = false;
    const sending = latest.current;
    setState('saving');
    let failed = false;
    try {
      const r = await fetch('/api/db', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rev: rev.current, db: sending }),
      });
      if (r.status === 409) {
        const body = (await r.json()) as { rev: number; db: DB };
        // 보내던 것 + 그 사이 쌓인 편집(latest)을 통째로 보관한다.
        lost.current = latest.current;
        rev.current = body.rev;
        latest.current = body.db;
        dirty.current = false;
        gen.current++;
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
      dirty.current = true; // 재시도 버튼이나 다음 변경 때 다시 보낸다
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
      gen.current++;
      latest.current = next;
      setDb(next);
      dirty.current = true;
      void flush();
    },
    [flush],
  );

  /** 충돌 해결: 보관한 이 탭 버전으로 최신 서버 내용을 덮어쓴다. */
  const keepMine = useCallback(() => {
    if (!lost.current) return;
    const mine = lost.current;
    lost.current = null;
    gen.current++;
    latest.current = mine;
    setDb(mine);
    dirty.current = true;
    void flush();
  }, [flush]);

  /** 충돌 해결: 서버의 최신 내용을 유지하고 이 탭 버전은 버린다. */
  const keepLatest = useCallback(() => {
    lost.current = null;
    setState('saved');
  }, []);

  useEffect(() => {
    void reload();
    // 다른 탭에서 바꾼 내용을 돌아왔을 때 반영 (저장할 것이 없을 때만)
    const onFocus = () => {
      if (!dirty.current && !inflight.current) void reload();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reload]);

  return { db, update, state, loadError, retry: flush, reload, keepMine, keepLatest };
}
