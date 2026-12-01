import { PROTECTED_KINDS, type Block } from './types.ts';
import { toMin } from './date.ts';

export type BlockResult = { ok: true } | { ok: false; error: 'BAD_TIME' } | { ok: false; error: 'OVERLAP' | 'PROTECTED_OVERLAP'; conflictId: string };

const overlaps = (a: Block, b: Block) => toMin(a.start) < toMin(b.end) && toMin(b.start) < toMin(a.end);

/** 00:00~23:59, 끝 시각은 하루의 끝인 24:00 도 허용 */
const validTime = (t: string, isEnd: boolean) =>
  /^([01]\d|2[0-3]):[0-5]\d$/.test(t) || (isEnd && t === '24:00');

/** 한 시간대에는 한 블록만. 수면·여가 블록과 겹치는 것은 별도 오류로 알린다. */
export function checkBlock(existing: Block[], block: Block): BlockResult {
  if (!validTime(block.start, false) || !validTime(block.end, true) || toMin(block.end) <= toMin(block.start)) {
    return { ok: false, error: 'BAD_TIME' };
  }
  const sameDay = existing.filter(b => b.date === block.date && b.id !== block.id);
  const conflicts = sameDay.filter(b => overlaps(b, block));
  if (conflicts.length === 0) return { ok: true };
  const prot = conflicts.find(b => PROTECTED_KINDS.includes(b.kind) || PROTECTED_KINDS.includes(block.kind));
  if (prot) return { ok: false, error: 'PROTECTED_OVERLAP', conflictId: prot.id };
  return { ok: false, error: 'OVERLAP', conflictId: conflicts[0].id };
}

export function dayBlocks(blocks: Block[], date: string): Block[] {
  return blocks.filter(b => b.date === date).sort((a, b) => toMin(a.start) - toMin(b.start));
}

export function workMinutes(blocks: Block[], date: string): number {
  return dayBlocks(blocks, date)
    .filter(b => b.kind === 'work')
    .reduce((s, b) => s + toMin(b.end) - toMin(b.start), 0);
}

/** 지금 진행 중이거나 이후에 시작하는 블록 */
export function remainingBlocks(blocks: Block[], date: string, now: number): Block[] {
  return dayBlocks(blocks, date).filter(b => toMin(b.end) > now);
}
