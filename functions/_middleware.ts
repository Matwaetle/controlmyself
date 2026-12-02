// 모든 요청(정적 파일 포함) 앞에서 로그인을 확인한다. 본체는 server/auth.ts.
import { middleware, type AuthEnv } from '../server/auth.ts';

export const onRequest = (ctx: { request: Request; env: AuthEnv; next: () => Promise<Response> }) =>
  middleware(ctx.request, ctx.env, ctx.next);
