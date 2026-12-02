// 로컬 Node 서버(server/api.ts)와 Cloudflare Function(server/cf.ts)이 같이 쓰는 형식 검사. node: 모듈을 쓰지 않는다.
import type { DB } from '../src/lib/types.ts';

const ARRAY_KEYS = ['projects', 'goals', 'blocks', 'inbox', 'retros'] as const;
const BUDGET_KEYS = ['sleep', 'fixed', 'meals', 'leisure', 'exercise', 'buffer'] as const;
const isNum = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** 화면이 깨지지 않을 최소 형식만 검사한다(업무 규칙은 화면의 로직이 지킨다). */
export function isValidDB(x: unknown): x is DB {
  if (!isObj(x)) return false;
  if (x.version !== 1 || !ARRAY_KEYS.every(k => Array.isArray(x[k]) && (x[k] as unknown[]).every(isObj))) return false;
  const b = x.budget;
  const s = x.settings;
  return (
    isObj(b) && BUDGET_KEYS.every(k => isNum(b[k], 0, 24)) && isNum(b.planRatio, 0.5, 1) &&
    isObj(s) && isNum(s.wipLimit, 1, 10) && typeof s.mode === 'string'
  );
}
