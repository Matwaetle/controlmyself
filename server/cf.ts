// Cloudflare Pages Function 본체: GET/PUT /api/db 를 D1에 이메일별로 저장한다.
// 앞에는 Cloudflare Access(구글 로그인)가 있지만, 여기서도 Access JWT를 직접 검증한다(헤더 이메일을 믿지 않음).
// 설계: docs/deploy-cloudflare.md. node: 모듈을 쓰지 않는다.
import { emptyDB, type DB } from '../src/lib/types.ts';
import { isValidDB } from './validate.ts';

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

export interface Env {
  DB: D1Like;
  ACCESS_TEAM_DOMAIN?: string; // 예: myteam.cloudflareaccess.com
  ACCESS_AUD?: string;
  ALLOWED_EMAILS?: string; // 쉼표 구분
}

interface Jwk { kid: string; kty: string; n: string; e: string; alg?: string }
export interface Deps {
  fetchCerts: (url: string) => Promise<{ keys: Jwk[] }>;
  now: () => number; // ms
}

const defaultDeps: Deps = {
  fetchCerts: async url => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`certs ${r.status}`);
    return (await r.json()) as { keys: Jwk[] };
  },
  now: () => Date.now(),
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

// ── Access JWT 검증 ──────────────────────────────────────────────
const keyCache = new Map<string, { keys: Map<string, CryptoKey>; at: number; tried: number }>();
const REFETCH_GAP_MS = 30_000;
const KEY_TTL_MS = 60 * 60_000; // 회수된 키를 오래 믿지 않게
const SKEW_S = 60;

function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64urlJson = (s: string): unknown => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

async function loadKeys(certsUrl: string, deps: Deps, force: boolean): Promise<Map<string, CryptoKey>> {
  const cached = keyCache.get(certsUrl);
  const now = deps.now();
  const fresh = cached && now - cached.at < KEY_TTL_MS;
  // 실패했든 성공했든 마지막 시도 뒤 30초 안에는 다시 받지 않는다.
  if (cached && now - cached.tried < REFETCH_GAP_MS) {
    if (fresh) return cached.keys;
    throw new HttpError(503, 'CERTS_UNAVAILABLE');
  }
  if (fresh && !force) return cached.keys;
  let body: { keys: Jwk[] };
  try {
    body = await deps.fetchCerts(certsUrl);
  } catch {
    keyCache.set(certsUrl, { keys: cached?.keys ?? new Map(), at: cached?.at ?? 0, tried: now });
    if (fresh) return cached.keys;
    throw new HttpError(503, 'CERTS_UNAVAILABLE');
  }
  const keys = new Map<string, CryptoKey>();
  for (const k of body.keys ?? []) {
    if (k.kty !== 'RSA' || !k.kid) continue;
    keys.set(
      k.kid,
      await crypto.subtle.importKey('jwk', { kty: 'RSA', n: k.n, e: k.e, alg: 'RS256', ext: true },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']),
    );
  }
  keyCache.set(certsUrl, { keys, at: now, tried: now });
  return keys;
}

/** 검증에 성공하면 소문자 이메일을 돌려준다. */
export async function verifyAccessJwt(token: string, team: string, aud: string, deps: Deps): Promise<string> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new HttpError(401, 'BAD_TOKEN');
  let header: { alg?: string; kid?: string };
  let claims: { aud?: string | string[]; iss?: string; exp?: number; nbf?: number; email?: unknown };
  let sig: Uint8Array<ArrayBuffer>;
  try {
    header = b64urlJson(parts[0]) as typeof header;
    claims = b64urlJson(parts[1]) as typeof claims;
    sig = b64urlBytes(parts[2]);
  } catch {
    throw new HttpError(401, 'BAD_TOKEN');
  }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new HttpError(401, 'BAD_ALG');

  const certsUrl = `https://${team}/cdn-cgi/access/certs`;
  let key = (await loadKeys(certsUrl, deps, false)).get(header.kid);
  if (!key) key = (await loadKeys(certsUrl, deps, true)).get(header.kid);
  if (!key) throw new HttpError(401, 'UNKNOWN_KEY');

  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig,
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new HttpError(401, 'BAD_SIGNATURE');

  const now = deps.now() / 1000;
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(aud)) throw new HttpError(401, 'BAD_AUD');
  if (claims.iss !== `https://${team}`) throw new HttpError(401, 'BAD_ISS');
  if (typeof claims.exp !== 'number' || claims.exp + SKEW_S < now) throw new HttpError(401, 'EXPIRED');
  if (typeof claims.nbf === 'number' && claims.nbf - SKEW_S > now) throw new HttpError(401, 'NOT_YET');
  // ASCII 이메일만 받는다(유니코드 소문자 변환으로 다른 주소가 같아지는 것 방지).
  if (typeof claims.email !== 'string' || !/^[\x21-\x7e]+@[\x21-\x7e]+$/.test(claims.email.trim())) {
    throw new HttpError(401, 'NO_EMAIL');
  }
  return claims.email.trim().toLowerCase();
}

// ── 저장 ─────────────────────────────────────────────────────────
interface Row { rev: number; data: string }

async function current(env: Env, email: string): Promise<{ rev: number; db: DB }> {
  const row = await env.DB.prepare('SELECT rev, data FROM dbs WHERE email = ?1').bind(email).first<Row>();
  if (!row) return { rev: 0, db: emptyDB() };
  const db = JSON.parse(row.data) as unknown; // 깨졌으면 바깥 catch → 500
  if (!isValidDB(db)) throw new Error('stored data invalid');
  return { rev: row.rev, db };
}

/** 본문을 MAX_BODY까지만 읽는다. 넘으면 null (Content-Length 없는 chunked 전송 대비). */
async function readLimited(request: Request): Promise<string | null> {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    all.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder().decode(all);
}

async function put(request: Request, env: Env, email: string, deps: Deps): Promise<Response> {
  const origin = request.headers.get('Origin');
  if (!origin || origin !== new URL(request.url).origin) return json(403, { error: 'BAD_ORIGIN' });
  if (!(request.headers.get('Content-Type') ?? '').startsWith('application/json')) {
    return json(415, { error: 'JSON_REQUIRED' });
  }
  const declared = Number(request.headers.get('Content-Length') ?? '0');
  if (declared > MAX_BODY) return json(413, { error: 'TOO_LARGE' });
  const text = await readLimited(request);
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
  const data = JSON.stringify(db);
  // 숫자 표기가 펼쳐지면 받은 본문보다 커질 수 있다 — 저장할 크기로 다시 잰다.
  if (new TextEncoder().encode(data).length > MAX_BODY) return json(413, { error: 'TOO_LARGE' });
  const at = new Date(deps.now()).toISOString();
  const result = rev === 0
    ? await env.DB.prepare(
        'INSERT INTO dbs (email, rev, data, updated_at) VALUES (?1, 1, ?2, ?3) ON CONFLICT(email) DO NOTHING',
      ).bind(email, data, at).run()
    : await env.DB.prepare(
        'UPDATE dbs SET prev_data = data, data = ?1, rev = rev + 1, updated_at = ?2 WHERE email = ?3 AND rev = ?4',
      ).bind(data, at, email, rev).run();
  if (result.meta.changes === 1) return json(200, { rev: rev + 1 });
  return json(409, { error: 'CONFLICT', ...(await current(env, email)) });
}

export async function handle(request: Request, env: Env, deps: Deps = defaultDeps): Promise<Response> {
  try {
    const team = env.ACCESS_TEAM_DOMAIN?.trim();
    const aud = env.ACCESS_AUD?.trim();
    const allowed = new Set(
      (env.ALLOWED_EMAILS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean),
    );
    if (!team || !aud || allowed.size === 0 || !env.DB) return json(500, { error: 'NOT_CONFIGURED' });

    const token = request.headers.get('Cf-Access-Jwt-Assertion');
    if (!token) return json(401, { error: 'LOGIN_REQUIRED' });
    const email = await verifyAccessJwt(token, team, aud, deps);
    if (!allowed.has(email)) return json(403, { error: 'NOT_ALLOWED' });

    if (request.method === 'GET') return json(200, await current(env, email));
    if (request.method === 'PUT') return await put(request, env, email, deps);
    const r = json(405, { error: 'METHOD_NOT_ALLOWED' });
    r.headers.set('Allow', 'GET, PUT');
    return r;
  } catch (e) {
    if (e instanceof HttpError) return json(e.status, { error: e.code });
    console.error('[lifeos-cf]', e);
    return json(500, { error: 'SERVER_ERROR' });
  }
}

/** 테스트용: 공개키 캐시 비우기 */
export function _resetKeyCache(): void {
  keyCache.clear();
}
