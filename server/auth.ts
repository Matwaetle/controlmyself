// 직접 구글 로그인(study.dshs.work 방식): 구글 ID 토큰 검증 → HMAC 서명 세션 쿠키.
// functions/_middleware.ts 가 모든 요청 앞에서 middleware()를 부른다. 설계: docs/deploy-cloudflare.md
// node: 모듈을 쓰지 않는다(Workers 런타임).

export interface AuthEnv {
  GOOGLE_CLIENT_ID?: string;
  SESSION_SECRET?: string;
  ALLOWED_EMAILS?: string; // 쉼표 구분
}

interface Jwk { kid: string; kty: string; n: string; e: string }
export interface Deps {
  fetchCerts: (url: string) => Promise<{ keys: Jwk[] }>;
  now: () => number; // ms
  random: (n: number) => Uint8Array;
}

export const defaultDeps: Deps = {
  fetchCerts: async url => {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error(`certs ${r.status}`);
    return (await r.json()) as { keys: Jwk[] };
  },
  now: () => Date.now(),
  random: n => crypto.getRandomValues(new Uint8Array(n)),
};

export const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const GOOGLE_ISS = ['accounts.google.com', 'https://accounts.google.com'];
export const SESSION_COOKIE = '__Host-lifeos';
export const NONCE_COOKIE = '__Host-lifeos-n';
export const SESSION_S = 30 * 24 * 3600;
const NONCE_S = 300;
const LOGIN_BODY_MAX = 8 * 1024;

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

// ── base64url ────────────────────────────────────────────────────
export function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('bad b64');
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(pad);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function bytesB64url(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const b64urlJson = (s: string): unknown => JSON.parse(new TextDecoder().decode(b64urlBytes(s)));

// ── 설정 ─────────────────────────────────────────────────────────
export interface Config { clientId: string; secret: string; allowed: Set<string> }
export function config(env: AuthEnv): Config | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim() ?? '';
  const secret = env.SESSION_SECRET ?? '';
  const allowed = new Set((env.ALLOWED_EMAILS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));
  if (!clientId || secret.length < 32 || allowed.size === 0) return null;
  return { clientId, secret, allowed };
}

// ── 구글 공개키 ───────────────────────────────────────────────────
const keyCache = new Map<string, { keys: Map<string, CryptoKey>; at: number; tried: number }>();
const REFETCH_GAP_MS = 30_000;
const KEY_TTL_MS = 60 * 60_000;
const SKEW_S = 60;

async function loadKeys(url: string, deps: Deps, force: boolean): Promise<Map<string, CryptoKey>> {
  const cached = keyCache.get(url);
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
    body = await deps.fetchCerts(url);
  } catch {
    keyCache.set(url, { keys: cached?.keys ?? new Map(), at: cached?.at ?? 0, tried: now });
    if (fresh) return cached.keys;
    throw new HttpError(503, 'CERTS_UNAVAILABLE');
  }
  const keys = new Map<string, CryptoKey>();
  for (const k of body.keys ?? []) {
    if (k.kty !== 'RSA' || !k.kid) continue;
    try {
      keys.set(k.kid, await crypto.subtle.importKey('jwk', { kty: 'RSA', n: k.n, e: k.e, alg: 'RS256', ext: true },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
    } catch {
      /* 들여올 수 없는 키는 건너뛴다(재요청 간격은 아래에서 그대로 기록) */
    }
  }
  keyCache.set(url, { keys, at: now, tried: now });
  return keys;
}

/** 구글 ID 토큰을 검증하고 소문자 이메일을 돌려준다. */
export async function verifyGoogleIdToken(token: string, clientId: string, nonce: string, deps: Deps): Promise<string> {
  const parts = token.split('.');
  if (parts.length !== 3) throw new HttpError(401, 'BAD_TOKEN');
  let header: { alg?: string; kid?: string };
  let c: { aud?: unknown; iss?: unknown; exp?: unknown; nbf?: unknown; nonce?: unknown; email?: unknown; email_verified?: unknown };
  let sig: Uint8Array<ArrayBuffer>;
  try {
    header = b64urlJson(parts[0]) as typeof header;
    c = b64urlJson(parts[1]) as typeof c;
    sig = b64urlBytes(parts[2]);
  } catch {
    throw new HttpError(401, 'BAD_TOKEN');
  }
  if (!header || !c || typeof c !== 'object') throw new HttpError(401, 'BAD_TOKEN');
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw new HttpError(401, 'BAD_ALG');

  let key = (await loadKeys(GOOGLE_CERTS, deps, false)).get(header.kid);
  if (!key) key = (await loadKeys(GOOGLE_CERTS, deps, true)).get(header.kid);
  if (!key) throw new HttpError(401, 'UNKNOWN_KEY');
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new HttpError(401, 'BAD_SIGNATURE');

  const now = deps.now() / 1000;
  // 구글 ID 토큰의 aud는 문자열 하나다. 배열은 받지 않는다(azp 검사 생략 가능).
  if (c.aud !== clientId) throw new HttpError(401, 'BAD_AUD');
  if (typeof c.iss !== 'string' || !GOOGLE_ISS.includes(c.iss)) throw new HttpError(401, 'BAD_ISS');
  if (typeof c.exp !== 'number' || c.exp + SKEW_S < now) throw new HttpError(401, 'EXPIRED');
  if (typeof c.nbf === 'number' && c.nbf - SKEW_S > now) throw new HttpError(401, 'NOT_YET');
  if (typeof c.nonce !== 'string' || !nonce || c.nonce !== nonce) throw new HttpError(401, 'BAD_NONCE');
  if (c.email_verified !== true) throw new HttpError(401, 'EMAIL_NOT_VERIFIED');
  // ASCII 이메일만(유니코드 소문자 변환으로 다른 주소가 같아지는 것 방지).
  if (typeof c.email !== 'string' || !/^[\x21-\x7e]+@[\x21-\x7e]+$/.test(c.email)) throw new HttpError(401, 'NO_EMAIL');
  return c.email.toLowerCase();
}

// ── 세션 쿠키 ─────────────────────────────────────────────────────
const hmacKeys = new Map<string, Promise<CryptoKey>>();
function hmacKey(secret: string): Promise<CryptoKey> {
  let k = hmacKeys.get(secret);
  if (!k) {
    k = crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
    hmacKeys.set(secret, k);
  }
  return k;
}

// 서명 입력 앞에 용도 문자열을 붙여, 같은 비밀을 쓰는 다른 형식(nonce, 다른 사이트 쿠키)과 섞이지 않게 한다.
const SESSION_TAG = 'lifeos-session|v1|';
const NONCE_TAG = 'lifeos-nonce|v1|';

async function mac(secret: string, tag: string, data: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), new TextEncoder().encode(tag + data));
  return bytesB64url(new Uint8Array(sig));
}
async function macOk(secret: string, tag: string, data: string, sigB64: string): Promise<boolean> {
  try {
    return await crypto.subtle.verify('HMAC', await hmacKey(secret), b64urlBytes(sigB64), new TextEncoder().encode(tag + data));
  } catch {
    return false;
  }
}

export async function makeSession(email: string, secret: string, nowMs: number): Promise<string> {
  const payload = bytesB64url(new TextEncoder().encode(JSON.stringify({ e: email, exp: Math.floor(nowMs / 1000) + SESSION_S, v: 1 })));
  return `${payload}.${await mac(secret, SESSION_TAG, payload)}`;
}

/** 이 서버가 발급했음을 증명하는 nonce: rand.exp.HMAC. 쿠키와 GIS에 같이 넘긴다. */
export async function makeNonce(secret: string, rand: Uint8Array, nowMs: number): Promise<string> {
  const body = `${bytesB64url(rand)}.${Math.floor(nowMs / 1000) + NONCE_S}`;
  return `${body}.${await mac(secret, NONCE_TAG, body)}`;
}
async function nonceOk(nonce: string, secret: string, nowMs: number): Promise<boolean> {
  const parts = nonce.split('.');
  if (parts.length !== 3 || !/^[\w-]{16,64}$/.test(parts[0]) || !/^\d{1,12}$/.test(parts[1])) return false;
  if (Number(parts[1]) <= nowMs / 1000) return false;
  return macOk(secret, NONCE_TAG, `${parts[0]}.${parts[1]}`, parts[2]);
}

export function getCookie(request: Request, name: string): string | null {
  const raw = request.headers.get('Cookie');
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

/** 쿠키가 유효하고 이메일이 지금도 허용 목록에 있으면 이메일, 아니면 null. */
export async function readSession(request: Request, cfg: Config, nowMs: number): Promise<string | null> {
  const v = getCookie(request, SESSION_COOKIE);
  if (!v || v.length > 2048) return null;
  const parts = v.split('.');
  if (parts.length !== 2) return null;
  try {
    if (!(await macOk(cfg.secret, SESSION_TAG, parts[0], parts[1]))) return null;
    const p = b64urlJson(parts[0]) as { e?: unknown; exp?: unknown; v?: unknown };
    if (!p || p.v !== 1 || typeof p.e !== 'string' || typeof p.exp !== 'number') return null;
    if (p.exp <= nowMs / 1000) return null;
    return cfg.allowed.has(p.e) ? p.e : null;
  } catch {
    return null;
  }
}

const cookie = (name: string, value: string, maxAge: number, sameSite: 'Lax' | 'Strict') =>
  `${name}=${value}; Max-Age=${maxAge}; Path=/; Secure; HttpOnly; SameSite=${sameSite}`;

// ── 본문 ─────────────────────────────────────────────────────────
/** 본문을 max 바이트까지만 읽는다. 넘으면 null (Content-Length 없는 전송 대비). */
export async function readLimited(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get('Content-Length') ?? '0');
  if (declared > max) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let off = 0;
  for (const ch of chunks) {
    all.set(ch, off);
    off += ch.byteLength;
  }
  return new TextDecoder().decode(all);
}

export const sameOrigin = (request: Request) => request.headers.get('Origin') === new URL(request.url).origin;

// ── 로그인 화면 ───────────────────────────────────────────────────
const MESSAGES: Record<string, string> = {
  NOT_ALLOWED: '허용되지 않은 계정입니다.',
  CERTS_UNAVAILABLE: '구글 키를 받지 못했습니다. 잠시 뒤 다시 시도하세요.',
  BAD_NONCE: '로그인 화면이 오래됐습니다. 새로고침 뒤 다시 시도하세요.',
  EXPIRED: '로그인이 만료됐습니다. 다시 시도하세요.',
};

function loginPage(clientId: string, gisNonce: string, cspNonce: string): Response {
  const data = JSON.stringify({ c: clientId, n: gisNonce, m: MESSAGES }).replace(/</g, '\\u003c');
  const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>LIFE OS — 로그인</title>
<style nonce="${cspNonce}">
:root{--bg:#f4f1ea;--fg:#22201c;--mute:#6f6a60}
@media (prefers-color-scheme:dark){:root{--bg:#16150f;--fg:#ece7dc;--mute:#9a9486}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,'Pretendard','Apple SD Gothic Neo',sans-serif}
main{text-align:center;padding:24px}
h1{font-size:28px;font-weight:600;letter-spacing:-.02em;margin:0 0 8px}
p{color:var(--mute);margin:0 0 28px;font-size:15px}
#b{display:inline-block;min-height:44px}
#m{margin-top:20px;min-height:1.4em;font-size:14px}
</style></head><body><main>
<h1>LIFE OS</h1><p>허용된 구글 계정으로만 들어올 수 있습니다.</p>
<div id="b"></div><div id="m" role="status"></div>
</main>
<script nonce="${cspNonce}">
const D=${data};const say=t=>{document.getElementById('m').textContent=t};
window.onGoogleLibraryLoad=()=>{google.accounts.id.initialize({client_id:D.c,nonce:D.n,ux_mode:'popup',callback:async r=>{
say('확인 중…');try{const x=await fetch('/auth/google',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({credential:r.credential})});
if(x.ok){location.replace('/');return}const e=(await x.json().catch(()=>({}))).error;say(D.m[e]||('로그인 실패 ('+x.status+')'))}catch{say('네트워크 오류. 다시 시도하세요.')}}});
google.accounts.id.renderButton(document.getElementById('b'),{theme:'outline',size:'large',text:'signin_with',locale:'ko'})};
</script>
<script nonce="${cspNonce}" src="https://accounts.google.com/gsi/client" async></script>
</body></html>`;
  const csp = [
    "default-src 'none'",
    `script-src 'nonce-${cspNonce}' https://accounts.google.com/gsi/client`,
    `style-src 'nonce-${cspNonce}' https://accounts.google.com/gsi/style`,
    'frame-src https://accounts.google.com/gsi/',
    "connect-src 'self' https://accounts.google.com/gsi/",
    'img-src https: data:',
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  const h = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': csp,
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'X-Content-Type-Options': 'nosniff',
  });
  h.append('Set-Cookie', cookie(NONCE_COOKIE, gisNonce, NONCE_S, 'Strict'));
  return new Response(html, { status: 200, headers: h });
}

async function login(request: Request, cfg: Config, deps: Deps): Promise<Response> {
  if (!sameOrigin(request)) return json(403, { error: 'BAD_ORIGIN' });
  if (!(request.headers.get('Content-Type') ?? '').startsWith('application/json')) return json(415, { error: 'JSON_REQUIRED' });
  const text = await readLimited(request, LOGIN_BODY_MAX);
  if (text === null) return json(413, { error: 'TOO_LARGE' });
  let credential: unknown;
  try {
    credential = (JSON.parse(text) as { credential?: unknown })?.credential;
  } catch {
    return json(400, { error: 'BAD_BODY' });
  }
  if (typeof credential !== 'string') return json(400, { error: 'BAD_BODY' });
  // 쿠키 값은 요청자가 정할 수 있으니, 이 서버가 서명·발급한 5분 안의 nonce인지 먼저 본다.
  const nonce = getCookie(request, NONCE_COOKIE) ?? '';
  if (!(await nonceOk(nonce, cfg.secret, deps.now()))) throw new HttpError(401, 'BAD_NONCE');
  const email = await verifyGoogleIdToken(credential, cfg.clientId, nonce, deps);
  if (!cfg.allowed.has(email)) return json(403, { error: 'NOT_ALLOWED' });
  const h = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  h.append('Set-Cookie', cookie(SESSION_COOKIE, await makeSession(email, cfg.secret, deps.now()), SESSION_S, 'Lax'));
  h.append('Set-Cookie', cookie(NONCE_COOKIE, '', 0, 'Strict'));
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: h });
}

// ── 미들웨어 ─────────────────────────────────────────────────────
const STATIC_SECURITY: Record<string, string> = {
  'Content-Security-Policy': "frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};

export async function middleware(request: Request, env: AuthEnv, next: () => Promise<Response>, deps: Deps = defaultDeps): Promise<Response> {
  try {
    const cfg = config(env);
    if (!cfg) return json(500, { error: 'NOT_CONFIGURED' });
    const { pathname } = new URL(request.url);
    const m = request.method;

    if (pathname === '/auth/login' && (m === 'GET' || m === 'HEAD')) {
      if (await readSession(request, cfg, deps.now())) {
        return new Response(null, { status: 302, headers: { Location: '/', 'Cache-Control': 'no-store' } });
      }
      return loginPage(cfg.clientId, await makeNonce(cfg.secret, deps.random(24), deps.now()), bytesB64url(deps.random(16)));
    }
    if (pathname === '/auth/google' && m === 'POST') return await login(request, cfg, deps);
    if (pathname === '/auth/logout' && m === 'POST') {
      if (!sameOrigin(request)) return json(403, { error: 'BAD_ORIGIN' });
      return json(200, { ok: true }, { 'Set-Cookie': cookie(SESSION_COOKIE, '', 0, 'Lax') });
    }
    if (pathname === '/auth' || pathname.startsWith('/auth/')) return json(404, { error: 'NOT_FOUND' });
    // AI(MCP) 클라이언트의 OAuth 탐색이 로그인 화면으로 빠지지 않게. /mcp 자체는 functions/_middleware.ts가 먼저 받는다.
    if (pathname.startsWith('/.well-known/oauth-') || pathname.startsWith('/.well-known/openid-') || pathname.startsWith('/mcp/')) {
      return json(404, { error: 'NOT_FOUND' });
    }

    const email = await readSession(request, cfg, deps.now());
    if (!email) {
      if ((m === 'GET' || m === 'HEAD') && !pathname.startsWith('/api/') && pathname !== '/api') {
        return new Response(null, { status: 302, headers: { Location: '/auth/login', 'Cache-Control': 'no-store' } });
      }
      return json(401, { error: 'LOGIN_REQUIRED' });
    }

    const res = await next();
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(STATIC_SECURITY)) if (!out.headers.has(k)) out.headers.set(k, v);
    if ((out.headers.get('Content-Type') ?? '').startsWith('text/html')) out.headers.set('Cache-Control', 'no-store');
    return out;
  } catch (e) {
    if (e instanceof HttpError) {
      // 화면에 보여 줄 코드만 그대로, 나머지 검사 단계는 밖으로 드러내지 않는다.
      if (e.code in MESSAGES || e.status >= 500) return json(e.status, { error: e.code });
      console.warn('[lifeos-auth] login rejected', e.code);
      return json(e.status, { error: 'LOGIN_FAILED' });
    }
    console.error('[lifeos-auth]', e);
    return json(500, { error: 'SERVER_ERROR' });
  }
}

/** 테스트용: 캐시 비우기 */
export function _resetCaches(): void {
  keyCache.clear();
  hmacKeys.clear();
}
