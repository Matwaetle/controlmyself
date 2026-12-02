# lifeos.dshs.work 배포 설계 (2026-12-02)

## 목표·완료 조건
- https://lifeos.dshs.work 에서 LIFE OS가 열린다.
- 구글 로그인을 거쳐야 하고, 허용 목록에 없는 이메일은 앱·데이터에 닿지 못한다.
- 데이터는 이메일마다 따로. 지금 노트북 `data/lifeos.json`은 아성 계정으로 옮긴다.
- 로컬 실행(`npm run dev`, `npm start`)은 지금처럼 그대로 동작한다.

## 구조
```
브라우저 → Cloudflare Access(구글 로그인 + 허용 이메일 정책)
        → Cloudflare Pages: dist/ 정적 파일 + functions/api/db.ts
        → D1 데이터베이스 lifeos: 표 dbs(email PK, rev, data, updated_at)
```
- 화면 코드(`src/`)는 바꾸지 않는다. 같은 `GET/PUT /api/db` 약속(rev 비교, 409면 최신 반환)을 Function이 그대로 따른다.
- 검증 로직 `isValidDB`는 `server/validate.ts`로 떼어 Node 서버와 Function이 같이 쓴다.

## 인증 (두 겹)
1. Access 앱이 `lifeos.dshs.work`, `lifeos-bld.pages.dev`, `*.lifeos-bld.pages.dev`(배포별 주소) 세 곳을 한 앱으로 막는다(AUD 하나). 정책: 허용 이메일만, IdP는 Google. 세션 기간 1개월.
2. Function은 헤더 이메일을 믿지 않고 `Cf-Access-Jwt-Assertion` JWT를 직접 검증한다: 팀 도메인의 `/cdn-cgi/access/certs` 공개키(RS256, kid 일치), `aud` = 앱 AUD, `iss` = 팀 도메인, `exp`/`nbf`. 통과한 `email`이 `ALLOWED_EMAILS`(Pages 비밀 변수, 쉼표 구분, 소문자 비교)에 있어야 한다. 아니면 401/403. 설정값이 빠졌으면 500으로 닫힌다(fail-closed).
- 이메일 같은 개인 정보는 저장소(공개)에 쓰지 않는다. 비밀 변수·D1에만.
- PUT은 `Content-Type: application/json`만 받는다(다른 출처에서는 사전 요청이 필요하고 CORS 헤더를 주지 않으니 막힌다). `Origin`이 없거나 요청 출처와 다르면 403. CORS 헤더는 주지 않는다. `public/_headers`로 iframe 삽입을 막는다.

## 저장
- GET: 행이 없으면 `{rev:0, db:emptyDB()}`.
- PUT: 본문 900KB 상한(D1 행 약 2MB에 data+prev_data), 직렬화한 크기로도 다시 잰다, `isValidDB`. rev 0이면 `INSERT ... ON CONFLICT DO NOTHING`, 아니면 `UPDATE ... WHERE email=? AND rev=?`. 바뀐 행이 0이면 409 + 현재 값. 한 문장 비교-교체라 동시 저장에도 안전.
- 백업: 직전 판 한 개를 `prev_data` 열에 남긴다(파일 판의 .bak과 같은 역할).

## 아성이 직접 할 것 (계정 일)
- `wrangler login` 브라우저 승인.
- Zero Trust(무료) 팀 만들기, Google IdP 연결(GCP OAuth 클라이언트 필요), Access 앱·정책 만들기 — 단계별 안내를 준다.

## 하지 않는 것 (후속 후보)
- Access 세션이 끝난 뒤 저장이 실패하면 화면은 "저장 실패"만 보인다(다시 로그인 안내 없음).
- 사용자 승인 요청 화면. 사람을 추가하려면 Access 정책과 `ALLOWED_EMAILS` 두 곳을 모두 고친다(한쪽만이면 막힘).
- 저장 실패 상태에서 새로고침하면 그 사이 편집은 사라진다.

## 배포
- Git 연동 없음. `npm run deploy`(빌드 + `wrangler pages deploy`). 스키마는 `wrangler d1 migrations apply lifeos --remote`.
- 비밀 변수: `ALLOWED_EMAILS`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` (`wrangler pages secret put <이름> --project-name lifeos`). 하나라도 없으면 `/api/db`는 500.
- 테스트: `server/cf.test.ts` (테스트용 RSA 키 + node:sqlite로 D1 흉내).
