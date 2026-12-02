// server/auth.ts 시험: 구글 ID 토큰 검증, 세션 쿠키, 미들웨어 통과 규칙.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { _resetCaches, makeNonce, makeSession, middleware, NONCE_COOKIE, SESSION_COOKIE, type AuthEnv, type Deps } from './auth.ts';
import { CLIENT, goodClaims, makeDeps, makeKeys, ME, NOW, ORIGIN, SECRET, sign, enc, type Keys } from './testkit.ts';

let keys: Keys;
let deps: Deps;
let counter: { certs: number };
let env: AuthEnv;
let nextCalls = 0;
let validNonce = '';
const claims = (over: Record<string, unknown> = {}) => goodClaims({ nonce: validNonce, ...over });
const next = async () => {
  nextCalls++;
  return new Response('<html>app</html>', { headers: { 'Content-Type': 'text/html' } });
};

beforeAll(async () => {
  keys = await makeKeys();
  validNonce = await makeNonce(SECRET, new Uint8Array(24).fill(7), NOW);
});
beforeEach(() => {
  _resetCaches();
  counter = { certs: 0 };
  deps = makeDeps(keys, counter);
  nextCalls = 0;
  env = { GOOGLE_CLIENT_ID: CLIENT, SESSION_SECRET: SECRET, ALLOWED_EMAILS: ' Me@Example.com , x@y.z' };
});

const call = (path: string, init: RequestInit = {}) => middleware(new Request(ORIGIN + path, init), env, next, deps);
const session = async (email = ME, secret = SECRET, now = NOW) => `${SESSION_COOKIE}=${await makeSession(email, secret, now)}`;
async function loginWith(token: string, headers: Record<string, string> = {}) {
  return call('/auth/google', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: ORIGIN, Cookie: `${NONCE_COOKIE}=${validNonce}`, ...headers },
    body: JSON.stringify({ credential: token }),
  });
}
const status = async (p: Promise<Response>) => (await p).status;
const err = async (p: Promise<Response>) => ((await (await p).json()) as { error: string }).error;

describe('설정', () => {
  it('하나라도 빠지면 모든 요청 500', async () => {
    for (const bad of [{ GOOGLE_CLIENT_ID: '' }, { SESSION_SECRET: 'short' }, { ALLOWED_EMAILS: ' , ' }]) {
      env = { GOOGLE_CLIENT_ID: CLIENT, SESSION_SECRET: SECRET, ALLOWED_EMAILS: ME, ...bad };
      expect(await status(call('/'))).toBe(500);
      expect(await status(call('/auth/login'))).toBe(500);
    }
    expect(nextCalls).toBe(0);
  });
});

describe('미들웨어 통과 규칙', () => {
  it('세션 없으면 HTML·정적 파일 → 302 로그인', async () => {
    for (const p of ['/', '/index.html', '/assets/x.js', '/nothing']) {
      const r = await call(p);
      expect(r.status).toBe(302);
      expect(r.headers.get('location')).toBe('/auth/login');
    }
    expect(await status(call('/', { method: 'HEAD' }))).toBe(302);
    expect(nextCalls).toBe(0);
  });
  it('세션 없으면 /api → 401, POST 등 → 401', async () => {
    expect(await status(call('/api/db'))).toBe(401);
    expect(await status(call('/api'))).toBe(401);
    expect(await status(call('/', { method: 'POST' }))).toBe(401);
  });
  it('/auth 아래 다른 길·다른 메서드 → 404, 앱으로 넘기지 않음', async () => {
    for (const [p, m] of [['/auth/google', 'GET'], ['/auth/logout', 'GET'], ['/auth/xyz', 'GET'], ['/auth', 'GET'], ['/auth/login', 'POST'], ['/auth/login/', 'GET']]) {
      expect(await status(call(p, { method: m }))).toBe(404);
    }
    expect(await status(call('/auth/xyz', { headers: { Cookie: await session() } }))).toBe(404);
    expect(nextCalls).toBe(0);
  });
  it('로그인 화면: GET·HEAD 200, CSP nonce, nonce 쿠키', async () => {
    const r = await call('/auth/login');
    expect(r.status).toBe(200);
    const csp = r.headers.get('content-security-policy')!;
    expect(csp).toMatch(/script-src 'nonce-[\w-]+' https:\/\/accounts\.google\.com\/gsi\/client/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    const sc = r.headers.get('set-cookie')!;
    expect(sc).toMatch(new RegExp(`^${NONCE_COOKIE}=[\\w.-]+; Max-Age=300; Path=/; Secure; HttpOnly; SameSite=Strict`));
    const html = await r.text();
    expect(html).toContain(CLIENT);
    const n = sc.split(';')[0].split('=')[1];
    expect(html).toContain(n); // GIS 에 넘기는 nonce 가 쿠키와 같다
    expect(await status(call('/auth/login', { method: 'HEAD' }))).toBe(200);
  });
  it('이미 로그인했으면 로그인 화면 → 302 /', async () => {
    const r = await call('/auth/login', { headers: { Cookie: await session() } });
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/');
  });
  it('세션 있으면 앱으로 넘기고 보안 헤더를 붙인다', async () => {
    const r = await call('/', { headers: { Cookie: await session() } });
    expect(r.status).toBe(200);
    expect(nextCalls).toBe(1);
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
});

describe('세션 쿠키', () => {
  it('다른 비밀로 서명 → 거부', async () =>
    expect(await status(call('/', { headers: { Cookie: await session(ME, 'z'.repeat(40)) } }))).toBe(302));
  it('만료 → 거부', async () =>
    expect(await status(call('/', { headers: { Cookie: await session(ME, SECRET, NOW - 31 * 86400_000) } }))).toBe(302));
  it('허용 목록에서 빠진 사람 → 거부', async () =>
    expect(await status(call('/', { headers: { Cookie: await session('gone@example.com') } }))).toBe(302));
  it('내용을 바꾸면 서명이 안 맞음', async () => {
    const [, sig] = (await makeSession('gone@example.com', SECRET, NOW)).split('.');
    const forged = `${enc({ e: 'me@example.com', exp: NOW / 1000 + 999, v: 1 })}.${sig}`;
    expect(await status(call('/', { headers: { Cookie: `${SESSION_COOKIE}=${forged}` } }))).toBe(302);
  });
  it('깨진 쿠키 → 거부(500 아님)', async () => {
    for (const v of ['x', 'a.b.c', '%%.%%', '.']) {
      expect(await status(call('/', { headers: { Cookie: `${SESSION_COOKIE}=${v}` } }))).toBe(302);
    }
  });
});

describe('구글 로그인', () => {
  it('정상 → 세션 쿠키, nonce 쿠키 지움, 그 쿠키로 앱 열림', async () => {
    const r = await loginWith(await sign(keys.priv, claims()));
    expect(r.status).toBe(200);
    const cookies = r.headers.getSetCookie();
    const s = cookies.find(c => c.startsWith(`${SESSION_COOKIE}=`))!;
    expect(s).toContain('HttpOnly');
    expect(s).toContain('Secure');
    expect(s).toContain('SameSite=Lax');
    expect(s).toContain('Max-Age=2592000');
    expect(cookies.some(c => c.startsWith(`${NONCE_COOKIE}=;`) && c.includes('Max-Age=0'))).toBe(true);
    expect(await status(call('/', { headers: { Cookie: s.split(';')[0] } }))).toBe(200);
  });
  it('허용 목록 밖 → 403 NOT_ALLOWED', async () =>
    expect(await err(loginWith(await sign(keys.priv, claims({ email: 'bad@example.com' }))))).toBe('NOT_ALLOWED'));
  it('nonce 없음·다름 → 401 (다른 사이트에서 받은 토큰 차단)', async () => {
    expect(await err(loginWith(await sign(keys.priv, claims({ nonce: undefined }))))).toBe('BAD_NONCE');
    expect(await err(loginWith(await sign(keys.priv, claims({ nonce: 'other' }))))).toBe('BAD_NONCE');
    const t = await sign(keys.priv, claims());
    expect(await err(loginWith(t, { Cookie: '' }))).toBe('BAD_NONCE');
  });
  it('요청자가 정한 nonce(서버 서명 없음)는 쿠키와 같아도 거부 — 감사 1번', async () => {
    const chosen = 'attacker-chosen-nonce-value';
    const t = await sign(keys.priv, claims({ nonce: chosen }));
    expect(await err(loginWith(t, { Cookie: `${NONCE_COOKIE}=${chosen}` }))).toBe('BAD_NONCE');
    const forged = `${validNonce.split('.').slice(0, 2).join('.')}.AAAA`;
    expect(await err(loginWith(await sign(keys.priv, claims({ nonce: forged })), { Cookie: `${NONCE_COOKIE}=${forged}` }))).toBe('BAD_NONCE');
  });
  it('5분 지난 nonce → 거부', async () => {
    const old = await makeNonce(SECRET, new Uint8Array(24).fill(9), NOW - 301_000);
    expect(await err(loginWith(await sign(keys.priv, claims({ nonce: old })), { Cookie: `${NONCE_COOKIE}=${old}` }))).toBe('BAD_NONCE');
  });
  it('aud 배열은 거부', async () => {
    expect(await status(loginWith(await sign(keys.priv, claims({ aud: [CLIENT] }))))).toBe(401);
  });
  it('토큰 검사 항목들', async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ aud: 'other-client' }, 'LOGIN_FAILED'],
      [{ iss: 'https://evil.example.com' }, 'LOGIN_FAILED'],
      [{ exp: NOW / 1000 - 120 }, 'EXPIRED'],
      [{ exp: undefined }, 'EXPIRED'],
      [{ nbf: NOW / 1000 + 600 }, 'LOGIN_FAILED'],
      [{ email_verified: false }, 'LOGIN_FAILED'],
      [{ email_verified: 'true' }, 'LOGIN_FAILED'],
      [{ email: 'Kİm@x.com' }, 'LOGIN_FAILED'], // 터키어 İ — 소문자로 바꾸면 다른 글자
      [{ email: ' me@example.com' }, 'LOGIN_FAILED'],
      [{ email: undefined }, 'LOGIN_FAILED'],
    ];
    for (const [over, code] of cases) expect(await err(loginWith(await sign(keys.priv, claims(over))))).toBe(code);
    expect(await status(loginWith(await sign(keys.priv, claims({ iss: 'accounts.google.com' }))))).toBe(200);
  });
  it('다른 키·alg none/HS256·모르는 kid → 401', async () => {
    expect(await err(loginWith(await sign(keys.other, claims())))).toBe('LOGIN_FAILED');
    const [, p, s] = (await sign(keys.priv, claims())).split('.');
    for (const alg of ['none', 'HS256']) expect(await err(loginWith(`${enc({ alg, kid: 'k1' })}.${p}.${s}`))).toBe('LOGIN_FAILED');
    expect(await err(loginWith(await sign(keys.priv, claims(), { kid: 'k9' })))).toBe('LOGIN_FAILED');
    expect(counter.certs).toBe(1);
    expect(await err(loginWith('a.b'))).toBe('LOGIN_FAILED');
    expect(await err(loginWith(`${enc({ alg: 'RS256', kid: 'k1' })}.${p}.%%%`))).toBe('LOGIN_FAILED');
  });
  it('공개키 못 받음 → 503, 30초 안엔 다시 안 받음', async () => {
    let calls = 0;
    deps = { ...deps, fetchCerts: async () => { calls++; throw new Error('down'); } };
    const t = await sign(keys.priv, claims());
    for (let i = 0; i < 3; i++) expect(await status(loginWith(t))).toBe(503);
    expect(calls).toBe(1);
  });
  it('Origin·Content-Type·크기·본문 검사', async () => {
    const t = await sign(keys.priv, claims());
    expect(await status(loginWith(t, { Origin: 'https://evil.example.com' }))).toBe(403);
    expect(await status(loginWith(t, { 'Content-Type': 'text/plain' }))).toBe(415);
    const big = call('/auth/google', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: 'x'.repeat(9000),
    });
    expect(await status(big)).toBe(413);
    const bad = call('/auth/google', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: '{x' });
    expect(await status(bad)).toBe(400);
    const noCred = call('/auth/google', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGIN }, body: '{}' });
    expect(await status(noCred)).toBe(400);
  });
});

describe('로그아웃', () => {
  it('Origin 맞으면 쿠키 지움, 다르면 403', async () => {
    const r = await call('/auth/logout', { method: 'POST', headers: { Origin: ORIGIN } });
    expect(r.status).toBe(200);
    expect(r.headers.get('set-cookie')).toMatch(new RegExp(`^${SESSION_COOKIE}=; Max-Age=0`));
    expect(await status(call('/auth/logout', { method: 'POST', headers: { Origin: 'https://evil.example.com' } }))).toBe(403);
    expect(await status(call('/auth/logout', { method: 'POST' }))).toBe(403);
  });
});
