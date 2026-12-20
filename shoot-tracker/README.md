# 촬영 워크플로우 자동 관리: 설치와 운영

## 1. 한눈에 보기
- **Apps Script**: 공용 구글 워크스페이스 계정에서 10분마다 캘린더와 Gmail을 읽고, 촬영 건의 큰 단계를 자동으로 넘깁니다. 메일은 읽기만 하고 보내지 않습니다.
- **Supabase**: 촬영 건·기록·팀원 명단을 저장하고 로그인을 처리합니다.
- **대시보드**: 팀이 보는 화면(`dashboard/`). 큰 단계는 자동, 세부 단계는 팀이 체크합니다.

## 2. 준비물 (계정은 직접 만들고, 키도 직접 입력합니다)
1. Supabase 계정
2. 구글 워크스페이스 공용 계정(촬영 캘린더와 메일을 받는 계정)
3. Vercel 계정
4. Anthropic Console 계정과 API key

## 3. Supabase 설정
1. 새 프로젝트를 만듭니다. `schema.sql`은 **새 프로젝트에서 한 번만** 실행합니다(다시 실행하면 오류가 납니다. 처음부터 다시 하려면 새 프로젝트를 만드세요).
2. Authentication → Sign In / Providers에서 **Confirm email**을 켭니다.
3. 같은 곳에서 **Google**을 켭니다. Google Cloud Console에서 OAuth 클라이언트를 만들고(범위는 email, profile만) Client ID/Secret을 입력합니다. 이 범위는 구글 심사가 필요 없습니다. OAuth 동의 화면도 설정해야 하고, Supabase의 Google 설정 화면에 나오는 콜백 주소(`https://<프로젝트>.supabase.co/auth/v1/callback`)를 OAuth 클라이언트의 승인된 리디렉션 URI에 넣어야 합니다. 빠뜨리면 `redirect_uri` 오류가 납니다. (이메일 링크 로그인은 이 설정 없이도 됩니다.)
4. `supabase/seed.sql`의 `ADMIN_EMAIL_HERE`를 첫 관리자 이메일로 바꿉니다. 이 관리자가 **로그인할 때 쓰는 이메일과 똑같아야** 합니다. 다르면 관리자가 잠깁니다.
5. SQL Editor에서 `supabase/schema.sql` 전체를 실행하고, 이어서 바꾼 `seed.sql`을 실행합니다.
6. Authentication → URL Configuration의 Site URL과 Redirect URLs에 대시보드 주소를 넣습니다("5. 대시보드 배포"에서 주소가 정해진 뒤 입력).
7. Project Settings → API에서 Project URL, `anon` key, `service_role` key를 확인해 둡니다. `service_role` key는 비밀입니다.

참고
- SQL Editor에서 함수(RPC)를 직접 시험하려면 먼저 `select set_config('request.jwt.claims', '{"role":"service_role"}', true);`를 같은 실행에 넣습니다. 이 화면에서는 `auth.jwt()`가 비어 있기 때문입니다.
- 권한 점검(개발자용): `shoot-tracker/.env.test`(git 제외됨)에 `SUPABASE_URL`, `ANON_KEY`, `MEMBER_EMAIL`, `MEMBER_PASSWORD`, `OUTSIDER_EMAIL`, `OUTSIDER_PASSWORD`를 적고 `node --env-file=.env.test supabase/rls-check.mjs`를 실행합니다(Node 20.6 이상). 테스트용 비밀번호 계정 두 개(멤버, 비멤버)가 필요합니다.

## 4. Apps Script 설치 (공용 워크스페이스 계정으로)
1. 터미널에서 `cd shoot-tracker/apps-script` 후 `npx @google/clasp login`. 이때 **공용 워크스페이스 계정**으로 로그인합니다.
2. script.google.com에서 새 프로젝트를 만들고(설정에서 Script ID 확인), `.clasp.json`의 `REPLACE_WITH_SCRIPT_ID`를 그 값으로 바꿉니다.
3. https://script.google.com/home/usersettings 에서 **Google Apps Script API**를 켭니다(공용 계정으로). 꺼져 있으면 push가 실패합니다.
4. `npx @google/clasp push`로 코드를 올립니다.
5. Apps Script 편집기 → 프로젝트 설정 → 스크립트 속성에 아래를 입력합니다.

| 이름 | 내용 |
|---|---|
| `SUPABASE_URL` | Supabase Project URL |
| `SUPABASE_SERVICE_KEY` | `service_role` key (비밀) |
| `CLAUDE_API_KEY` | Anthropic API key (비밀) |
| `CLAUDE_MODEL` | 선택. 비우면 `claude-opus-5-5`. 비용을 줄이려면 더 저렴한 모델(예: `claude-haiku-5-5`)을 적습니다 |
| `SHOOT_CALENDAR_ID` | 촬영 캘린더 ID(캘린더 설정 → 캘린더 통합) |
| `GMAIL_LAST_SYNC` | **비워 두세요.** 첫 실행 때 그 시각이 자동 기록되고, 이전 메일은 처리하지 않습니다 |

6. 편집기에서 `setupTrigger`를 **한 번** 실행합니다(10분마다 `syncAll` 실행). 처음 실행하면 캘린더·Gmail 읽기 등 권한 승인을 요청하니 승인합니다.
7. 확인: `syncAll`을 직접 한 번 실행하고, 실행 로그에 오류가 없는지 봅니다.

## 5. 대시보드 배포
1. `dashboard/config.js`에 Project URL과 **anon key**만 넣습니다. service key는 절대 넣지 않습니다.
2. Vercel에서 `shoot-tracker/dashboard` 폴더를 정적 사이트로 배포합니다(빌드 설정 없음).
3. 나온 주소를 "3. Supabase 설정" 6번처럼 Supabase Site URL과 Redirect URLs에 넣습니다.
4. 관리자로 로그인(Google 또는 이메일 링크) → 오른쪽 위 **설정**의 멤버에서 팀원 이메일을 추가합니다. 명단에 없는 사람은 로그인해도 데이터를 볼 수 없습니다.
   관리자·멤버 이메일은 **소문자로 바꿔 비교**합니다(대소문자가 달라도 같은 주소로 봅니다).
5. 촬영 카드의 **Gmail 링크**는 브라우저에 로그인된 구글 계정으로 열립니다. 팀원이 메일을 열어 보려면 그 브라우저에서 공용 메일함에 접근할 수 있어야 합니다(위임 등). 없으면 링크가 열리지 않거나 다른 메일함이 열립니다.

## 6. 운영 전환 (일반 Gmail에서 워크스페이스로 옮길 때)
1. 기존 Gmail의 설정 → 전달 및 POP/IMAP에서 새 공용 계정으로 **자동 전달**을 켭니다.
2. 이날부터 고객에게 나가는 메일은 새 공용 계정에서 보냅니다.
3. 운영 계정에서 `syncAll`을 한 번 실행합니다. `GMAIL_LAST_SYNC`가 비어 있으면 이 시각이 기록되어 이전 메일은 처리하지 않습니다. 시각을 직접 정해야 하면 편집기에서 `Math.floor(Date.now()/1000)` 값을 확인해 그 숫자를 넣습니다.
4. 진행 중인 촬영 건은 대시보드에서 현재 단계를 한 번 직접 지정합니다.

## 7. 팀 규칙 (꼭 지키기)
- 캘린더 일정 설명란에 **고객 이메일**과 **`#촬영명`** 태그를 적습니다. 같은 태그의 일정은 한 촬영으로 묶입니다.
- 고객에게 보내는 메일 제목은 맨 앞에 `[mgkim - 셀렉본]`(셀렉 요청) 또는 `[mgkim - 완성본]`(완성본 전달)을 붙입니다. `Re:`나 `Fwd:`가 앞에 붙으면 인정되지 않습니다.
- 고객은 고른 목록을 압축파일(zip)로 회신합니다.
- 매일 대시보드의 **확인 필요**를 확인하고 처리합니다.

## 8. 첫 실제 촬영 점검표
실제 촬영 하나를 끝까지 따라가며, 아래마다 카드의 **기록**에 남는지 봅니다.
1. 일정 등록 → 촬영 건 생성(촬영 대기)
2. 촬영 시작 → 촬영 중
3. `[mgkim - 셀렉본]` 메일 발송 → 고객 셀렉본 수신 대기
4. 고객 zip 회신 → 리터칭 진행 중
5. `[mgkim - 완성본]` 메일 발송 → 완성본 발송
단계 이동은 최대 10분 걸릴 수 있습니다. 4번의 zip 회신은 3번(셀렉본 메일) 단계가 화면에 나타난 뒤에 와야 인정됩니다.
안 남으면 확인 필요 목록과 Apps Script 실행 로그를 먼저 봅니다.

## 9. 알아둘 한계
- Claude는 규칙으로 정하기 어려운 판단에만 쓰이고 호출마다 비용이 듭니다. 모델은 `CLAUDE_MODEL`로 바꿉니다. Claude가 실패하거나 확신이 기준값보다 낮으면 자동 처리 없이 확인 필요로 보냅니다.
- 5분 구간에 메일 스레드가 500개를 넘으면 일부를 놓칠 수 있습니다(실행 로그에 기록됨).
- `schema.sql` 재실행은 새 프로젝트에서만 가능합니다.
- 화면 실시간 갱신은 `schema.sql` 끝의 `alter publication supabase_realtime ...` 줄이 필요합니다.

## 10. 개발자용
`cd shoot-tracker && npm test`
