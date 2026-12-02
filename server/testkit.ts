// 테스트 공용: 가짜 구글 키로 ID 토큰을 만들고, node:sqlite 로 D1을 흉내 낸다. (테스트에서만 import)
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import type { D1Like } from './cf.ts';
import type { Deps } from './auth.ts';

export const CLIENT = 'client-123.apps.googleusercontent.com';
export const ME = 'me@example.com';
export const ORIGIN = 'https://lifeos.example.com';
export const NOW = 1_800_000_000_000;
export const SECRET = 's'.repeat(40);
export const NONCE = 'nonce-abc';

export const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');

export interface Keys { priv: CryptoKey; other: CryptoKey; jwk: JsonWebKey }
export async function makeKeys(): Promise<Keys> {
  const gen = async () => (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify'],
  )) as CryptoKeyPair;
  const a = await gen();
  const b = await gen();
  return { priv: a.privateKey, other: b.privateKey, jwk: await crypto.subtle.exportKey('jwk', a.publicKey) };
}

export async function sign(key: CryptoKey, claims: Record<string, unknown>, opts: { alg?: string; kid?: string } = {}) {
  const h = enc({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' });
  const p = enc(claims);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${Buffer.from(sig).toString('base64url')}`;
}

export const goodClaims = (over: Record<string, unknown> = {}) => ({
  aud: CLIENT, iss: 'https://accounts.google.com', exp: NOW / 1000 + 3600, iat: NOW / 1000,
  nonce: NONCE, email: ME, email_verified: true, ...over,
});

export function makeDeps(keys: Keys, counter: { certs: number } = { certs: 0 }): Deps {
  let r = 0;
  return {
    fetchCerts: async () => {
      counter.certs++;
      return { keys: [{ ...(keys.jwk as { n: string; e: string }), kty: 'RSA', kid: 'k1' }] };
    },
    now: () => NOW,
    random: n => new Uint8Array(n).fill(++r),
  };
}

export function fakeD1(): D1Like {
  const db = new DatabaseSync(':memory:');
  for (const m of ['0001_init.sql', '0002_ai_tokens.sql']) db.exec(readFileSync(new URL(`../migrations/${m}`, import.meta.url), 'utf8'));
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
