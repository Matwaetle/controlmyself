#!/usr/bin/env node
// AI(MCP) 열쇠 발급 + 이 PC의 Claude Code에 연결. 원문 열쇠는 화면에 출력하지 않는다. 설계: docs/ai-mcp.md
// 사용: node scripts/issue-ai-token.mjs <허용된 이메일> [이름표]
//   1) 열쇠 생성(lfo_ + 32바이트) 2) SHA-256 해시만 D1 ai_tokens에 넣기 3) claude mcp add (사용자 범위)
// 폐기: npx wrangler d1 execute lifeos --remote --command "DELETE FROM ai_tokens WHERE label='<이름표>'"
import { randomBytes, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const [email, label = `claude-code-${new Date().toISOString().slice(0, 10)}`] = process.argv.slice(2);
if (!email || !/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/.test(email)) {
  console.error('사용: node scripts/issue-ai-token.mjs <이메일> [이름표]  (작은따옴표 없는 ASCII 이메일)');
  process.exit(2);
}
if (!/^[\w.-]{1,60}$/.test(label)) {
  console.error('이름표는 영문·숫자·._- 60자까지');
  process.exit(2);
}
const URL_ = process.env.LIFEOS_MCP_URL ?? 'https://lifeos.dshs.work/mcp';
if (!/^https:\/\/[A-Za-z0-9.-]+(\/[\w\/-]*)?$/.test(URL_)) {
  console.error('LIFEOS_MCP_URL 형식이 이상합니다');
  process.exit(2);
}

const token = 'lfo_' + randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(token).digest('hex');
const win = process.platform === 'win32';
// 출력에 열쇠가 섞여 나오면 가린다.
const hide = s => String(s ?? '').split(token).join('lfo_***');
function run(cmd, args, what) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', shell: win }); // 윈도의 .cmd 실행 때문에 shell. 이메일·URL은 위 정규식으로 셸 특수문자를 막는다.
  if (r.status !== 0) {
    console.error(`✗ ${what} 실패 (코드 ${r.status})\n${hide(r.stderr || r.stdout).slice(-2000)}`);
    process.exit(1);
  }
  console.log(`✓ ${what}`);
  return hide(r.stdout);
}

// 같은 이메일의 옛 열쇠는 지운다(다시 발급 = 갈아 끼우기).
const sql = `DELETE FROM ai_tokens WHERE email = '${email.toLowerCase()}'; INSERT INTO ai_tokens (hash, email, label, created_at) VALUES ('${hash}', '${email.toLowerCase()}', '${label}', '${new Date().toISOString()}')`;
run('npx', ['wrangler', 'd1', 'execute', 'lifeos', '--remote', '--command', `"${sql}"`], 'D1에 열쇠 해시 등록');
spawnSync('claude', ['mcp', 'remove', 'lifeos', '-s', 'user'], { encoding: 'utf8', shell: win }); // 옛 연결이 있으면 지움(없어도 됨)
run('claude', ['mcp', 'add', '--transport', 'http', '-s', 'user', 'lifeos', URL_, '--header', `"Authorization: Bearer ${token}"`], 'Claude Code에 lifeos 연결 (사용자 범위)');
console.log(`완료. 이름표: ${label}. 확인: claude mcp list`);
