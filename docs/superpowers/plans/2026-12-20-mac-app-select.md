# 맥 프로그램 + 셀렉 원본 모으기 — 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 지금 대시보드를 그대로 여는 맥 프로그램(Electron)을 만들고, 카드에서 고객 셀렉 zip에 맞춰 외장 디스크의 원본 RAW를 `셀렉` 폴더로 복사하는 기능을 넣는다.

**Architecture:** 맥 프로그램은 배포된 대시보드 주소를 `BrowserWindow`로 열고, preload가 그 주소의 페이지에만 좁은 창구 `window.studioDesktop`을 연다. 파일 판단(이름 규칙·대조·복사 계획)은 Electron 없는 순수 모듈 `select-core.js`, 파일 I/O는 `select-fs.js`, IPC 검증·복사 계획 보관은 `handlers.js`가 맡고 모두 `node --test`로 테스트한다. 대시보드는 창구가 있을 때만 맥 기능과 6자리 코드 로그인을 보여 주고, 결과는 새 RPC로 `activity_log`에 남긴다.

**Tech Stack:** Electron(최신 안정판) + electron-builder(dmg, universal, 서명 없음), Node 20+ `node --test`, 맥 기본 `/usr/bin/zipinfo`, 기존 Supabase(Postgres RPC) + 단일 `index.html` 대시보드(React 18 UMD + Babel standalone).

**Spec:** `docs/superpowers/specs/2026-12-20-mac-app-select-design.md` (앞선 설계: `docs/superpowers/specs/2026-12-20-shoot-workflow-design.md`)

## Global Constraints

- 모든 코드는 `shoot-tracker/` 아래, 맥 프로그램은 `shoot-tracker/desktop/`에 둔다. 브랜치 `shoot-workflow`에서 작업하고 커밋은 경로를 명시한다(`git add -A` 금지). 커밋 끝줄: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **원본은 절대 옮기거나 지우거나 고치지 않는다.** 원본 경로에 쓰는 파일 API(`rename`, `unlink`, `rm`, `writeFile`, 덮어쓰기 복사)는 쓰지 않는다. 복사는 `fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL)`만 쓴다.
- 결과 폴더 이름은 정확히 `셀렉`. 원본 폴더 옆(`path.join(path.dirname(rawFolder), '셀렉')`)에 만든다. 원본 폴더가 디스크 맨 위(`/Volumes/<이름>` 자체)면 그 안(`path.join(rawFolder, '셀렉')`)에 만든다. `셀렉` 안은 원본 검색에서 뺀다.
- 셀렉본 이름 규칙: `^(\d{3})_(.+)\.(jpe?g|png|tiff?|heic)$` (대소문자 무시). 원본 이름 = 두 번째 그룹. 예: `021_30D2111.jpg` → `30D2111`.
- 원본 확장자(한곳에 상수로): `.raf .cr3 .cr2 .nef .arw .dng .orf .rw2`. 같은 폴더의 같은 이름 `.xmp`도 함께 복사한다. 카메라가 만든 `.jpg`는 복사하지 않는다. 이름 대조는 대소문자를 무시한다.
- 같은 원본 이름이 두 군데 이상에서 나오면 **아무것도 복사하지 않는다**.
- 복사 파일 이름은 원본 이름 그대로. `셀렉`에 같은 이름이 있으면 덮어쓰지 않고 건너뛴다.
- zip만 지원한다. 다른 형식이면 정확히 `zip 파일만 읽을 수 있어요` 를 보여 준다.
- 압축 안의 `__MACOSX/` 아래 항목, 이름이 `.`으로 시작하는 항목, 폴더 항목은 조용히 무시한다(건너뜀 목록에도 넣지 않는다).
- `window.studioDesktop`에는 아래 Interfaces의 6개 함수만 둔다. 웹 페이지에 Node·임의 파일 접근을 주지 않는다(`contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`). 창구는 설정된 대시보드 origin의 페이지에서만 열린다. 다른 origin으로의 이동은 막고, 새 창·외부 링크는 기본 브라우저로 연다.
- 복사는 메인 프로세스가 보관한 계획(토큰)으로만 한다. 웹 페이지가 보낸 원본·대상 경로로 복사하지 않는다.
- 대시보드에는 anon key만. 새 비밀값 없음. UI 문구는 한국어.
- 경로를 다시 고르는 것은 팀원이 버튼을 눌렀을 때만이다(자동으로 저장된 경로를 덮어쓰지 않는다).
- 휴대폰·일반 브라우저에서는 맥 기능(원본 폴더·셀렉 모으기 버튼, 코드 로그인)이 보이지 않고, 지금 화면·로그인이 그대로다.

## Review Focus

1. 맥에서 만든 zip(`__MACOSX/._021_…`, `.DS_Store`, 폴더 안에 사진) → 숨김 항목은 조용히 무시, 폴더 안 사진은 이름만으로 처리. (Task 1 테스트)
2. 대소문자·확장자 차이(`021_30d2111.JPG` ↔ `30D2111.RAF`), 카메라 폴더의 `30D2111.JPG` 동반 파일 → 원본만 매칭, 카메라 jpg 제외. (Task 1 테스트)
3. 복사 도중 실패 후 다시 실행 / `셀렉`에 이미 같은 파일 → 덮어쓰지 않고 이어서 복사. (Task 2 테스트)
4. 외장 디스크가 안 꽂힌 맥, 또는 다른 맥의 내부 디스크 폴더가 저장된 카드를 열 때 → 디스크 이름(또는 '이 맥에는 없는 폴더')을 알려 주고 아무것도 복사·저장하지 않음. (Task 1 `diskNameOf`, Task 3 `checkFolder` 테스트)
5. 웹 페이지가 엉뚱한 경로나 위조 토큰으로 복사를 요청 → 거부. (Task 3 테스트)

---

## 파일 구조

```
shoot-tracker/
  package.json                    # test: node --test apps-script/test dashboard/test desktop/test
  supabase/schema.sql             # shoots.raw_folder, RPC set_raw_folder, log_select_copy
  dashboard/index.html            # 맥 창구가 있을 때: 코드 로그인, 원본 폴더·셀렉 모으기
  desktop/
    package.json                  # electron, electron-builder (devDependencies), build 설정
    config.json                   # {"dashboardUrl": "https://YOUR-DASHBOARD.vercel.app/"}
    main.js                       # 창, 이동 제한, IPC 등록 (얇게)
    preload.js                    # window.studioDesktop
    handlers.js                   # 순수에 가까운 IPC 처리: 입력 검증, 계획 토큰 보관
    select-core.js                # 순수: 이름 규칙, 대조, 복사 계획
    select-fs.js                  # I/O: zip 목록, 폴더 훑기, 복사
    test/select-core.test.js  test/select-fs.test.js  test/handlers.test.js
  README.md                       # 맥 프로그램 장 추가
```

`desktop/test`는 Electron 없이 Node 기본 모듈만 쓴다(루트 `npm test`가 `desktop/node_modules` 없이 돌아야 한다).

---

### Task 1: 셀렉 판단 로직 (`select-core.js`)

**Files:**
- Create: `shoot-tracker/desktop/select-core.js`, `shoot-tracker/desktop/test/select-core.test.js`
- Modify: `shoot-tracker/package.json` (test에 `desktop/test` 추가)

**Interfaces:**
- Produces (CommonJS `module.exports`):
  - `RAW_EXTS: string[]` — `['.raf','.cr3','.cr2','.nef','.arw','.dng','.orf','.rw2']`
  - `parseSelectName(entry: string) -> {kind:'ok', base:string} | {kind:'ignore'} | {kind:'skip', name:string, reason:string}` — `entry`는 zip 안 경로(`a/b/021_x.jpg`). 폴더 항목(`/`로 끝남), `__MACOSX/` 아래, `.`으로 시작하는 파일 이름 → `ignore`. 규칙 불일치 → `skip`(name = 파일 이름만, reason = `'이름 규칙과 다름'`).
  - `selectDirFor(rawFolder: string) -> string` — Global Constraints의 규칙.
  - `diskNameOf(p: string) -> string|null` — `/Volumes/<이름>/…` 이면 `<이름>`, 아니면 `null`.
  - `planCopy({entries: string[], files: string[], selectDir: string, existing: string[]}) -> Plan`
    - `files`: 원본 폴더 아래 모든 파일의 절대 경로(셀렉 폴더 제외는 호출자 책임이지만, `selectDir` 아래 경로가 섞여 와도 무시한다).
    - `existing`: `selectDir`에 이미 있는 파일 이름들.
    - `Plan = { copies: {from:string, to:string}[], missing: string[], skipped: {name, reason}[], duplicates: {base:string, paths:string[]}[], alreadyThere: string[], total: number }`
    - `total` = 중복 제거된 셀렉본 원본 이름 수. `missing`·`alreadyThere`는 원본 이름(`30D2111`)이나 파일 이름(`30D2111.RAF`) 그대로, 정렬.
    - 같은 base의 원본(RAW_EXTS 확장자)이 2개 이상 → `duplicates`에 넣고, **`duplicates`가 하나라도 있으면 `copies`는 빈 배열**.
    - 원본 하나마다 `{from: 원본경로, to: path.join(selectDir, 원본파일이름)}`, 같은 폴더에 같은 base의 `.xmp`(대소문자 무시)가 있으면 그것도 추가. `to`의 파일 이름이 `existing`에 있으면 copies 대신 `alreadyThere`.

- [ ] **Step 1: 실패하는 테스트 작성** (`desktop/test/select-core.test.js`, `node:test` + `node:assert/strict`)
  - `parseSelectName('021_30D2111.jpg')` → `{kind:'ok', base:'30D2111'}`; `'고객폴더/005_A7R0042.JPEG'` → base `'A7R0042'`; `'021_30d2111.JPG'` → base `'30d2111'`.
  - `'__MACOSX/고객폴더/._021_30D2111.jpg'`, `'.DS_Store'`, `'고객폴더/'` → `{kind:'ignore'}`.
  - `'30D2111.jpg'`, `'21_30D2111.jpg'`, `'021_30D2111.pdf'` → `{kind:'skip', name:<파일이름>, reason:'이름 규칙과 다름'}`.
  - `selectDirFor('/Volumes/SSD1/2026/촬영A/원본')` → `'/Volumes/SSD1/2026/촬영A/셀렉'`; `selectDirFor('/Volumes/SSD1/2026/촬영A/원본/')` → 같은 값; `selectDirFor('/Volumes/SSD1')` → `'/Volumes/SSD1/셀렉'`.
  - `diskNameOf('/Volumes/SSD1/2026/a')` → `'SSD1'`; `diskNameOf('/Users/kim/a')` → `null`.
  - `planCopy` 정상: entries `['021_30D2111.jpg','022_A7R0042.jpg','__MACOSX/._021_30D2111.jpg','memo.txt','023_30D2111.jpg']`, files `['/V/촬영A/원본/X-T5/30D2111.RAF','/V/촬영A/원본/X-T5/30D2111.JPG','/V/촬영A/원본/X-T5/30d2111.xmp','/V/촬영A/원본/A7R/A7R0042.ARW']`, selectDir `'/V/촬영A/셀렉'`, existing `[]` → copies = RAF, xmp, ARW 세 개(`to`는 `/V/촬영A/셀렉/30D2111.RAF` 등, 원본 이름 그대로), missing `[]`, skipped `[{name:'memo.txt', reason:'이름 규칙과 다름'}]`, total `2`, duplicates `[]`.
  - 못 찾음: entries에 `'024_30D2290.jpg'` 추가 → missing `['30D2290']`.
  - 중복: files에 `'/V/촬영A/원본/X-H2/30D2111.RAF'` 추가 → duplicates `[{base:'30D2111', paths:[두 경로]}]`, copies `[]`.
  - 이미 있음: existing `['30D2111.RAF']` → `alreadyThere`에 `'30D2111.RAF'`, copies에 RAF 없음(xmp는 있음).
  - 셀렉 폴더 안 파일 무시: files에 `'/V/촬영A/셀렉/30D2111.RAF'`가 있어도 duplicates 아님.

- [ ] **Step 2: 실패 확인** — Run: `cd shoot-tracker && node --test desktop/test/select-core.test.js` / Expected: FAIL (모듈 없음)
- [ ] **Step 3: `select-core.js` 구현** — `node:path`만 사용. 대조 키는 `base.toLowerCase()`.
- [ ] **Step 4: 통과 확인** — Run: `cd shoot-tracker && npm test` / Expected: 기존 58개 + 새 테스트 모두 pass
- [ ] **Step 5: 커밋** — `git add shoot-tracker/package.json shoot-tracker/desktop/select-core.js shoot-tracker/desktop/test/select-core.test.js` → `git commit -m "desktop: 셀렉 원본 판단 로직"`

---

### Task 2: 파일 읽기·복사 (`select-fs.js`)

**Files:**
- Create: `shoot-tracker/desktop/select-fs.js`, `shoot-tracker/desktop/test/select-fs.test.js`

**Interfaces:**
- Consumes: 없음 (Task 1과 독립, 같은 폴더)
- Produces:
  - `listZip(zipPath: string) -> Promise<string[]>` — `execFile('/usr/bin/zipinfo', ['-1', zipPath])`의 줄 목록. 실패(zip이 아님 등)하면 `Error` with `code = 'ZIP_ONLY'`, message `'zip 파일만 읽을 수 있어요'`.
  - `walkFiles(root: string, excludeDir: string) -> Promise<string[]>` — `root` 아래 모든 일반 파일의 절대 경로(재귀). `excludeDir` 아래와 이름이 `.`으로 시작하는 파일·폴더는 뺀다. 심볼릭 링크는 따라가지 않는다.
  - `listNames(dir: string) -> Promise<string[]>` — 폴더 안 파일 이름. 폴더가 없으면 `[]`.
  - `copyAll(copies: {from,to}[], onProgress: (done:number, total:number) => void) -> Promise<{copied: string[], alreadyThere: string[], failed: {name:string, error:string}|null}>` — `to`들의 폴더를 `mkdir({recursive:true})`, 순서대로 `copyFile(from, to, COPYFILE_EXCL)`. `EEXIST`는 `alreadyThere`에 넣고 계속. 그 밖의 오류는 `failed`에 넣고 **즉시 멈춤**. 각 파일 뒤 `onProgress`. `copied`·`alreadyThere`는 파일 이름.

- [ ] **Step 1: 실패하는 테스트 작성** (임시 폴더는 `fs.mkdtemp(os.tmpdir()+'/sel-')`)
  - `listZip`: 테스트 안에서 `/usr/bin/zip -r`로 `고객폴더/021_30D2111.jpg`, `고객폴더/.DS_Store`를 담은 zip을 만들고 → 결과에 `'고객폴더/021_30D2111.jpg'` 포함. 텍스트 파일을 `.zip` 이름으로 넘기면 `code === 'ZIP_ONLY'`로 reject.
  - `walkFiles`: `원본/X-T5/30D2111.RAF`, `원본/A7R/A7R0042.ARW`, `원본/.Trashes/x`, `원본/셀렉/old.RAF`(excludeDir) → 앞의 두 경로만.
  - `copyAll` 정상: 두 파일 복사 후 내용 같음, 원본 그대로 존재, `onProgress`가 `(1,2)`, `(2,2)`로 불림.
  - 덮어쓰지 않음: 대상에 다른 내용의 같은 이름 파일이 있으면 → `alreadyThere`에 들어가고 대상 내용이 **바뀌지 않음**.
  - 중간 실패: 두 번째 `from`이 없는 경로 → `failed.name`이 그 파일 이름, 세 번째는 복사되지 않음, 첫 번째는 복사됨. 같은 목록으로 다시 실행(두 번째를 만든 뒤) → 첫 번째는 `alreadyThere`, 나머지 복사.
- [ ] **Step 2: 실패 확인** — Run: `cd shoot-tracker && node --test desktop/test/select-fs.test.js` / Expected: FAIL
- [ ] **Step 3: 구현** — `node:fs/promises`, `node:child_process`(`execFile`, promisify), `node:path`만.
- [ ] **Step 4: 통과 확인** — Run: `cd shoot-tracker && npm test` / Expected: 모두 pass
- [ ] **Step 5: 커밋** — `git add shoot-tracker/desktop/select-fs.js shoot-tracker/desktop/test/select-fs.test.js` → `git commit -m "desktop: zip 목록·폴더 훑기·복사"`

---

### Task 3: 맥 프로그램 껍데기 (Electron)

**Files:**
- Create: `shoot-tracker/desktop/package.json`, `config.json`, `main.js`, `preload.js`, `handlers.js`, `test/handlers.test.js`, `.gitignore`(`dist/`)

**Interfaces:**
- Consumes: Task 1 `parseSelectName, selectDirFor, diskNameOf, planCopy`; Task 2 `listZip, walkFiles, listNames, copyAll`.
- Produces — `window.studioDesktop` (preload, `contextBridge`; 이 6개만):
  - `pickFolder(): Promise<string|null>` — 폴더 선택 창.
  - `pickZip(): Promise<string|null>` — `.zip` 파일 선택 창.
  - `pathForFile(file: File): string` — 끌어다 놓은 파일의 경로(`webUtils.getPathForFile`).
  - `checkFolder(path: string): Promise<{exists: boolean, disk: string|null}>`
  - `previewSelects({rawFolder: string, zipPath: string}): Promise<{token: string, selectDir: string, plan: Plan}>` — Plan은 Task 1 형식. 오류는 reject(message 한국어: `'원본 폴더를 찾을 수 없어요'`, `'zip 파일만 읽을 수 있어요'`).
  - `copySelects(token: string, onProgress: (done:number, total:number) => void): Promise<{copied:number, alreadyThere:string[], failed:{name,error}|null}>`
- `handlers.js`: `createHandlers(deps) -> {checkFolder, previewSelects, copySelects}` — `deps = {listZip, walkFiles, listNames, copyAll, stat, randomUUID}`(테스트에서 가짜 주입). 계획은 `Map<token, Plan>`에 보관(최근 5개만), `copySelects`는 보관된 계획의 `copies`만 쓴다. `previewSelects` 입력 검증: 두 경로 모두 절대 경로 문자열, `rawFolder`는 존재하는 폴더, `zipPath`는 `.zip`으로 끝남(대소문자 무시) — 아니면 reject. `duplicates`가 있으면 토큰을 저장하지 않는다(`token: null`).
- `main.js`: `isAllowedUrl(url, dashboardOrigin)`을 `handlers.js`에서 export해 사용. 대시보드 주소 = `process.env.STUDIO_DASHBOARD_URL || require('./config.json').dashboardUrl`. `will-navigate`에서 다른 origin은 `preventDefault` + `shell.openExternal`(http/https만), `setWindowOpenHandler`는 http/https면 `openExternal` 후 `deny`. preload는 `location.origin`이 대시보드 origin일 때만 `exposeInMainWorld` (origin은 `additionalArguments`로 전달).
- `package.json`: `"main": "main.js"`, scripts `start: electron .`, `dist: electron-builder --mac dmg --universal`; build: `appId: "kr.studio.shoottracker"`, `productName: "촬영 현황"`, `mac.identity: null`, files에 `test/`·`dist/` 제외.

- [ ] **Step 1: 실패하는 테스트 작성** (`desktop/test/handlers.test.js`, 가짜 deps)
  - `isAllowedUrl('https://x.vercel.app/#a', 'https://x.vercel.app')` → true; `'https://evil.com/'` → false; `'file:///etc/passwd'` → false.
  - `previewSelects({rawFolder:'원본', zipPath:'/a.zip'})`(상대 경로) → reject; `zipPath:'/a.rar'` → reject with `'zip 파일만 읽을 수 있어요'`; 없는 rawFolder → reject `'원본 폴더를 찾을 수 없어요'`.
  - 정상 미리보기 → token 문자열, `selectDir`가 `selectDirFor(rawFolder)`와 같음, `walkFiles`가 `(rawFolder, selectDir)`로 불림.
  - `copySelects('위조토큰')` → reject, `copyAll` 불리지 않음. 정상 토큰 → `copyAll`이 미리보기 plan의 copies 그대로 받음. 같은 토큰 두 번째 사용도 허용(다시 실행해서 이어 복사).
  - duplicates가 있는 미리보기 → `token === null`.
  - `checkFolder('/Volumes/SSD1/a')`, stat 실패 → `{exists:false, disk:'SSD1'}`.
- [ ] **Step 2: 실패 확인** — Run: `cd shoot-tracker && node --test desktop/test/handlers.test.js` / Expected: FAIL
- [ ] **Step 3: `handlers.js`, `main.js`, `preload.js`, `package.json`, `config.json` 구현** — `handlers.js`는 electron을 require하지 않는다. `ipcMain.handle`로 `checkFolder`·`previewSelects`·`copySelects`·`pickFolder`·`pickZip` 등록. 진행 표시는 `event.sender.send('select-progress', token, done, total)` → preload가 `onProgress`로 전달.
- [ ] **Step 4: 통과 확인** — Run: `cd shoot-tracker && npm test` / Expected: 모두 pass
- [ ] **Step 5: 설치·빌드 확인** — Run: `cd shoot-tracker/desktop && npm install && npx electron-builder --mac dmg --universal` / Expected: `dist/*.dmg` 생성. 네트워크가 막혀 실패하면 출력과 함께 보고하고 이 단계만 보류(나머지는 진행).
- [ ] **Step 6: 커밋** — `desktop/package.json`, `package-lock.json`, `config.json`, `main.js`, `preload.js`, `handlers.js`, `test/handlers.test.js`, `.gitignore`를 경로로 add → `git commit -m "desktop: Electron 껍데기와 좁은 창구"` (`dist/`, `node_modules/`는 커밋하지 않음)

---

### Task 4: 데이터베이스 (원본 폴더 경로, 결과 기록)

**Files:**
- Modify: `shoot-tracker/supabase/schema.sql`

**Interfaces:**
- Produces:
  - 열 `shoots.raw_folder text` (null 허용)
  - `set_raw_folder(p_shoot uuid, p_path text) returns void` — `_caller()`로 멤버 확인(서비스 롤도 허용), `p_path`가 null이거나 `/`로 시작하지 않으면 raise `'invalid path'`. 촬영 건 없으면 raise `'shoot not found'`. 값이 같으면 아무것도 안 함. 바꾸면 `activity_log(action='raw_folder', detail={"from": 이전값, "to": p_path})`.
  - `log_select_copy(p_shoot uuid, p_result jsonb) returns void` — `_caller()`, `jsonb_typeof(p_result) = 'object'` 아니면 raise. `activity_log(action='select_copy', detail=p_result)`. `p_result` 모양(대시보드가 보냄): `{"zip": 파일이름, "total": n, "copied": n, "missing": [...], "skipped": [...이름], "alreadyThere": [...], "failed": {"name","error"}|null}`.
  - 두 함수: `revoke ... from public, anon`, `grant execute ... to authenticated, service_role`.
  - `activity_log.action` 주석에 `raw_folder | select_copy` 추가. `undo_activity`는 바꾸지 않는다(이 두 action은 되돌림 대상 아님).

- [ ] **Step 1: PGlite 검사 스크립트 준비** — 스크래치패드(`/private/tmp/claude-501/s/204295102635/scratchpad/pglite`)에 `@electric-sql/pglite`로 schema.sql + seed.sql을 올리는 스크립트를 만든다(auth 스탠드인: `auth` 스키마, `auth.jwt()`는 `request.jwt.claims`에서, `auth.users(email, email_confirmed_at)`, 역할 anon/authenticated/service_role, `create publication supabase_realtime`). 커밋하지 않는다.
- [ ] **Step 2: 검사 작성 후 실패 확인** — 멤버로 `set_raw_folder(촬영id, '/Volumes/SSD1/2026/A/원본')` → `shoots.raw_folder` 값, `activity_log` 1행(action `raw_folder`); 같은 값 재호출 → 행 추가 없음; 비멤버 → `not allowed`; `'원본'`(상대) → `invalid path`; `log_select_copy(id, '[]'::jsonb)` → raise; 정상 object → 1행(action `select_copy`); anon 실행 → 권한 오류; authenticated가 `update shoots set raw_folder=…` 직접 → 권한 오류. Run: `node t.mjs` / Expected: 새 검사 FAIL
- [ ] **Step 3: schema.sql 수정**
- [ ] **Step 4: 통과 확인** — Run: `node t.mjs` / Expected: ALL PASS (기존 검사 포함)
- [ ] **Step 5: 커밋** — `git add shoot-tracker/supabase/schema.sql` → `git commit -m "supabase: 원본 폴더 경로와 셀렉 복사 기록"`

---

### Task 5: 대시보드 — 맥 기능

**Files:**
- Modify: `shoot-tracker/dashboard/index.html`

**Interfaces:**
- Consumes: Task 3 `window.studioDesktop`의 6개 함수, Task 4 RPC `set_raw_folder(p_shoot, p_path)`, `log_select_copy(p_shoot, p_result)`, 열 `shoots.raw_folder`.

- [ ] **Step 1: 로그인** — `const desktop = window.studioDesktop || null;`. `desktop`이 있으면 `Login`은 구글 버튼과 링크 문구 대신: 이메일 입력 → `signInWithOtp({email})` → 안내 `'메일로 받은 6자리 코드를 입력하세요'` → 코드 입력(`inputMode="numeric"`, label 있음) → `sb.auth.verifyOtp({ email, token, type: 'email' })`. 오류는 기존처럼 `notify`. `desktop`이 없으면 지금 화면 그대로.
- [ ] **Step 2: 카드 상세 '원본 사진' 섹션** (`desktop`이 있을 때만, '확인 항목' 아래)
  - 원본 폴더: `shoot.raw_folder` 표시. 없으면 `'원본 폴더가 아직 없어요'` + [원본 폴더 지정]. 있으면 `checkFolder` 결과가 `exists:false`일 때 `disk`가 있으면 `외장 디스크 '${disk}'를 연결해 주세요`, 없으면(내부 디스크 경로) `'이 맥에는 없는 폴더예요. 다른 맥의 내부 디스크에 있을 수 있어요'` + [다시 확인] + [다른 폴더 지정]. 지정은 `pickFolder()` → null 아니면 `run(sb.rpc('set_raw_folder', {p_shoot, p_path}))`. 자동으로 경로를 바꾸는 코드 없음.
  - 셀렉 모으기(폴더가 있고 연결됐을 때만): 끌어다 놓기 영역(`onDrop` → `desktop.pathForFile(file)`, 키보드 사용자를 위해 [zip 파일 선택] 버튼 → `pickZip()`) → `previewSelects` → 미리보기: `복사 예정 N개 (사진 total장)`, `원본에서 못 찾음 n장: …`, `건너뜀 n개: …`, `이미 셀렉 폴더에 있음 n개`, 중복이 있으면 `이름이 겹치는 원본이 있어요: base (경로들)`과 [복사] 비활성.
  - [복사] → `copySelects(token, (d,t)=>…)` 진행 표시 `복사 중 d / t` → 끝나면 결과 문구(`n개 복사했어요`, failed면 `'${name}'에서 멈췄어요: ${error} — 다시 실행하면 이어서 복사해요`) → `run(sb.rpc('log_select_copy', {p_shoot, p_result}))`(Task 4 모양, `zip`은 파일 이름만).
- [ ] **Step 3: 기록 문구** — `describe()`에 `raw_folder` → `원본 폴더 지정: ${d.to}`, `select_copy` → `셀렉 원본 ${d.copied}개 복사` + missing이 있으면 ` · 못 찾음 ${d.missing.length}장(${앞 5개 이름}…)` + failed면 ` · 중간에 멈춤`. 휴대폰에서도 보인다.
- [ ] **Step 4: 문법 확인** — 스크래치패드에서 `@babel/standalone`으로 index.html의 `text/babel` 스크립트를 변환. Run: `node chk.js` / Expected: `OK transformed`. 그리고 `cd shoot-tracker && npm test` / Expected: 모두 pass.
- [ ] **Step 5: 커밋** — `git add shoot-tracker/dashboard/index.html` → `git commit -m "dashboard: 맥 프로그램 기능(코드 로그인, 셀렉 원본 모으기)"`

---

### Task 6: README

**Files:**
- Modify: `shoot-tracker/README.md`

- [ ] **Step 1: '맥 프로그램' 장 추가** (기존 번호 체계에 맞춰, 쉬운 한국어, 번호 단계)
  - 준비: 대시보드 배포 주소를 `desktop/config.json`의 `dashboardUrl`에 넣는다.
  - Supabase → Authentication → Email Templates → Magic Link 양식에 `{{ .Token }}`(6자리 코드)을 넣는다. 예시 문구 한 줄.
  - 빌드: `cd shoot-tracker/desktop && npm install && npm run dist` → `dist/` 의 dmg.
  - 설치: dmg 열기 → 응용 프로그램으로 끌기 → 처음 열 때 경고가 나오면 **시스템 설정 → 개인정보 보호 및 보안 → '그래도 열기'**. 업데이트(파일 기능 변경 시)는 새 dmg로 다시 설치, 화면 변경은 자동 반영.
  - 사용법: 카드 → 원본 폴더 지정(카메라 폴더들이 든 상위 폴더) → zip 끌어다 놓기 → 미리보기 확인 → 복사. 결과는 원본 폴더 옆 `셀렉` 폴더, 원본은 그대로.
  - 이름 규칙: 셀렉본은 `숫자3자리_원본이름.jpg`. 외장 디스크 이름을 바꾸면 원본 폴더를 다시 지정.
  - 개발용: `STUDIO_DASHBOARD_URL=http://localhost:… npm start`.
  - 루트 `npm test`가 desktop 테스트를 포함한다는 줄을 '개발자용'에 추가.
- [ ] **Step 2: 확인** — README에 나온 파일·명령·설정 이름이 코드와 같은지 대조(`desktop/package.json` scripts, `config.json` 키, 환경 변수 이름).
- [ ] **Step 3: 커밋** — `git add shoot-tracker/README.md` → `git commit -m "README: 맥 프로그램 설치와 사용법"`

---

## 실제 환경 점검 (사용자 계정·장비가 필요, 구현 후 사용자와 함께)
- 맥 프로그램으로 대시보드 열기, 6자리 코드 로그인, 휴대폰 웹에서는 맥 기능이 안 보이는지.
- 실제 외장 디스크와 실제 고객 zip으로 미리보기·복사, 디스크를 뺀 상태의 안내 문구.
- 서명 없는 dmg 설치 경고 넘기기.
