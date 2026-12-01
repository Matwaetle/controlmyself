import { existsSync, mkdirSync, readFileSync, renameSync, copyFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { emptyDB, type DB } from '../src/lib/types.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_DATA_PATH = process.env.LIFEOS_DATA ?? resolve(ROOT, 'data', 'lifeos.json');

const MAX_BODY = 5 * 1024 * 1024;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

interface Stored {
  rev: number;
  db: DB;
}

const ARRAY_KEYS = ['projects', 'goals', 'blocks', 'inbox', 'retros'] as const;

export function isValidDB(x: unknown): x is DB {
  if (!x || typeof x !== 'object') return false;
  const d = x as Record<string, unknown>;
  return (
    d.version === 1 &&
    ARRAY_KEYS.every(k => Array.isArray(d[k])) &&
    typeof d.budget === 'object' && d.budget !== null &&
    typeof d.settings === 'object' && d.settings !== null
  );
}

function load(path: string): Stored {
  if (!existsSync(path)) return { rev: 0, db: emptyDB() };
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as Stored;
  if (typeof parsed.rev !== 'number' || !isValidDB(parsed.db)) {
    throw new Error(`데이터 파일 형식이 올바르지 않습니다: ${path}`);
  }
  return parsed;
}

/** 임시 파일에 쓴 뒤 교체한다. 직전 버전은 .bak 으로 하나 남긴다. */
function save(path: string, data: Stored): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  if (existsSync(path)) copyFileSync(path, path.replace(/\.json$/, '.bak.json'));
  renameSync(tmp, path);
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        fail(new Error('TOO_LARGE'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', fail);
  });
}

/**
 * GET /api/db → { rev, db }
 * PUT /api/db  { rev, db } → { rev }   (rev 가 서버와 다르면 409 + 최신 { rev, db })
 */
export function createApiHandler(dataPath: string = DEFAULT_DATA_PATH) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      // DNS 리바인딩 방지: 로컬 주소로 들어온 요청만 받는다.
      const host = (req.headers.host ?? '').replace(/:\d+$/, '');
      if (!LOCAL_HOSTS.has(host)) return send(res, 403, { error: 'FORBIDDEN_HOST' });

      const url = new URL(req.url ?? '/', 'http://local');
      if (url.pathname !== '/api/db') return send(res, 404, { error: 'NOT_FOUND' });

      if (req.method === 'GET') return send(res, 200, load(dataPath));

      if (req.method === 'PUT') {
        if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
          return send(res, 415, { error: 'JSON_REQUIRED' });
        }
        let body: unknown;
        try {
          body = JSON.parse(await readBody(req));
        } catch (e) {
          return send(res, (e as Error).message === 'TOO_LARGE' ? 413 : 400, { error: 'BAD_BODY' });
        }
        const { rev, db } = (body ?? {}) as { rev?: unknown; db?: unknown };
        if (typeof rev !== 'number' || !isValidDB(db)) return send(res, 400, { error: 'BAD_DB' });
        const current = load(dataPath);
        if (rev !== current.rev) return send(res, 409, { error: 'CONFLICT', ...current });
        const next = { rev: current.rev + 1, db };
        save(dataPath, next);
        return send(res, 200, { rev: next.rev });
      }

      res.setHeader('Allow', 'GET, PUT');
      return send(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    } catch (e) {
      console.error('[lifeos-api]', e);
      return send(res, 500, { error: 'SERVER_ERROR', message: (e as Error).message });
    }
  };
}
