// server/mcp.ts 시험: 열쇠 인증, MCP 전송 규칙, 세 도구, 업무 규칙, 전부 아니면 전무, 충돌 재시도.
import { beforeEach, describe, expect, it } from 'vitest';
import { applyChanges, handleMcp, kstNow, readView } from './mcp.ts';
import { handle, saveDb, current, type Env } from './cf.ts';
import { _resetCaches, makeSession, middleware, SESSION_COOKIE, type Deps } from './auth.ts';
import { emptyDB, type DB } from '../src/lib/types.ts';
import { CLIENT, fakeD1, ME, NOW, ORIGIN, SECRET } from './testkit.ts';

const TOKEN = 'lfo_' + 'A'.repeat(43);
const OTHER_TOKEN = 'lfo_' + 'B'.repeat(43);
let env: Env;
let now = NOW;
const deps: Deps = { fetchCerts: async () => ({ keys: [] }), now: () => now, random: n => new Uint8Array(n) };

async function sha(s: string) {
  return Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))).toString('hex');
}
beforeEach(async () => {
  _resetCaches();
  now = NOW;
  env = { DB: fakeD1(), GOOGLE_CLIENT_ID: CLIENT, SESSION_SECRET: SECRET, ALLOWED_EMAILS: `${ME},x@y.z` };
  await env.DB.prepare('INSERT INTO ai_tokens (hash, email, created_at) VALUES (?1, ?2, ?3)').bind(await sha(TOKEN), ME, 'x').run();
  await env.DB.prepare('INSERT INTO ai_tokens (hash, email, created_at) VALUES (?1, ?2, ?3)').bind(await sha(OTHER_TOKEN), 'gone@a.b', 'x').run();
});

let seq = 0;
function post(body: unknown, headers: Record<string, string> = {}, method = 'POST') {
  return handleMcp(new Request(`${ORIGIN}/mcp`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...headers },
    body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  }), env, deps);
}
async function rpc(method: string, params?: unknown) {
  const r = await post({ jsonrpc: '2.0', id: ++seq, method, params });
  expect(r.status).toBe(200);
  return (await r.json()) as { result?: Record<string, unknown> & { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> }; error?: { code: number; message: string } };
}
const tool = (name: string, args: unknown) => rpc('tools/call', { name, arguments: args });
const change = (changes: unknown[]) => tool('lifeos_change', { changes });
async function dbNow(): Promise<DB> {
  return (await current(env, ME)).db;
}

describe('인증·전송', () => {
  it('열쇠 없음·형식 틀림·없는 열쇠·허용 목록 밖 → 401 BAD_TOKEN', async () => {
    for (const auth of ['', 'Bearer x', `Basic ${TOKEN}`, `Bearer lfo_${'C'.repeat(43)}`, `Bearer ${OTHER_TOKEN}`]) {
      const r = await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: auth });
      expect(r.status).toBe(401);
      expect(r.headers.get('www-authenticate')).toMatch(/^Bearer/);
      expect(await r.json()).toEqual({ error: 'BAD_TOKEN' });
    }
  });
  it('Bearer 대소문자 무시', async () =>
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: `bearer ${TOKEN}` })).status).toBe(200));
  it('세션 쿠키만으로는 /mcp 불가, 열쇠로는 /api/db 불가', async () => {
    const cookie = `${SESSION_COOKIE}=${await makeSession(ME, SECRET, NOW)}`;
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Authorization: '', Cookie: cookie })).status).toBe(401);
    const api = await handle(new Request(`${ORIGIN}/api/db`, { headers: { Authorization: `Bearer ${TOKEN}` } }), env, deps);
    expect(api.status).toBe(401);
  });
  it('Origin 다르면 403, 같으면 통과', async () => {
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: 'https://evil.example.com' })).status).toBe(403);
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { Origin: ORIGIN })).status).toBe(200);
  });
  it('GET·DELETE → 405', async () => {
    expect((await post(null, {}, 'GET')).status).toBe(405);
    expect((await post(null, {}, 'DELETE')).status).toBe(405);
  });
  it('설정 빠지면 500', async () => {
    env.SESSION_SECRET = '';
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(500);
  });
  it('MCP-Protocol-Version: 지원 값 통과, 모르는 값 400', async () => {
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { 'MCP-Protocol-Version': '2025-06-18' })).status).toBe(200);
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { 'MCP-Protocol-Version': '1999-01-01' })).status).toBe(400);
  });
  it('Content-Type·크기·깨진 JSON·배열·jsonrpc', async () => {
    expect((await post('{}', { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await post('x'.repeat(300 * 1024))).status).toBe(413);
    const bad = await post('{x');
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: { code: number } }).error.code).toBe(-32700);
    expect((await post([{ jsonrpc: '2.0', id: 1, method: 'ping' }])).status).toBe(400);
    expect((await post({ jsonrpc: '1.0', id: 1, method: 'ping' })).status).toBe(400);
    expect((await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, { 'Content-Type': 'application/json; charset=utf-8' })).status).toBe(200);
  });
  it('알림·클라이언트 응답 → 202 본문 없음', async () => {
    const n = await post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(n.status).toBe(202);
    expect(await n.text()).toBe('');
    expect((await post({ jsonrpc: '2.0', id: 5, result: {} })).status).toBe(202);
  });
  it('initialize: 버전 협상·도구 능력·안내', async () => {
    const a = await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    expect(a.result!.protocolVersion).toBe('2025-03-26');
    expect(a.result!.capabilities).toEqual({ tools: { listChanged: false } });
    expect(String(a.result!.instructions)).toContain('lifeos_read');
    const b = await rpc('initialize', { protocolVersion: '2025-11-25' });
    expect(b.result!.protocolVersion).toBe('2025-06-18');
  });
  it('tools/list 세 개, 모르는 메서드 -32601, 모르는 도구 -32602', async () => {
    const l = await rpc('tools/list');
    expect((l.result!.tools as { name: string }[]).map(t => t.name)).toEqual(['lifeos_read', 'lifeos_change', 'lifeos_capture']);
    expect((await rpc('resources/list')).error!.code).toBe(-32601);
    expect((await tool('nope', {})).error!.code).toBe(-32602);
  });
  it('last_used_at 기록', async () => {
    await rpc('ping');
    const row = await env.DB.prepare('SELECT last_used_at FROM ai_tokens WHERE hash = ?1').bind(await sha(TOKEN)).first<{ last_used_at: string }>();
    expect(row!.last_used_at).toBe(new Date(NOW).toISOString());
  });
});

describe('미들웨어 연결', () => {
  const next = async () => new Response('app');
  it('OAuth 탐색·/mcp/ → 404 JSON (로그인 화면으로 안 감)', async () => {
    for (const p of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-authorization-server', '/.well-known/openid-configuration', '/mcp/']) {
      const r = await middleware(new Request(ORIGIN + p), env, next, deps);
      expect(r.status).toBe(404);
    }
  });
});

describe('도구', () => {
  it('capture → 받은편지함, read로 보임', async () => {
    const c = await tool('lifeos_capture', { text: '  논문 아이디어  ' });
    expect(c.result!.isError).toBeUndefined();
    expect(c.result!.structuredContent!.saved).toBe(true);
    const r = await tool('lifeos_read', {});
    const view = JSON.parse(r.result!.content[0].text);
    expect(view.inbox.map((x: { text: string }) => x.text)).toEqual(['논문 아이디어']);
    expect(view.today).toBe(kstNow(NOW).today);
    expect(r.result!.structuredContent).toEqual(view);
  });
  it('read 인자 검사', async () => {
    expect((await tool('lifeos_read', { from: '2026-13-01' })).result!.isError).toBe(true);
    expect((await tool('lifeos_read', { from: '2026-01-01', to: '2026-06-01' })).result!.isError).toBe(true);
    expect((await tool('lifeos_read', { foo: 1 })).result!.isError).toBe(true);
  });
  it('프로젝트 만들고 같은 묶음에서 "$1"로 활성화·블록 연결', async () => {
    const r = await change([
      { action: 'add', type: 'project', fields: { name: '논문', deadline: '2026-12-20' } },
      { action: 'update', type: 'project', id: '$1', fields: { status: 'ACTIVE' } },
      { action: 'add', type: 'block', fields: { date: '2027-01-15', start: '09:00', end: '11:00', projectId: '$1' } },
      { action: 'add', type: 'goal', fields: { text: '서론', projectId: '$1' } },
    ]);
    expect(r.result!.isError).toBeUndefined();
    const db = await dbNow();
    const p = db.projects[0];
    expect(p.status).toBe('ACTIVE');
    expect(db.blocks[0]).toMatchObject({ projectId: p.id, title: '작업', kind: 'work', date: '2027-01-15' });
    expect(db.goals[0]).toMatchObject({ projectId: p.id, date: kstNow(NOW).today, done: false });
  });
  it('WIP 가득 → 거부하고 선택지 안내, swap으로 교체', async () => {
    const adds = ['A', 'B', 'C', 'D'].map(name => ({ action: 'add', type: 'project', fields: { name } }));
    await change([...adds, ...[1, 2, 3].map(i => ({ action: 'update', type: 'project', id: `$${i}`, fields: { status: 'ACTIVE' } }))]);
    const db = await dbNow();
    const d = db.projects.find(p => p.name === 'D')!;
    const a = db.projects.find(p => p.name === 'A')!;
    const full = await change([{ action: 'update', type: 'project', id: d.id, fields: { status: 'ACTIVE' } }]);
    expect(full.result!.isError).toBe(true);
    expect(full.result!.content[0].text).toContain('activate');
    const sw = await change([{ action: 'update', type: 'project', id: d.id, fields: { status: 'ACTIVE' }, activate: { kind: 'swap', demoteId: a.id, demoteTo: 'MAINTAIN' } }]);
    expect(sw.result!.isError).toBeUndefined();
    const after = await dbNow();
    expect(after.projects.find(p => p.id === d.id)!.status).toBe('ACTIVE');
    expect(after.projects.find(p => p.id === a.id)!.status).toBe('MAINTAIN');
  });
  it('목표 하루 3개, 수면 겹침, 모르는 칸, 없는 id → 오류이고 아무것도 저장 안 함', async () => {
    const today = kstNow(NOW).today;
    await change([
      ...[1, 2, 3].map(i => ({ action: 'add', type: 'goal', fields: { text: `g${i}` } })),
      { action: 'add', type: 'block', fields: { start: '00:00', end: '07:00', kind: 'sleep' } },
    ]);
    const before = await current(env, ME);
    const cases: unknown[][] = [
      [{ action: 'add', type: 'inbox', fields: { text: 'ok' } }, { action: 'add', type: 'goal', fields: { text: 'g4' } }],
      [{ action: 'add', type: 'block', fields: { start: '06:00', end: '08:00' } }],
      [{ action: 'add', type: 'project', fields: { name: 'x', color: 'red' } }],
      [{ action: 'delete', type: 'goal', id: 'nope' }],
      [{ action: 'add', type: 'block', fields: { start: '23:00', end: '01:00' } }],
      [{ action: 'update', type: 'project', id: '$1', fields: {} }],
      [{ action: 'add', type: 'goal', id: 'x', fields: { text: 'a' } }],
    ];
    for (const cs of cases) {
      const r = await change(cs);
      expect(r.result!.isError, JSON.stringify(cs)).toBe(true);
    }
    expect((await current(env, ME)).rev).toBe(before.rev);
    expect((await dbNow()).goals.filter(g => g.date === today)).toHaveLength(3);
  });
  it('STOPPED는 stopReason 필수, 기한 지우기, 바뀐 게 없으면 저장 안 함', async () => {
    await change([{ action: 'add', type: 'project', fields: { name: 'P', deadline: '2026-12-01' } }]);
    const id = (await dbNow()).projects[0].id;
    expect((await change([{ action: 'update', type: 'project', id, fields: { status: 'STOPPED' } }])).result!.isError).toBe(true);
    await change([{ action: 'update', type: 'project', id, fields: { deadline: null } }]);
    expect('deadline' in (await dbNow()).projects[0]).toBe(false);
    const rev = (await current(env, ME)).rev;
    const same = await change([{ action: 'update', type: 'project', id, fields: { status: 'QUEUED', name: 'P' } }]);
    expect(same.result!.structuredContent!.saved).toBe(false);
    expect((await current(env, ME)).rev).toBe(rev);
  });
  it('프로젝트 삭제는 화면처럼 연결 정리', async () => {
    await change([
      { action: 'add', type: 'project', fields: { name: 'P' } },
      { action: 'add', type: 'inbox', fields: { text: 'i', status: 'linked', projectId: '$1' } },
      { action: 'add', type: 'goal', fields: { text: 'g', projectId: '$1' } },
    ]);
    const id = (await dbNow()).projects[0].id;
    await change([{ action: 'delete', type: 'project', id }]);
    const db = await dbNow();
    expect(db.projects).toHaveLength(0);
    expect(db.inbox[0]).toMatchObject({ status: 'new' });
    expect(db.inbox[0].projectId).toBeUndefined();
    expect(db.goals[0].projectId).toBeUndefined();
  });
  it('회고는 날짜로, update는 준 칸만', async () => {
    await change([{ action: 'add', type: 'retro', fields: { date: '2026-12-01', did: '초안', firstAction: '서론' } }]);
    await change([{ action: 'update', type: 'retro', fields: { date: '2026-12-01', notDoneReasons: '피곤' } }]);
    const r = (await dbNow()).retros[0];
    expect(r).toMatchObject({ date: '2026-12-01', done: '초안', notDoneReasons: '피곤', firstAction: '서론' });
    const view = JSON.parse((await tool('lifeos_read', { from: '2026-12-01', to: '2026-12-02' })).result!.content[0].text);
    expect(view.retros[0].did).toBe('초안');
  });
  it('블록 끝냄 표시와 겹침 검사(자기 자신 제외)', async () => {
    await change([{ action: 'add', type: 'block', fields: { start: '09:00', end: '10:00' } }]);
    const id = (await dbNow()).blocks[0].id;
    await change([{ action: 'update', type: 'block', id, fields: { done: true, end: '10:30' } }]);
    expect((await dbNow()).blocks[0]).toMatchObject({ end: '10:30', doneAt: new Date(NOW).toISOString() });
  });
  it('settings: wipLimit 낮추면 경고', async () => {
    await change([
      { action: 'add', type: 'project', fields: { name: 'A' } },
      { action: 'add', type: 'project', fields: { name: 'B' } },
      { action: 'update', type: 'project', id: '$1', fields: { status: 'ACTIVE' } },
      { action: 'update', type: 'project', id: '$2', fields: { status: 'ACTIVE' } },
    ]);
    const r = await change([{ action: 'update', type: 'settings', fields: { wipLimit: 1, mode: 'dev' } }]);
    expect((r.result!.structuredContent!.warnings as string[]).length).toBe(1);
    expect((await dbNow()).settings).toEqual({ mode: 'dev', wipLimit: 1 });
  });
  it('충돌이면 최신을 다시 읽어 재적용', async () => {
    // 첫 저장 직전에 화면이 먼저 저장한 상황: saveDb를 한 번 앞질러 부른다.
    const realPrepare = env.DB.prepare.bind(env.DB);
    let injected = false;
    env.DB = {
      prepare(sql: string) {
        if (!injected && sql.startsWith('INSERT INTO dbs')) {
          injected = true;
          return { bind: () => ({ first: async () => null, run: async () => { await saveDb({ ...env, DB: { prepare: realPrepare } }, ME, 0, { ...emptyDB(), inbox: [{ id: 'web', text: 'from web', createdAt: 'x', status: 'new' }] }, NOW); return { meta: { changes: 0 } }; } }) };
        }
        return realPrepare(sql);
      },
    };
    const r = await tool('lifeos_capture', { text: 'from ai' });
    expect(r.result!.structuredContent!.saved).toBe(true);
    env.DB = { prepare: realPrepare };
    expect((await dbNow()).inbox.map(x => x.text).sort()).toEqual(['from ai', 'from web']);
  });
  it('KST: UTC 15:30이면 다음 날', () => {
    const ms = Date.UTC(2026, 11, 2, 15, 30);
    expect(kstNow(ms)).toMatchObject({ today: '2026-12-03', time: '00:30' });
    const r = applyChanges(emptyDB(), [{ action: 'add', type: 'goal', fields: { text: 'a' } }], ms, () => 'id1');
    expect(r.db.goals[0].date).toBe('2026-12-03');
  });
  it('readView 기본: 완료·중단·처리된 받은편지함 숨김', () => {
    const db: DB = {
      ...emptyDB(),
      projects: [{ id: 'a', name: 'a', field: '', purpose: '', doneCriteria: '', nextAction: '', status: 'DONE', createdAt: '', updatedAt: '' }],
      inbox: [{ id: 'i', text: 't', createdAt: '', status: 'dropped' }],
    };
    expect(readView(db, {}, NOW).projects).toHaveLength(0);
    expect(readView(db, { include_closed: true }, NOW).inbox).toHaveLength(1);
  });
});
