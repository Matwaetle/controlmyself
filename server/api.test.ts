import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createApiHandler } from './api.ts';
import { emptyDB } from '../src/lib/types.ts';

// 임시 데이터도 D 드라이브(프로젝트 폴더 아래)에 만든다.
const dir = mkdtempSync(resolve(import.meta.dirname, '..', 'data', 'test-'));
const dataPath = join(dir, 'lifeos.json');
let server: Server;
let base = '';

beforeAll(async () => {
  const handler = createApiHandler(dataPath);
  server = createServer((req, res) => void handler(req, res));
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(() => {
  server.close();
  rmSync(dir, { recursive: true, force: true });
});

const put = (body: unknown) =>
  fetch(`${base}/api/db`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('저장 API', () => {
  it('파일이 없으면 빈 DB(rev 0)를 돌려준다', async () => {
    const r = await (await fetch(`${base}/api/db`)).json();
    expect(r.rev).toBe(0);
    expect(r.db.settings.wipLimit).toBe(3);
  });

  it('저장하면 rev 가 오르고 파일에 남는다', async () => {
    const db = { ...emptyDB(), inbox: [{ id: '1', text: '아이디어', createdAt: '', status: 'new' }] };
    const r = await put({ rev: 0, db });
    expect(r.status).toBe(200);
    expect((await r.json()).rev).toBe(1);
    expect(existsSync(dataPath)).toBe(true);
    const back = await (await fetch(`${base}/api/db`)).json();
    expect(back.db.inbox[0].text).toBe('아이디어');
  });

  it('오래된 rev 로 저장하면 409 와 최신 데이터를 준다(덮어쓰기 방지)', async () => {
    const r = await put({ rev: 0, db: emptyDB() });
    expect(r.status).toBe(409);
    const body = await r.json();
    expect(body.rev).toBe(1);
    expect(body.db.inbox).toHaveLength(1);
  });

  it('형식이 틀린 DB 는 거부한다', async () => {
    expect((await put({ rev: 1, db: { version: 2 } })).status).toBe(400);
  });

  it('예산·설정이 비었거나 범위를 벗어나면 거부한다', async () => {
    expect((await put({ rev: 1, db: { ...emptyDB(), budget: {} } })).status).toBe(400);
    expect((await put({ rev: 1, db: { ...emptyDB(), settings: { mode: 'balance', wipLimit: 0 } } })).status).toBe(400);
    expect((await put({ rev: 1, db: { ...emptyDB(), goals: [1, 2] } })).status).toBe(400);
  });

  it('JSON 이 아닌 요청은 거부한다', async () => {
    const r = await fetch(`${base}/api/db`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: '{}' });
    expect(r.status).toBe(415);
  });

  it('로컬이 아닌 Host 헤더는 거부한다', async () => {
    const { request } = await import('node:http');
    const status = await new Promise<number>((ok, fail) => {
      const req = request(`${base}/api/db`, { headers: { Host: 'evil.example' } }, res => ok(res.statusCode ?? 0));
      req.on('error', fail);
      req.end();
    });
    expect(status).toBe(403);
  });
});
