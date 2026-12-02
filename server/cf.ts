// Cloudflare Pages Function 본체: GET/PUT /api/db 를 D1에 이메일별로 저장한다.
// 앞의 미들웨어(server/auth.ts)가 이미 세션을 확인했지만 여기서도 쿠키를 다시 검사한다(두 겹).
// 설계: docs/deploy-cloudflare.md. node: 모듈을 쓰지 않는다.
import { emptyDB, type DB } from '../src/lib/types.ts';
import { isValidDB } from './validate.ts';
import { config, defaultDeps, json, readLimited, readSession, sameOrigin, type AuthEnv, type Deps } from './auth.ts';

export const MAX_BODY = 900 * 1024; // D1 행 상한(약 2MB)에 data + prev_data 가 들어가게

/** 필요한 D1 기능만 적은 최소 타입 */
export interface D1Like {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first<T = Record<string, unknown>>(): Promise<T | null>;
      run(): Promise<{ meta: { changes: number } }>;
    };
  };
}

export interface Env extends AuthEnv {
  DB: D1Like;
}

interface Row { rev: number; data: string }

/** /api/db와 /mcp가 같이 쓰는 저장: rev 0이면 INSERT, 아니면 비교-교체. 900KB 넘으면 'TOO_LARGE'. */
export async function saveDb(env: Env, email: string, rev: number, db: DB, nowMs: number): Promise<'OK' | 'CONFLICT' | 'TOO_LARGE'> {
  const data = JSON.stringify(db);
  if (new TextEncoder().encode(data).length > MAX_BODY) return 'TOO_LARGE';
  const at = new Date(nowMs).toISOString();
  const result = rev === 0
    ? await env.DB.prepare(
        'INSERT INTO dbs (email, rev, data, updated_at) VALUES (?1, 1, ?2, ?3) ON CONFLICT(email) DO NOTHING',
      ).bind(email, data, at).run()
    : await env.DB.prepare(
        'UPDATE dbs SET prev_data = data, data = ?1, rev = rev + 1, updated_at = ?2 WHERE email = ?3 AND rev = ?4',
      ).bind(data, at, email, rev).run();
  return result.meta.changes === 1 ? 'OK' : 'CONFLICT';
}

export async function current(env: Env, email: string): Promise<{ rev: number; db: DB }> {
  const row = await env.DB.prepare('SELECT rev, data FROM dbs WHERE email = ?1').bind(email).first<Row>();
  if (!row) return { rev: 0, db: emptyDB() };
  const db = JSON.parse(row.data) as unknown; // 깨졌으면 바깥 catch → 500
  if (!isValidDB(db)) throw new Error('stored data invalid');
  return { rev: row.rev, db };
}

async function put(request: Request, env: Env, email: string, deps: Deps): Promise<Response> {
  if (!sameOrigin(request)) return json(403, { error: 'BAD_ORIGIN' });
  if (!(request.headers.get('Content-Type') ?? '').startsWith('application/json')) {
    return json(415, { error: 'JSON_REQUIRED' });
  }
  const text = await readLimited(request, MAX_BODY);
  if (text === null) return json(413, { error: 'TOO_LARGE' });

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, { error: 'BAD_BODY' });
  }
  const { rev, db } = (body ?? {}) as { rev?: unknown; db?: unknown };
  if (typeof rev !== 'number' || !Number.isInteger(rev) || rev < 0 || !isValidDB(db)) {
    return json(400, { error: 'BAD_DB' });
  }
  // 숫자 표기가 펼쳐지면 받은 본문보다 커질 수 있다 — saveDb가 저장할 크기로 다시 잰다.
  const r = await saveDb(env, email, rev, db, deps.now());
  if (r === 'TOO_LARGE') return json(413, { error: 'TOO_LARGE' });
  if (r === 'OK') return json(200, { rev: rev + 1 });
  return json(409, { error: 'CONFLICT', ...(await current(env, email)) });
}

export async function handle(request: Request, env: Env, deps: Deps = defaultDeps): Promise<Response> {
  try {
    const cfg = config(env);
    if (!cfg || !env.DB) return json(500, { error: 'NOT_CONFIGURED' });
    const email = await readSession(request, cfg, deps.now());
    if (!email) return json(401, { error: 'LOGIN_REQUIRED' });

    // email: 화면이 로그인 만료 때 남긴 사본이 같은 계정 것인지 확인하는 데 쓴다.
    if (request.method === 'GET') return json(200, { ...(await current(env, email)), email });
    if (request.method === 'PUT') return await put(request, env, email, deps);
    return json(405, { error: 'METHOD_NOT_ALLOWED' }, { Allow: 'GET, PUT' });
  } catch (e) {
    console.error('[lifeos-cf]', e);
    return json(500, { error: 'SERVER_ERROR' });
  }
}
