export type Toast = { id: number; msg: string; undo?: () => void };

export const TOAST_MAX = 3;

/** 알림을 쌓는다. TOAST_MAX를 넘으면 [되돌리기]가 없는 오래된 알림부터 빼고, 모두 있으면 가장 오래된 것을 뺀다. */
export function pushToast(list: Toast[], t: Toast, max = TOAST_MAX): Toast[] {
  const next = [...list, t];
  while (next.length > max) {
    const i = next.findIndex(x => !x.undo);
    next.splice(i >= 0 && i < next.length - 1 ? i : 0, 1);
  }
  return next;
}
