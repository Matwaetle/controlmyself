// 빌드된 화면(dist)과 /api 를 함께 제공하는 로컬 서버. 실행: npm run build && npm start
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApiHandler, DEFAULT_DATA_PATH } from './api.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'dist');
const PORT = Number(process.env.PORT ?? 5181);
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

if (!existsSync(join(DIST, 'index.html'))) {
  console.error('dist 가 없습니다. 먼저 `npm run build` 를 실행하세요.');
  process.exit(1);
}

const api = createApiHandler();

createServer((req, res) => {
  // 잘못된 요청 하나로 서버가 죽지 않게 전부 감싼다.
  try {
    let path: string;
    try {
      path = decodeURIComponent(new URL(req.url ?? '/', 'http://local').pathname);
    } catch {
      res.statusCode = 400;
      return void res.end();
    }
    if (path.startsWith('/api/')) return void api(req, res);
    let file = resolve(DIST, '.' + path);
    if (!file.startsWith(DIST + sep) && file !== DIST) {
      res.statusCode = 403;
      return void res.end();
    }
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
    res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
    res.end(readFileSync(file));
  } catch (e) {
    console.error('[lifeos-static]', e);
    if (!res.headersSent) res.statusCode = 500;
    res.end();
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`LIFE OS: http://127.0.0.1:${PORT}  (데이터: ${DEFAULT_DATA_PATH})`);
});
