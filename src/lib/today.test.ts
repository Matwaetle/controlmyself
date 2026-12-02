import { describe, expect, it } from 'vitest';
import { emptyDB, type Block, type DB } from './types.ts';
import {
  bigParts, completeBlock, currentBlock, extendBlock, extendWhy, homeAlerts, homeState, nextBlock, progress, undoComplete, upcomingBlocks, workTime,
} from './today.ts';
import { fmtHM, fmtKoDate, minutesToHHMM, toMin } from './date.ts';
import { MAX_GOALS, restoreGoal } from './goals.ts';
import { pushToast } from './toast.ts';

const D = '2026-12-02';
const blk = (id: string, start: string, end: string, kind: Block['kind'] = 'work', extra: Partial<Block> = {}): Block => ({
  id, date: D, start, end, title: id, kind, ...extra,
});
const db = (over: Partial<DB> = {}): DB => ({ ...emptyDB(), ...over });

describe('지금·다음 블록', () => {
  const bs = [blk('a', '19:00', '20:50'), blk('b', '20:50', '21:10', 'rest'), blk('c', '21:10', '23:00')];
  it('start == now 이면 지금 블록', () => expect(currentBlock(bs, D, toMin('19:00'))?.id).toBe('a'));
  it('end − 1분까지 지금 블록, end 에서는 다음 블록으로', () => {
    expect(currentBlock(bs, D, toMin('20:49'))?.id).toBe('a');
    expect(currentBlock(bs, D, toMin('20:50'))?.id).toBe('b');
  });
  it('완료한 블록은 지금 블록이 아니다', () => {
    const done = completeBlock(bs, 'a', '2026-12-02T19:30:00Z');
    expect(currentBlock(done, D, toMin('19:40'))).toBeUndefined();
    expect(nextBlock(done, D, toMin('19:40'))?.id).toBe('b');
  });
  it('블록 사이에는 지금 블록이 없고 다음 블록이 있다', () => {
    const gap = [blk('a', '09:00', '10:00'), blk('c', '11:00', '12:00')];
    expect(currentBlock(gap, D, toMin('10:30'))).toBeUndefined();
    expect(nextBlock(gap, D, toMin('10:30'))?.id).toBe('c');
  });
  it('24:00 에 끝나는 블록은 23:59 에도 지금 블록', () => {
    expect(currentBlock([blk('n', '23:00', '24:00', 'leisure')], D, toMin('23:59'))?.id).toBe('n');
  });
  it('오늘 카드는 끝나지 않고 완료 안 된 블록만', () => {
    const done = completeBlock(bs, 'b', 'x');
    expect(upcomingBlocks(done, D, toMin('19:40')).map(b => b.id)).toEqual(['a', 'c']);
  });
  it('되돌리면 다시 지금 블록', () => {
    const done = completeBlock(bs, 'a', 'x');
    expect(undoComplete(done, 'a').find(b => b.id === 'a')).not.toHaveProperty('doneAt');
  });
});

describe('진행·표기', () => {
  it('110분 중 40분 지남', () => {
    expect(progress(blk('a', '19:00', '20:50'), toMin('19:40'))).toMatchObject({ total: 110, elapsed: 40, left: 70, percent: 36 });
  });
  it('119분은 분, 120분부터 시간', () => {
    expect(bigParts(119)).toEqual([{ n: 119, u: '분' }]);
    expect(bigParts(120)).toEqual([{ n: 2, u: '시간' }]);
    expect(bigParts(125)).toEqual([{ n: 2, u: '시간' }, { n: 5, u: '분' }]);
  });
  it('시간 글자', () => {
    expect(fmtHM(54)).toBe('54분');
    expect(fmtHM(114)).toBe('1시간 54분');
    expect(fmtHM(120)).toBe('2시간');
    expect(minutesToHHMM(1440)).toBe('24:00');
    expect(fmtKoDate('2026-12-02')).toBe('12월 2일 수요일');
  });
});

describe('홈 상태', () => {
  const now = toMin('19:40');
  it('휴식 모드가 가장 먼저', () => {
    expect(homeState(db({ settings: { mode: 'rest', wipLimit: 3 }, blocks: [blk('a', '19:00', '20:00')] }), D, now).kind).toBe('rest');
  });
  it('작업 블록이면 진행 + 버튼 있음, 여가면 버튼 없음', () => {
    expect(homeState(db({ blocks: [blk('a', '19:00', '20:00')] }), D, now)).toMatchObject({ kind: 'active', actionable: true });
    expect(homeState(db({ blocks: [blk('a', '19:00', '20:00', 'leisure')] }), D, now)).toMatchObject({ kind: 'active', actionable: false });
  });
  it('목표 0개여도 다음 블록이 있으면 대기 (빈 화면이 아님)', () => {
    expect(homeState(db({ blocks: [blk('a', '21:00', '22:00')] }), D, now).kind).toBe('waiting');
  });
  it('블록도 목표도 없으면 빈 상태', () => {
    expect(homeState(db(), D, now)).toEqual({ kind: 'empty', total: 3 });
  });
  it('오늘 블록이 다 끝났고 목표가 0개면 빈 상태가 아니라 일정 마침', () => {
    expect(homeState(db({ blocks: [blk('a', '08:00', '09:00')] }), D, now)).toEqual({ kind: 'dayDone' });
    expect(homeState(db({ blocks: completeBlock([blk('a', '19:00', '23:00')], 'a', 'x') }), D, now)).toEqual({ kind: 'dayDone' });
  });
  it('블록 없고 목표만 있으면 첫 미완료 목표, 다 했으면 모두 완료', () => {
    const goals = [
      { id: 'g1', date: D, text: '하나', done: true },
      { id: 'g2', date: D, text: '둘', done: false },
    ];
    expect(homeState(db({ goals }), D, now)).toMatchObject({ kind: 'goals', done: 1, total: 2, goal: { id: 'g2' } });
    expect(homeState(db({ goals: goals.map(g => ({ ...g, done: true })) }), D, now)).toMatchObject({ kind: 'allDone', done: 2, total: 2 });
  });
});

describe('10분 더', () => {
  it('빈 시간이면 늘린다', () => {
    const r = extendBlock([blk('a', '19:00', '20:50'), blk('c', '21:10', '22:00')], 'a');
    expect(r).toMatchObject({ ok: true, from: '20:50', to: '21:00' });
  });
  it('다음 블록과 겹치면 늘리지 않는다', () => {
    const r = extendBlock([blk('a', '19:00', '20:50'), blk('b', '20:50', '21:10', 'rest')], 'a');
    expect(r).toMatchObject({ ok: false, reason: 'OVERLAP', conflict: { id: 'b' } });
  });
  it('여가·수면과 겹치면 보호 사유', () => {
    const r = extendBlock([blk('a', '22:00', '23:00'), blk('l', '23:00', '24:00', 'leisure')], 'a');
    expect(r).toMatchObject({ ok: false, reason: 'PROTECTED' });
  });
  it('24:00 을 넘기지 않는다', () => {
    expect(extendBlock([blk('a', '23:00', '23:55')], 'a')).toMatchObject({ ok: true, to: '24:00' });
    expect(extendBlock([blk('a', '23:00', '24:00')], 'a')).toEqual({ ok: false, reason: 'DAY_END' });
  });
});

describe('확인할 것', () => {
  // 기본 예산: 24 − (8.5+9+2+2+0.5+0.5) = 1.5시간 × 0.85 = 76.5분 → 77분(반올림)
  it('남은 작업이 쓸 수 있는 시간보다 많으면 모자람 경고', () => {
    const d = db({ blocks: [blk('a', '19:00', '20:50'), blk('c', '21:10', '23:00')] });
    const wt = workTime(d, D, toMin('19:40'));
    expect(wt).toEqual({ remaining: 70 + 110, usable: 77 - 40 });
    const a = homeAlerts(d, D, toMin('19:40'))[0];
    expect(a.title).toBe('오늘 남은 작업이 2시간 23분 모자랍니다.');
    expect(a.action?.tab).toBe('schedule');
  });
  it('쓸 수 있는 시간은 0 아래로 내려가지 않는다', () => {
    const d = db({ blocks: [blk('a', '08:00', '12:00')] });
    expect(workTime(d, D, toMin('13:00'))).toEqual({ remaining: 0, usable: 0 });
    expect(homeAlerts(d, D, toMin('13:00'))).toEqual([]);
  });
  it('완료한 블록의 남은 시간은 세지 않고, 이미 지난 시간만 쓴 시간으로 센다', () => {
    const d = db({ blocks: completeBlock([blk('a', '19:00', '20:50')], 'a', 'x') });
    expect(workTime(d, D, toMin('19:40'))).toEqual({ remaining: 0, usable: 77 - 40 });
  });
  it('새 인박스는 굵지 않은 한 줄', () => {
    const d = db({ inbox: [{ id: 'i', text: 't', createdAt: '', status: 'new' }] });
    expect(homeAlerts(d, D, 0)).toEqual([{ id: 'inbox', title: '정리 안 한 인박스 1개', action: { label: '보기', tab: 'inbox' }, plain: true }]);
  });
});

describe('10분 더 — 막힌 이유 문구', () => {
  it('완료한 블록과 겹치면 "완료한 블록"이라고 말한다', () => {
    const r = extendBlock([blk('a', '19:00', '20:50'), blk('b', '20:50', '21:10', 'work', { doneAt: '2026-12-02T20:00:00Z' })], 'a');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(extendWhy(r)).toBe('완료한 블록(20:50 b)과 겹쳐서 늘릴 수 없어요.');
  });
  it('완료하지 않은 다음 블록이면 "다음 블록"', () => {
    const r = extendBlock([blk('a', '19:00', '20:50'), blk('b', '20:50', '21:10', 'rest')], 'a');
    if (!r.ok) expect(extendWhy(r)).toBe('다음 블록(20:50 b)과 겹쳐서 늘릴 수 없어요.');
  });
  it('완료한 여가 블록과 겹쳐도 "완료한 블록"', () => {
    const r = extendBlock([blk('a', '22:00', '23:00'), blk('l', '23:00', '24:00', 'leisure', { doneAt: '2026-12-02T23:30:00Z' })], 'a');
    if (!r.ok) expect(extendWhy(r)).toBe('완료한 블록(23:00 l)과 겹쳐서 늘릴 수 없어요.');
    else throw new Error('막혀야 함');
  });
  it('NOT_FOUND 도 빈 문구가 아니다', () => {
    const r = extendBlock([blk('a', '19:00', '20:50')], 'zz');
    expect(r).toEqual({ ok: false, reason: 'NOT_FOUND' });
    if (!r.ok) expect(extendWhy(r)).not.toBe('');
  });
});

describe('목표 되돌리기', () => {
  const g = (id: string, date = D) => ({ id, date, text: id, done: false });
  it('빈자리가 있으면 되살린다', () => {
    expect(restoreGoal([g('a')], g('b'))?.map(x => x.id)).toEqual(['a', 'b']);
  });
  it(`그날 목표가 ${MAX_GOALS}개면 되살리지 않는다`, () => {
    expect(restoreGoal([g('a'), g('b'), g('c')], g('d'))).toBeNull();
  });
  it('다른 날 목표는 세지 않는다', () => {
    expect(restoreGoal([g('a', '2026-12-01'), g('b', '2026-12-01'), g('c', '2026-12-01')], g('d'))).not.toBeNull();
  });
  it('이미 있으면 그대로', () => {
    const gs = [g('a')];
    expect(restoreGoal(gs, g('a'))).toBe(gs);
  });
});

describe('알림 쌓기', () => {
  const t = (id: number, undo = false) => ({ id, msg: String(id), undo: undo ? () => {} : undefined });
  it('3개를 넘으면 되돌리기 없는 알림부터 뺀다', () => {
    expect(pushToast([t(1, true), t(2), t(3)], t(4)).map(x => x.id)).toEqual([1, 3, 4]);
  });
  it('모두 되돌리기가 있으면 가장 오래된 것을 뺀다', () => {
    expect(pushToast([t(1, true), t(2, true), t(3, true)], t(4)).map(x => x.id)).toEqual([2, 3, 4]);
  });
  it('3개 이하면 그대로 쌓는다', () => {
    expect(pushToast([t(1)], t(2)).map(x => x.id)).toEqual([1, 2]);
  });
});
