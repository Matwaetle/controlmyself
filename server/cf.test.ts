// Cloudflare Function(server/cf.ts) 시험: 테스트에서 만든 RSA 키로 Access JWT를 흉내 내고, node:sqlite 로 D1을 흉내 낸다.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { handle, _resetKeyCache, MAX_BODY, type D1Like, type Deps, type Env } from './cf.ts';
import { emptyDB } from '../src/lib/types.ts';

const TEAM = 'team.cloudflareaccess.com';
const AUD = 'aud-123';
const ME = 'me@example.com';
const ORIGIN = 'https://lifeos.example.com';
const NOW = 1_800_000_000_000;

let priv: CryptoKey;
let jwk: JsonWebKey;
let otherPriv: CryptoKey;

const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
async function sign(claims: Record<string, unknown>, opts: { key?: CryptoKey; alg?: string; kid?: string } = {}) {
  const h = enc({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' });
  const p = enc(claims);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', opts.key ?? priv, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${Buffer.from(sig).toString('base64url')}`;
}
const good = (over: Record<string, unknown> = {}) =>
  sign({ aud: [AUD], iss: `https://${TEAM}`, exp: NOW / 1000 + 3600, iat: NOW / 1000, email: ME, ...over });

function fakeD1(): D1Like {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  return {
    prepare(sql) {
      const st = db.prepare(sql);
      return {
        bind: (...v: unknown[]) => ({
          first: async <T,>() => (st.get(...(v as never[])) as T | undefined) ?? null,
          run: async () => ({ meta: { changes: Number(st.run(...(v as never[])).changes) } }),
        }),
      };
    },
  };
}

let env: Env;
let certCalls = 0;
const deps: Deps = {
  fetchCerts: async () => {
    certCalls++;
    return { keys: [{ ...(jwk as { n: string; e: string }), kty: 'RSA', kid: 'k1' }] };
  },
  now: () => NOW,
};

async function req(method: string, token: string | null, body?: unknown, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { ...headers };
  if (token) h['Cf-Access-Jwt-Assertion'] = token;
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
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify'],
  )) as CryptoKeyPair;
  priv = pair.privateKey;
  jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  otherPriv = ((await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify'],
  )) as CryptoKeyPair).privateKey;
});

beforeEach(() => {
  _resetKeyCache();
  certCalls = 0;
  env = { DB: fakeD1(), ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ALLOWED_EMAILS: ` Me@Example.com , x@y.z` };
});

describe('인증', () => {
  it('JWT 없음 → 401', async () => expect((await req('GET', null)).status).toBe(401));
  it('설정값 하나라도 비면 500', async () => {
    env.ACCESS_AUD = '';
    expect((await req('GET', await good())).status).toBe(500);
    env.ACCESS_AUD = AUD;
    env.ALLOWED_EMAILS = ' , ';
    expect((await req('GET', await good())).status).toBe(500);
  });
  it('정상 → 200, 빈 DB', async () => {
    const r = await req('GET', await good());
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ rev: 0, db: emptyDB() });
  });
  it('이메일 대소문자 무시', async () => expect((await req('GET', await good({ email: 'ME@EXAMPLE.COM' }))).status).toBe(200));
  it('허용 목록 밖 → 403', async () => expect((await req('GET', await good({ email: 'bad@example.com' }))).status).toBe(403));
  it('aud 다름 → 401', async () => expect((await req('GET', await good({ aud: ['other'] }))).status).toBe(401));
  it('aud 문자열도 받음', async () => expect((await req('GET', await good({ aud: AUD }))).status).toBe(200));
  it('iss 다름 → 401', async () => expect((await req('GET', await good({ iss: 'https://evil.cloudflareaccess.com' }))).status).toBe(401));
  it('만료 → 401', async () => expect((await req('GET', await good({ exp: NOW / 1000 - 120 }))).status).toBe(401));
  it('nbf 미래 → 401', async () => expect((await req('GET', await good({ nbf: NOW / 1000 + 600 }))).status).toBe(401));
  it('email 없음(서비스 토큰) → 401', async () => expect((await req('GET', await good({ email: undefined, common_name: 'svc' }))).status).toBe(401));
  it('다른 키로 서명 → 401', async () => {
    const t = await sign({ aud: [AUD], iss: `https://${TEAM}`, exp: NOW / 1000 + 3600, email: ME }, { key: otherPriv });
    expect((await req('GET', t)).status).toBe(401);
  });
  it('alg none/HS256 → 401', async () => {
    const t = await good();
    const [, p, s] = t.split('.');
    for (const alg of ['none', 'HS256']) {
      expect((await req('GET', `${enc({ alg, kid: 'k1' })}.${p}.${s}`)).status).toBe(401);
    }
  });
  it('모르는 kid → 공개키를 한 번 더 받고 401', async () => {
    expect((await req('GET', await sign({ aud: [AUD], iss: `https://${TEAM}`, exp: NOW / 1000 + 60, email: ME }, { kid: 'k9' }))).status).toBe(401);
    expect(certCalls).toBe(1); // 첫 로드에서 바로 받았고 30초 안이라 다시 받지 않음
  });
  it('공개키 못 받음 → 503', async () => {
    const bad: Deps = { ...deps, fetchCerts: async () => { throw new Error('down'); } };
    const r = await handle(new Request(`${ORIGIN}/api/db`, { headers: { 'Cf-Access-Jwt-Assertion': await good() } }), env, bad);
    expect(r.status).toBe(503);
  });
  it('ASCII 아닌 이메일 → 401', async () =>
    expect((await req('GET', await good({ email: 'Kim@x.com' }))).status).toBe(401));
  it('깨진 서명 문자열 → 401', async () => {
    const [h, p] = (await good()).split('.');
    expect((await req('GET', `${h}.${p}.%%%`)).status).toBe(401);
  });
  it('공개키 장애 때 30초 안에는 다시 받지 않음', async () => {
    let calls = 0;
    const bad: Deps = { ...deps, fetchCerts: async () => { calls++; throw new Error('down'); } };
    const t = await good();
    for (let i = 0; i < 3; i++) {
      const r = await handle(new Request(`${ORIGIN}/api/db`, { headers: { 'Cf-Access-Jwt-Assertion': t } }), env, bad);
      expect(r.status).toBe(503);
    }
    expect(calls).toBe(1);
  });
  it('헤더 이메일은 믿지 않음', async () =>
    expect((await req('GET', null, undefined, { 'Cf-Access-Authenticated-User-Email': ME })).status).toBe(401));
});

describe('저장', () => {
  it('rev 0 저장 → 1, 다시 읽기', async () => {
    const db = { ...emptyDB(), inbox: [{ id: 'a', text: 'hi' }] };
    expect((await req('PUT', await good(), { rev: 0, db })).body).toEqual({ rev: 1 });
    expect((await req('GET', await good())).body).toEqual({ rev: 1, db });
  });
  it('옛 rev → 409 + 최신', async () => {
    const t = await good();
    await req('PUT', t, { rev: 0, db: emptyDB() });
    await req('PUT', t, { rev: 1, db: emptyDB() });
    const r = await req('PUT', t, { rev: 1, db: emptyDB() });
    expect(r.status).toBe(409);
    expect(r.body.rev).toBe(2);
    const again0 = await req('PUT', t, { rev: 0, db: emptyDB() });
    expect(again0.status).toBe(409);
  });
  it('사람마다 데이터가 따로', async () => {
    await req('PUT', await good(), { rev: 0, db: { ...emptyDB(), inbox: [{ id: 'a' }] } });
    const other = await req('GET', await good({ email: 'x@y.z' }));
    expect(other.body).toEqual({ rev: 0, db: emptyDB() });
  });
  it('rev 이상·형식 이상 → 400', async () => {
    const t = await good();
    expect((await req('PUT', t, { rev: 1.5, db: emptyDB() })).status).toBe(400);
    expect((await req('PUT', t, { rev: -1, db: emptyDB() })).status).toBe(400);
    expect((await req('PUT', t, { rev: 0, db: { version: 2 } })).status).toBe(400);
    expect((await req('PUT', t, '{bad')).status).toBe(400);
  });
  it('너무 큼 → 413', async () => {
    const db = { ...emptyDB(), inbox: [{ id: 'a', text: 'x'.repeat(MAX_BODY) }] };
    expect((await req('PUT', await good(), { rev: 0, db })).status).toBe(413);
  });
  it('Content-Length 없는 큰 본문 → 413', async () => {
    const chunk = new TextEncoder().encode('x'.repeat(64 * 1024));
    let n = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(c) { if (n++ < 20) c.enqueue(chunk); else c.close(); },
    });
    const r = await handle(new Request(`${ORIGIN}/api/db`, {
      method: 'PUT', body: stream, duplex: 'half',
      headers: { 'Cf-Access-Jwt-Assertion': await good(), 'Content-Type': 'application/json', Origin: ORIGIN },
    } as RequestInit), env, deps);
    expect(r.status).toBe(413);
  });
  it('JSON 아님 → 415', async () =>
    expect((await req('PUT', await good(), 'x', { 'Content-Type': 'text/plain' })).status).toBe(415));
  it('Origin 다름·없음 → 403', async () => {
    expect((await req('PUT', await good(), { rev: 0, db: emptyDB() }, { Origin: 'https://evil.dshs.work' })).status).toBe(403);
    const r = await handle(new Request(`${ORIGIN}/api/db`, {
      method: 'PUT', headers: { 'Cf-Access-Jwt-Assertion': await good(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ rev: 0, db: emptyDB() }),
    }), env, deps);
    expect(r.status).toBe(403);
  });
  it('다른 메서드 → 405', async () => expect((await req('DELETE', await good())).status).toBe(405));
  it('CORS 헤더를 주지 않음', async () => {
    const r = await handle(new Request(`${ORIGIN}/api/db`, { headers: { 'Cf-Access-Jwt-Assertion': await good() } }), env, deps);
    expect([...r.headers.keys()].some(k => k.startsWith('access-control-'))).toBe(false);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
});
