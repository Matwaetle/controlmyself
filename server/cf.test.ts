// Cloudflare Function(server/cf.ts) 시험: 세션 쿠키 두 겹 검사 + D1(node:sqlite 흉내) 저장.
import { beforeEach, describe, expect, it } from 'vitest';
import { handle, MAX_BODY, type Env } from './cf.ts';
import { _resetCaches, makeSession, SESSION_COOKIE, type Deps } from './auth.ts';
import { emptyDB } from '../src/lib/types.ts';
import { CLIENT, fakeD1, ME, NOW, ORIGIN, SECRET } from './testkit.ts';

let env: Env;
const deps: Deps = {
  fetchCerts: async () => { throw new Error('쓰지 않음'); },
  now: () => NOW,
  random: n => new Uint8Array(n),
};
const cookieFor = async (email = ME) => `${SESSION_COOKIE}=${await makeSession(email, SECRET, NOW)}`;

async function req(method: string, cookie: string | null, body?: unknown, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { ...headers };
  if (cookie) h['Cookie'] = cookie;
  if (body !== undefined) {
    h['Content-Type'] ??= 'application/json';
    h['Origin'] ??= ORIGIN;
  }
  const r = new Request(`${ORIGIN}/api/db`, {
    method,
    headers: h,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const res = await handle(r, env, deps);
  return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(() => {
  _resetCaches();
  env = { DB: fakeD1(), GOOGLE_CLIENT_ID: CLIENT, SESSION_SECRET: SECRET, ALLOWED_EMAILS: `${ME},x@y.z` };
});

describe('인증(두 번째 겹)', () => {
  it('쿠키 없음 → 401', async () => expect((await req('GET', null)).status).toBe(401));
  it('설정 빠짐 → 500', async () => {
    env.SESSION_SECRET = '';
    expect((await req('GET', await cookieFor())).status).toBe(500);
  });
  it('허용 목록에서 빠진 사람 → 401', async () => expect((await req('GET', await cookieFor('gone@a.b'))).status).toBe(401));
  it('헤더 이메일은 믿지 않음', async () =>
    expect((await req('GET', null, undefined, { 'Cf-Access-Authenticated-User-Email': ME })).status).toBe(401));
  it('정상 → 200, 빈 DB', async () => {
    const r = await req('GET', await cookieFor());
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ rev: 0, db: emptyDB(), email: ME });
  });
});

describe('저장', () => {
  it('rev 0 저장 → 1, 다시 읽기', async () => {
    const c = await cookieFor();
    const db = { ...emptyDB(), inbox: [{ id: 'a', text: 'hi' }] };
    expect((await req('PUT', c, { rev: 0, db })).body).toEqual({ rev: 1 });
    expect((await req('GET', c)).body).toEqual({ rev: 1, db, email: ME });
  });
  it('옛 rev → 409 + 최신', async () => {
    const c = await cookieFor();
    await req('PUT', c, { rev: 0, db: emptyDB() });
    await req('PUT', c, { rev: 1, db: emptyDB() });
    const r = await req('PUT', c, { rev: 1, db: emptyDB() });
    expect(r.status).toBe(409);
    expect(r.body.rev).toBe(2);
    expect((await req('PUT', c, { rev: 0, db: emptyDB() })).status).toBe(409);
  });
  it('사람마다 데이터가 따로', async () => {
    await req('PUT', await cookieFor(), { rev: 0, db: { ...emptyDB(), inbox: [{ id: 'a' }] } });
    expect((await req('GET', await cookieFor('x@y.z'))).body).toEqual({ rev: 0, db: emptyDB(), email: 'x@y.z' });
  });
  it('rev 이상·형식 이상 → 400', async () => {
    const c = await cookieFor();
    expect((await req('PUT', c, { rev: 1.5, db: emptyDB() })).status).toBe(400);
    expect((await req('PUT', c, { rev: -1, db: emptyDB() })).status).toBe(400);
    expect((await req('PUT', c, { rev: 0, db: { version: 2 } })).status).toBe(400);
    expect((await req('PUT', c, '{bad')).status).toBe(400);
  });
  it('너무 큼 → 413', async () => {
    const db = { ...emptyDB(), inbox: [{ id: 'a', text: 'x'.repeat(MAX_BODY) }] };
    expect((await req('PUT', await cookieFor(), { rev: 0, db })).status).toBe(413);
  });
  it('Content-Length 없는 큰 본문 → 413', async () => {
    const chunk = new TextEncoder().encode('x'.repeat(64 * 1024));
    let n = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(c) { if (n++ < 20) c.enqueue(chunk); else c.close(); } });
    const r = await handle(new Request(`${ORIGIN}/api/db`, {
      method: 'PUT', body: stream, duplex: 'half',
      headers: { Cookie: await cookieFor(), 'Content-Type': 'application/json', Origin: ORIGIN },
    } as RequestInit), env, deps);
    expect(r.status).toBe(413);
  });
  it('JSON 아님 → 415', async () =>
    expect((await req('PUT', await cookieFor(), 'x', { 'Content-Type': 'text/plain' })).status).toBe(415));
  it('Origin 다름·없음 → 403', async () => {
    const c = await cookieFor();
    expect((await req('PUT', c, { rev: 0, db: emptyDB() }, { Origin: 'https://evil.dshs.work' })).status).toBe(403);
    const r = await handle(new Request(`${ORIGIN}/api/db`, {
      method: 'PUT', headers: { Cookie: c, 'Content-Type': 'application/json' }, body: JSON.stringify({ rev: 0, db: emptyDB() }),
    }), env, deps);
    expect(r.status).toBe(403);
  });
  it('다른 메서드 → 405', async () => {
    const r = await req('DELETE', await cookieFor());
    expect(r.status).toBe(405);
    expect(r.headers.get('allow')).toBe('GET, PUT');
  });
  it('CORS 헤더 없음, no-store', async () => {
    const r = await req('GET', await cookieFor());
    expect([...r.headers.keys()].some(k => k.startsWith('access-control-'))).toBe(false);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
});
