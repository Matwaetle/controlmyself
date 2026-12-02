import { describe, expect, it } from 'vitest';
import type { Block } from './types.ts';
import {
  addMonths, copyDay, restoreBlock, undoPut, monthGrid, moveBlock, normTime, parseQuick, putBlocks, resizeBlock, splitOvernight, weekDays, weekStart,
} from './calendar.ts';

const D = '2026-12-02'; // 수요일

const blk = (id: string, start: string, end: string, kind: Block['kind'] = 'work', date = D): Block => ({ id, date, start, end, title: id, kind });

describe('주·달 계산', () => {
  it('주는 월요일부터', () => {
    expect(weekStart(D)).toBe('2026-11-30');
    expect(weekStart('2026-12-06')).toBe('2026-11-30'); // 일요일
    expect(weekDays(D)).toHaveLength(7);
    expect(weekDays(D)[6]).toBe('2026-12-06');
  });
  it('달 격자는 7의 배수이고 1일과 말일을 품는다', () => {
    const g = monthGrid(D);
    expect(g.length % 7).toBe(0);
    expect(g).toContain('2026-12-01');
    expect(g).toContain('2026-12-31');
    expect(g[0]).toBe('2026-11-30');
  });
  it('달 넘기기(연도 경계)', () => {
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-01');
    expect(addMonths('2027-01-01', -1)).toBe('2026-12-01');
  });
});

describe('끌어 옮기기·늘리기', () => {
  it('길이를 지키고 15분에 맞춘다', () => {
    const m = moveBlock(blk('a', '19:00', '20:30'), '2026-12-03', 8 * 60 + 7);
    expect(m).toMatchObject({ date: '2026-12-03', start: '08:00', end: '09:30' });
  });
  it('하루 밖으로 나가지 않는다', () => {
    expect(moveBlock(blk('a', '19:00', '21:00'), D, 23 * 60)).toMatchObject({ start: '22:00', end: '24:00' });
    expect(moveBlock(blk('a', '19:00', '21:00'), D, -30)).toMatchObject({ start: '00:00', end: '02:00' });
  });
  it('늘리기는 최소 15분, 최대 24:00', () => {
    expect(resizeBlock(blk('a', '19:00', '20:00'), 19 * 60)).toMatchObject({ end: '19:15' });
    expect(resizeBlock(blk('a', '19:00', '20:00'), 2000)).toMatchObject({ end: '24:00' });
  });
});

describe('자정 넘김은 둘로', () => {
  const draft = { title: '수면', kind: 'sleep' as const };
  it('23:00~07:00 → 그날 ~24:00 + 다음 날 00:00~07:00', () => {
    const r = splitOvernight(draft, D, '23:00', '07:00');
    expect(r.map(b => [b.date, b.start, b.end])).toEqual([
      [D, '23:00', '24:00'],
      ['2026-12-03', '00:00', '07:00'],
    ]);
  });
  it('끝 00:00 은 24:00 으로 본다', () => {
    expect(splitOvernight(draft, D, '22:00', '00:00').map(b => b.end)).toEqual(['24:00']);
  });
});

describe('putBlocks — 규칙은 checkBlock 그대로', () => {
  const ex = [blk('s', '00:00', '07:00', 'sleep'), blk('w', '19:00', '20:00')];
  it('겹치면 전부 취소', () => {
    const r = putBlocks(ex, [blk('n', '20:00', '21:00'), blk('m', '19:30', '20:30')]);
    expect(r.ok).toBe(false);
  });
  it('수면과 겹치면 보호 문구', () => {
    const r = putBlocks(ex, [blk('n', '06:00', '08:00')]);
    expect(r.ok === false && r.error).toContain('보호');
  });
  it('같은 id 는 교체(자기 자신과는 안 겹침)', () => {
    const r = putBlocks(ex, [blk('w', '19:30', '20:30')]);
    expect(r.ok && r.blocks.find(b => b.id === 'w')?.start).toBe('19:30');
    expect(r.ok && r.blocks).toHaveLength(2);
  });
});

describe('copyDay', () => {
  it('완료 기록은 빼고, 겹치는 것은 건너뛴다', () => {
    const src = [{ ...blk('a', '09:00', '10:00', 'work', '2026-12-01'), doneAt: 'x' }, blk('b', '19:00', '20:00', 'work', '2026-12-01'), blk('c', '19:30', '20:00')];
    const r = copyDay(src, '2026-12-01', D);
    expect(r.copied).toBe(1);
    expect(r.skipped).toBe(1);
    expect(r.blocks.find(b => b.date === D && b.start === '09:00')?.doneAt).toBeUndefined();
  });
});

describe('빠른 추가 parseQuick', () => {
  it('19-20:30 물리 복습', () => {
    expect(parseQuick('19-20:30 물리 복습', D)).toEqual({ date: D, start: '19:00', end: '20:30', title: '물리 복습', kind: 'work' });
  });
  it('내일 7시~8시반 운동 → 운동 종류, 다음 날', () => {
    expect(parseQuick('내일 7시~8시반 운동', D)).toMatchObject({ date: '2026-12-03', start: '07:00', end: '08:30', kind: 'exercise', title: '운동' });
  });
  it('시각 하나면 한 시간', () => {
    expect(parseQuick('오후 3시 국어', D)).toMatchObject({ start: '15:00', end: '16:00', title: '국어' });
  });
  it('오전·오후 없이 끝이 이르면 12시간 더함', () => {
    expect(parseQuick('11-1 점심 자습', D)).toMatchObject({ start: '11:00', end: '13:00' });
  });
  it('자정 넘김은 끝이 시작보다 이른 채로 돌려준다', () => {
    expect(parseQuick('수면 23:00-7:00', D)).toMatchObject({ start: '23:00', end: '07:00', kind: 'sleep' });
  });
  it('저녁 7시-9시 → 19~21', () => {
    expect(parseQuick('저녁 7시-9시 KYPT', D)).toMatchObject({ start: '19:00', end: '21:00', title: 'KYPT' });
  });
  it('시각이 없으면 null, 숫자만은 시각 아님', () => {
    expect(parseQuick('국어 3단원', D)).toBeNull();
    expect(parseQuick('문제 10', D)).toBeNull();
  });
  it('제목 속 숫자 범위는 시각이 아님', () => {
    expect(parseQuick('물리 3-5장 복습', D)).toBeNull();
    expect(parseQuick('수학 10-20번 19시', D)).toMatchObject({ start: '19:00', title: '수학 10-20번' });
  });
  it('시작=끝은 거절, 밤 12시는 자정', () => {
    expect(parseQuick('오전 10-오전 10 회의', D)).toBeNull();
    expect(parseQuick('밤 11시-밤 12시 정리', D)).toMatchObject({ start: '23:00', end: '24:00' });
  });
  it('22-24 는 자정까지', () => {
    expect(parseQuick('22-24 정리', D)).toMatchObject({ start: '22:00', end: '24:00' });
  });
});

describe('normTime', () => {
  it.each([
    ['7', '07:00'], ['19', '19:00'], ['730', '07:30'], ['1930', '19:30'], ['7:5', '07:05'], ['7시 30분', '07:30'], ['19:00', '19:00'],
  ])('%s → %s', (a, b) => expect(normTime(a)).toBe(b));
  it('24:00 은 끝일 때만', () => {
    expect(normTime('24:00')).toBeNull();
    expect(normTime('24', true)).toBe('24:00');
  });
  it('엉뚱한 값은 null', () => {
    expect(normTime('25')).toBeNull();
    expect(normTime('7:70')).toBeNull();
    expect(normTime('abc')).toBeNull();
  });
});

describe('되돌리기는 그 블록만', () => {
  it('넣은 것만 빼고 그 사이 다른 변경은 둔다', () => {
    const base = [blk('a', '09:00', '10:00')];
    const added = blk('n', '19:00', '20:00');
    const later = [...base, added, blk('z', '21:00', '22:00')];
    expect(undoPut(later, [added], [undefined]).blocks.map(b => b.id)).toEqual(['a', 'z']);
  });
  it('옮긴 뒤 또 바뀐 블록은 건드리지 않는다', () => {
    const old = blk('a', '09:00', '10:00');
    const moved = { ...old, start: '11:00', end: '12:00' };
    const doneLater = [{ ...moved, doneAt: 'x' }];
    const r = undoPut(doneLater, [moved], [old]);
    expect(r.skipped).toBe(1);
    expect(r.blocks[0].doneAt).toBe('x');
  });
  it('되살릴 자리에 다른 블록이 있으면 null', () => {
    expect(restoreBlock([blk('b', '09:30', '10:30')], blk('a', '09:00', '10:00'))).toBeNull();
  });
});
