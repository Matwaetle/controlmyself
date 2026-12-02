# lifeos.dshs.work 배포 설계 (2026-12-02, 같은 날 인증 방식 개정)

## 목표·완료 조건
- https://lifeos.dshs.work 에서 LIFE OS가 열린다.
- 구글 로그인을 거쳐야 하고, 허용 목록에 없는 이메일은 앱(HTML 포함)·데이터에 닿지 못한다.
- 데이터는 이메일마다 따로. (옮길 기존 데이터 없음 — 노트북에 `data/lifeos.json`이 없었다.)
- 로컬 실행(`npm run dev`, `npm start`)은 지금처럼 그대로 동작한다.

## 구조
```
브라우저 → Cloudflare Pages
           functions/_middleware.ts : 모든 요청(정적 파일 포함) 앞에서 세션 쿠키 검사
           functions/auth/*         : 로그인 화면, 구글 ID 토큰 받기, 로그아웃
           functions/api/db.ts      : GET/PUT /api/db
           dist/                    : 정적 파일
        → D1 데이터베이스 lifeos: 표 dbs(email PK, rev, data, prev_data, updated_at)
```
- 화면 코드(`src/`)는 `/api/db`가 401이면 `/auth/login`으로 보내는 것만 바꾼다.
- 검증 로직 `isValidDB`는 `server/validate.ts`로 떼어 Node 서버와 Function이 같이 쓴다.

## 인증 — 직접 구글 로그인 (study.dshs.work 방식, Cloudflare Access는 쓰지 않음)
1. `functions/_middleware.ts`가 정적 파일을 포함한 **모든 요청 앞**에 선다(Pages 미들웨어는 정적 자산 요청에도 돈다). 그래서 `lifeos-bld.pages.dev`·배포별 `*.lifeos-bld.pages.dev`도 같은 코드가 막는다. (그 주소들은 구글 콘솔에 등록하지 않으니 로그인도 안 된다 — 의도.)
2. 로그인 없이 통과하는 길은 셋뿐이고 **(메서드, 경로)가 정확히 맞을 때만**: `GET`·`HEAD /auth/login`(로그인 화면), `POST /auth/google`, `POST /auth/logout`. 이 응답은 미들웨어가 직접 만들고 `next()`를 부르지 않는다(`functions/auth/*` 파일 없음 — 맞는 처리기가 없으면 Pages가 SPA index.html을 내주기 때문). 그 밖의 `/auth/*`는 세션과 관계없이 404. 세션이 없거나 틀리면: `GET`/`HEAD`이고 `/api/`가 아니면 302 `/auth/login`, 나머지는 401 JSON. `public/_routes.json`은 만들지 않는다.
3. 로그인 화면은 Google Identity Services 버튼(팝업·콜백 방식). 받은 ID 토큰을 `fetch POST /auth/google`로 보낸다. 조건: `Content-Type: application/json`, `Origin`이 요청 출처와 정확히 같음, 본문 8KB 이하(Content-Length 없어도 읽으며 잰다, 넘으면 413).
   - **토큰을 이 사이트에 묶기(study와 같은 클라이언트라서)**: `/auth/login`이 무작위 nonce를 쿠키 `__Host-lifeos-n`(5분, HttpOnly, Secure, SameSite=Strict, Path=/)에 넣고 GIS `initialize({nonce})`로 넘긴다. `/auth/google`은 토큰의 `nonce`가 그 쿠키와 같을 때만 받고, 성공하면 쿠키를 지운다. **nonce는 `rand.만료.HMAC(SESSION_SECRET, "lifeos-nonce|v1|"+rand.만료)`로 서버가 서명한다** — 쿠키는 요청자가 마음대로 정할 수 있으므로(1차 감사 높음 1번), 서명과 5분 만료를 먼저 확인한다. 그래서 study 로그·DB 등에서 새어 나온 토큰은 통하지 않는다. 남은 위험(2차 감사 낮음): 서명된 nonce는 누구나 `/auth/login`에서 받을 수 있고 브라우저에 묶이지 않는다. study 쪽에서 토큰이 새는 길(XSS, 등록된 리디렉션 URI로 우리 nonce를 넣은 링크를 피해자가 누르고 그 토큰이 로그·DB에 남는 경우 등)이 있으면 들어올 수 있다. 같은 nonce·토큰 쌍은 5분 안에 다시 쓸 수 있다(서버 상태 없음). 근본 해결은 lifeos 전용 OAuth 클라이언트(후속).
   - 세션 쿠키 서명 입력에도 `"lifeos-session|v1|"`를 앞에 붙여 다른 용도·다른 사이트 쿠키와 섞이지 않게 한다. 비밀값은 사이트마다 따로.
   - 로그인 실패 응답은 화면에 보여 줄 코드(`NOT_ALLOWED`, `CERTS_UNAVAILABLE`, `BAD_NONCE`, `EXPIRED`)만 그대로, 나머지는 `LOGIN_FAILED`. `aud`는 문자열 하나만 받는다(배열 거부).
4. 함수가 ID 토큰을 직접 검증: `https://www.googleapis.com/oauth2/v3/certs` 공개키(RS256만, kid 일치), `aud` = `GOOGLE_CLIENT_ID`, `iss` ∈ {`accounts.google.com`, `https://accounts.google.com`}, `exp`/`nbf`(60초 여유), `nonce` 일치, `email_verified === true`, ASCII 이메일. Access 검증과 `ACCESS_*` 환경값은 코드에서 지운다(Access 앱은 만든 적 없음 — 정리할 것 없음). 소문자 이메일이 `ALLOWED_EMAILS`에 있어야 한다(없으면 403, 화면에 "허용되지 않은 계정"). 공개키 캐시는 기존과 같다(1시간, 재요청 30초 간격, 못 받으면 503).
5. 통과하면 세션 쿠키 `__Host-lifeos` = `base64url(JSON{e:이메일, exp:지금+30일(초), v:1})` + `.` + `base64url(HMAC-SHA256(SESSION_SECRET, 앞부분))`. 속성 `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=2592000`. 화면은 `/`로 이동.
6. 매 요청 쿠키 검사: 형식, 서명(`crypto.subtle.verify` — 상수 시간 비교), `v === 1`, `exp > 지금`, **이메일이 지금도 `ALLOWED_EMAILS`에 있는지** → 허용 목록에서 빼면 바로 끊긴다. 전원 로그아웃은 `SESSION_SECRET` 교체. 개별 세션 강제 종료는 없음(후속).
7. `/api/db`도 미들웨어와 같은 함수로 쿠키를 다시 검사한다(두 겹, 미들웨어 설정 실수 대비).
8. 로그아웃: `POST /auth/logout`(Origin 정확히 일치) → `Max-Age=0`으로 쿠키 지움. 화면에 로그아웃 버튼 다는 것은 이번 범위 밖.
9. 설정이 빠지면(`GOOGLE_CLIENT_ID`, 32자 이상 `SESSION_SECRET`, 비지 않은 `ALLOWED_EMAILS`, `DB`) 로그인 화면을 포함한 모든 요청이 500으로 닫힌다(fail-closed).
- 로그인 화면 응답 헤더: `Cache-Control: no-store`, `Referrer-Policy: strict-origin-when-cross-origin`(GIS가 출처를 본다), CSP `default-src 'none'; script-src 'nonce-<무작위>' https://accounts.google.com/gsi/client; style-src 'nonce-<무작위>' https://accounts.google.com/gsi/style; frame-src https://accounts.google.com/gsi/; connect-src 'self' https://accounts.google.com/gsi/; img-src https: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`. COOP는 붙이지 않는다(팝업).
- 함수가 만드는 모든 응답에 `Cache-Control: no-store`. CORS 헤더는 주지 않는다. 정적 응답(`next()` 결과)에는 미들웨어가 `_headers`와 같은 보안 헤더(frame-ancestors none, X-Frame-Options DENY, Referrer-Policy same-origin, nosniff)를 직접 붙인다(`_headers`가 함수 경로에 적용되는지 불확실하므로). HTML 응답은 `Cache-Control: no-store`.
- 세션 만료와 편집: `/api/db` GET이 401이면 바로 `/auth/login`. PUT이 401이면 저장 못 한 판을 sessionStorage `lifeos-unsaved`에 넣고 이동한다. 로그인 뒤 첫 GET에서 그 값이 있으면 기존 충돌 배너(이 탭 버전으로 덮어쓰기 / 최신 유지)로 보여 준다.
- 배포별 주소(`<해시>.lifeos-bld.pages.dev`)는 그때 코드로 같은 D1에 계속 닿는다 → 보안 수정을 배포하면 옛 배포를 `wrangler pages deployment delete`로 지운다.
- 남은 위험(받아들임): 정적 파일까지 함수를 거치므로 로그인 안 한 요청만으로 무료 일일 한도(계정 단위)를 소모시킬 수 있다 — 가용성 문제이고 study도 같은 구조다. 필요해지면 커스텀 도메인 속도 제한 규칙.
- 남은 위험(받아들임): 무료 한도 초과 때 정적 파일이 미들웨어 없이 나가는지 미확인. 앱 코드는 어차피 공개 저장소에 있으니 HTML 노출은 피해가 없고, 데이터(`/api/db`)는 함수가 죽으면 같이 막힌다.
- `GOOGLE_CLIENT_ID`는 공개값(study와 같은 클라이언트)이라 `wrangler.toml [vars]`. `SESSION_SECRET`, `ALLOWED_EMAILS`는 비밀 변수. 이메일은 저장소(공개)에 쓰지 않는다.
- 구글 콘솔(아성): 그 클라이언트의 "승인된 자바스크립트 원본"에 `https://lifeos.dshs.work` 추가.
- PUT `/api/db`는 기존대로: JSON만, `Origin` 정확히 일치, 900KB 상한.

## 저장
- GET: 행이 없으면 `{rev:0, db:emptyDB()}`.
- PUT: 본문 900KB 상한(D1 행 약 2MB에 data+prev_data), 직렬화한 크기로도 다시 잰다, `isValidDB`. rev 0이면 `INSERT ... ON CONFLICT DO NOTHING`, 아니면 `UPDATE ... WHERE email=? AND rev=?`. 바뀐 행이 0이면 409 + 현재 값. 한 문장 비교-교체라 동시 저장에도 안전.
- 백업: 직전 판 한 개를 `prev_data` 열에 남긴다(파일 판의 .bak과 같은 역할).

## 하지 않는 것 (후속 후보)
- 화면 로그아웃 버튼, 개별 세션 강제 종료.
- 사용자 승인 요청 화면. 사람 추가는 `ALLOWED_EMAILS` 비밀 변수만 고친다.
- 저장 실패 상태에서 새로고침하면 그 사이 편집은 사라진다.

## 배포
- Git 연동 없음. 커밋된 판만 올리도록 깨끗한 워크트리에서 `npm run deploy`(빌드 + `wrangler pages deploy`). 스키마는 `wrangler d1 migrations apply lifeos --remote`.
- 비밀 변수: `ALLOWED_EMAILS`, `SESSION_SECRET` (`wrangler pages secret put <이름> --project-name lifeos`). 하나라도 없으면 전부 500.
- 테스트: `server/cf.test.ts`, `server/auth.test.ts` (테스트용 RSA 키 + node:sqlite로 D1 흉내).
- 배포 뒤 확인(쿠키 없이, `lifeos.dshs.work`와 `lifeos-bld.pages.dev` 둘 다): `/`, `/index.html`, `/assets/<실제 파일>`, `/없는경로` → 302 `/auth/login`. `GET /auth/google`, `GET /auth/logout`, `GET /auth/xyz` → 404(앱 HTML 아님). `HEAD /auth/login` → 200. `GET /api/db` → 401. `curl -I`로 헤더 확인. 그리고 실제 구글 로그인 → 저장 → 다시 열기, 콘솔 CSP 위반 0건.
