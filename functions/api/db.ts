// Cloudflare Pages Function: /api/db. 본체는 server/cf.ts (테스트는 server/cf.test.ts).
import { handle, type Env } from '../../server/cf.ts';

export const onRequest = (ctx: { request: Request; env: Env }): Promise<Response> => handle(ctx.request, ctx.env);
