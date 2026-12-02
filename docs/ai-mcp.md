# AI 연결 (MCP) 설계 — 2026-12-02

## 목표·완료 조건
- 아성의 Claude Code(터미널·데스크톱 Code 탭)가 명령 한 줄 연결로 LIFE OS를 읽고 쓴다.
- AI는 "오늘 뭐 해야 해?", "이 프로젝트 마감 다음 주 금요일로", "내일 9~11시 작업 블록 잡아 줘", "이 생각 받은편지함에 넣어 줘"를 도구 한두 번으로 처리한다.
- 화면과 같은 업무 규칙을 지킨다: 활성 프로젝트 WIP 제한, 하루 목표 3개, 수면·여가 블록과 겹치기 금지, 시간 형식.
- 쓰기는 전부 아니면 전무(중간 실패 시 저장 안 함), 동시 저장은 rev 비교-교체로 안전.
- 열쇠가 없거나 틀리면 아무것도 못 한다. 웹 로그인 쿠키로는 `/mcp`를 못 쓰고, 열쇠로는 `/api/db`·화면을 못 쓴다.

## 길
- `POST /mcp` 하나 (MCP Streamable HTTP, **상태 없음**, 응답은 항상 `application/json` — SSE 안 씀). `GET`·`DELETE /mcp` → 405.
- 미들웨어(`server/auth.ts`)가 `pathname === '/mcp'`이면 세션 쿠키 검사 대신 `server/mcp.ts`로 보낸다(`next()` 안 부름). `/mcp/…` 등 다른 길은 지금처럼 세션 검사.
- 요청 본문 256KB 상한(읽으며 잰다), `Content-Type: application/json`만.
- `Origin` 헤더가 있으면 요청 출처와 정확히 같아야 한다(브라우저·DNS 리바인딩 차단). Claude Code는 Origin을 보내지 않는다.
- 응답 `Cache-Control: no-store`, CORS 헤더 없음.

## 열쇠
- 형식 `lfo_` + 32바이트 무작위 base64url. 서버는 SHA-256 hex만 D1 표 `ai_tokens(hash PK, email, label, created_at, last_used_at)`에 둔다(원문 저장 안 함).
- `Authorization: Bearer <열쇠>` → 해시로 찾고, 그 이메일이 **지금도 `ALLOWED_EMAILS`에 있어야** 한다. 없거나 틀리면 401 + `WWW-Authenticate: Bearer`.
- `last_used_at`은 1시간 넘게 지났을 때만 갱신(쓰기 줄이기).
- 발급: 이번에는 화면 없이 Claude가 로컬에서 만들어 해시만 `wrangler d1 execute --remote`로 넣고, 원문은 `claude mcp add … --header "Authorization: Bearer …" -s user`로 아성 PC의 Claude Code 설정에만 둔다(채팅·저장소에 원문을 쓰지 않는다). 폐기: 그 행 삭제. 화면에서 발급·폐기는 후속.
- 마이그레이션 `migrations/0002_ai_tokens.sql`.

## JSON-RPC
- 메시지 하나만(배열이면 -32600). 메서드: `initialize`, `ping`, `tools/list`, `tools/call`, `notifications/*`(202, 본문 없음). 그 밖 -32601. 깨진 JSON -32700.
- `initialize`: 클라이언트 `protocolVersion`이 {`2025-06-18`, `2025-03-26`, `2024-11-05`} 중이면 그대로, 아니면 `2025-06-18`. `capabilities: {tools: {}}`, `serverInfo {name: 'lifeos', version}`, `instructions`(아래 규칙 요약, 한국어).
- 도구 오류(규칙 위반 등)는 JSON-RPC 오류가 아니라 `result.isError: true` + 사람이 읽을 이유(AI가 고쳐서 다시 부르게).

## 도구 (세 개)
1. `lifeos_read` `{from?, to?, include_closed?}` — 기본 범위 어제~7일 뒤. 돌려줌: `today`·`now`(KST), `rev`, `settings`, `budget`, `wip{active, limit}`, `projects`(기본 DONE·STOPPED 제외), 범위 안 `goals`·`blocks`(날짜·시작 순)·`retros`, `inbox`(기본 new·queued만). 범위 최대 62일.
2. `lifeos_change` `{changes: Change[] (1~50)}` — `Change = {action: add|update|delete, type: project|goal|block|inbox|retro|settings, id?, fields?, activate?}`.
   - project: add(이름 필수, 상태는 화면처럼 QUEUED로 시작, fields: name, field, purpose, doneCriteria, deadline(빈 문자열/null이면 기한 없음), nextAction). update: 같은 칸 + `status`. 상태 변경은 화면의 `changeStatus` 그대로 — 자리가 없으면 `activate`(`{kind:'queue'}`·`{kind:'swap', demoteId, demoteTo: MAINTAIN|QUEUED}`·`{kind:'exception', until}`) 없이는 거부하고 이유와 고를 수 있는 것을 알려 준다. STOPPED는 `stopReason` 필수(+`reviewDate`, `resumeCondition`).
   - goal: add(text, date 기본 오늘, projectId) — 하루 3개(`addGoal`). update(text, done, projectId, date). delete.
   - block: add(date 기본 오늘, start, end, title, kind 기본 work, projectId, doneCriteria). update는 합친 뒤 `checkBlock`(시간 형식, 겹침, 수면·여가 보호). `done: true|false`로 끝냄 표시(`doneAt`). delete.
   - inbox: add(text, status 기본 new), update(text, status, projectId), delete.
   - retro: add/update 모두 날짜 기준 덮어쓰기(`upsertRetro`; date 기본 오늘, done, notDoneReasons, firstAction). delete(date).
   - settings: update(mode, wipLimit 1~10). budget은 이번 범위 밖.
   - 칸 검사: 모르는 칸 거부, 문자열 2000자 이하, 날짜 `YYYY-MM-DD` 실제 날짜, 시각 `HH:MM`, `projectId`는 있는 프로젝트, `id`는 있는 항목.
   - 순서대로 복사본에 적용 → 하나라도 실패하면 몇 번째·왜를 돌려주고 저장 안 함 → 마지막에 `isValidDB` → rev 비교-교체 저장. 충돌이면 최신을 다시 읽어 처음부터 다시 적용(최대 3번).
   - 돌려줌: 새 `rev`, 바뀐 항목 `{index, type, id}` 목록.
3. `lifeos_capture` `{text}` — 받은편지함에 하나 넣기(가장 흔한 일 지름길).

## 화면과의 관계
- 열린 탭은 창으로 돌아올 때 다시 불러온다. 탭에 저장 안 한 편집이 있으면 기존 충돌 배너가 뜬다(AI 변경을 덮어쓸지 고름).
- 시간대는 KST 고정(+9, 서머타임 없음).

## 테스트
- `server/mcp.test.ts`: 열쇠 없음·틀림·허용 목록 밖 → 401, Origin 다름 → 403, 쿠키만으로 /mcp 불가, 열쇠로 /api/db 불가, initialize·tools/list·ping·알림, 각 도구 정상·규칙 위반(WIP, 목표 4개째, 수면 겹침, 모르는 칸, 없는 id)·전부 아니면 전무·충돌 재시도.
- 배포 뒤: `claude mcp list`에서 연결됨, 실제로 읽기·쓰기 한 번씩.

## 설계 검토 반영 (spec-reviewer 1차, 위 내용보다 이것이 우선)
1. 발급은 `scripts/issue-ai-token.mjs <이메일>` 하나: 열쇠 생성 → 해시를 `wrangler d1 execute --remote`로 넣기 → `claude mcp add --transport http lifeos https://lifeos.dshs.work/mcp --header "Authorization: Bearer …" -s user`를 자식 프로세스(인자 배열, 셸 안 거침)로 실행. 원문은 어디에도 출력하지 않는다. 완료: 터미널 `claude mcp list`에 lifeos 연결됨.
2. 도구마다 `inputSchema`(JSON Schema)와 칸 목록·예시를 description에 둔다. 결과는 `content:[{type:'text', text: JSON}]` + `structuredContent`. annotations: read `readOnlyHint`, change `destructiveHint`, capture 둘 다 아님. 칸 이름 정리: block 끝냄은 `fields.done`(참/거짓), goal 완료도 `fields.done`(참/거짓), retro는 `fields.date, did, notDoneReasons, firstAction`(`did`가 저장 칸 `done`에 들어감 — 이름 겹침 회피). retro 삭제·수정은 `fields.date`. settings는 `id` 없음.
3. 같은 묶음 안 참조: `id`·`projectId`·`activate.demoteId`에 `"$3"`이면 3번째(1부터) change가 add로 만든 id. 앞쪽 add만.
4. 서버의 오늘·지금은 `kstNow(ms)`로만(+9시간 후 UTC 필드). `dateStr()`·`new Date()` 지역 시간 쓰지 않음. 화면 헬퍼에 넘기는 today도 이것.
5. 전송: Accept 검사 안 함(406 없음), `Mcp-Session-Id` 만들지도 보지도 않음, `MCP-Protocol-Version` 헤더는 없거나 지원 목록이면 통과, 그 밖 400. id 없는 메시지(알림)와 method 없는 메시지(클라이언트 응답)는 202 본문 없음. 파싱 오류 -32700·잘못된 요청 -32600은 HTTP 400 + `id:null`, 그 밖 JSON-RPC 오류는 200. `jsonrpc:"2.0"` 검사, 모르는 도구 -32602.
6. `/.well-known/oauth-*`, `/.well-known/openid-*`와 `/mcp/…`는 세션과 관계없이 404 JSON(OAuth 탐색이 로그인 화면으로 빠지지 않게). 401 본문 `{error:'BAD_TOKEN'}`.
7. 경계: project delete는 화면과 같이 연결 정리(goal·block projectId 제거, inbox linked→new). goal 날짜 이동도 옮긴 날 3개 제한. retro update는 준 칸만 합침(없으면 새로). inbox `linked`는 projectId 필수, `new`·`queued`·`dropped`로 바꾸면 projectId 제거. deadline 빈 값·null이면 키 삭제. block 제목 비면 종류 이름. wipLimit을 활성 수보다 낮추면 허용 + 경고. `activate:queue`면 결과에 "대기열로 감" 표시. 자리가 있으면 activate 무시. 충돌 3번 실패 → isError "다른 곳에서 계속 저장 중 — 잠시 뒤 다시". 바뀐 것이 없으면 저장하지 않음.
8. `cf.ts`에서 `saveDb(env, email, rev, db, now)`를 떼어 /api/db와 /mcp가 같이 쓴다(rev 0 INSERT, 900KB 검사, prev_data). 칸 검사가 실제 방어선(isValidDB는 겉모양만).
9. rev는 AI에게 보여 주지 않는다(읽기·쓰기 모두). 남은 위험: 화면 탭이 옛 rev로 편집하면 충돌 배너가 뜨고, "이 탭 버전으로 덮어쓰기"를 고르면 AI 변경이 사라진다. 화면은 이번에 안 바꿈.
10. 순서: 메서드 → Origin → Bearer(대소문자 무시, `lfo_`+43자 형식 아니면 해시 전에 401) → MCP-Protocol-Version → Content-Type → 본문 256KB. 열쇠 이메일은 소문자. D1 오류는 500. last_used 갱신 실패는 무시.
