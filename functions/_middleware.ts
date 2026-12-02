// 모든 요청(정적 파일 포함) 앞에서 로그인을 확인한다. 본체는 server/auth.ts.
// /mcp 는 세션 쿠키 대신 AI 열쇠(Bearer)로만 들어온다 — server/mcp.ts (설계 docs/ai-mcp.md).
import { middleware } from '../server/auth.ts';
import { handleMcp } from '../server/mcp.ts';
import type { Env } from '../server/cf.ts';

export const onRequest = (ctx: { request: Request; env: Env; next: () => Promise<Response> }) => {
  if (new URL(ctx.request.url).pathname === '/mcp') return handleMcp(ctx.request, ctx.env);
  return middleware(ctx.request, ctx.env, ctx.next);
};
