const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
Object.assign(globalThis, require('../rules.js'), require('../claude.js'), require('../decide.js'), require('../db.js'), require('../main.js'));

let db, reqs, props, calEvents, gmailThreads, failRpcFor;
const D = (s) => new Date(s);

// 최소한의 PostgREST 흉내: select(eq/in/is.null 필터), upsert, insert, rpc
function fakeFetch(url, opts) {
  const u = new URL(url);
  const body = opts.payload ? JSON.parse(opts.payload) : null;
  const name = u.pathname.replace('/rest/v1/', '');
  reqs.push({ urlLen: url.length, method: opts.method, path: name, search: decodeURIComponent(u.search), body });
  const reply = (code, data) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(data) });
  if (name.startsWith('rpc/')) {
    if (failRpcFor && body.p_message === failRpcFor && name === 'rpc/set_stage') return reply(500, { message: 'boom' });
    db.rpc.push({ name: name.slice(4), ...body });
    if (name === 'rpc/add_review') {
      if (!db.review_queue.some((r) => r.gmail_message_id === body.p_message && r.kind === body.p_kind)) {
        db.review_queue.push({ gmail_message_id: body.p_message, shoot_id: body.p_shoot, kind: body.p_kind, reason: body.p_reason, candidate_shoot_ids: body.p_candidates, resolved_at: null });
      }
      return reply(200, null);
    }
    if (name === 'rpc/set_stage') { const s = db.shoots.find((x) => x.id === body.p_shoot); s.stage = body.p_to; }
    if (name === 'rpc/link_thread') db.threads.push({ gmail_thread_id: body.p_thread, shoot_id: body.p_shoot });
    return reply(200, null);
  }
  const table = db[name];
  if (opts.method === 'get') {
    let rows = table;
    for (const [k, v] of u.searchParams) {
      if (v.startsWith('eq.')) rows = rows.filter((r) => String(r[k]) === v.slice(3));
      else if (v.startsWith('in.(')) rows = rows.filter((r) => v.slice(4, -1).split(',').includes(r[k]));
      else if (v === 'not.is.null') rows = rows.filter((r) => r[k] != null);
      else if (v === 'is.null') rows = rows.filter((r) => r[k] == null);
    }
    return reply(200, rows);
  }
  const key = u.searchParams.get('on_conflict');
  const out = body.map((row) => {
    const ignore = /ignore-duplicates/.test(opts.headers.Prefer || '');
    let ex = key ? table.find((r) => r[key] === row[key]) : (ignore && name === 'review_queue' ? table.find((r) => r.gmail_message_id === row.gmail_message_id && r.kind === row.kind) : null);
    if (ex && ignore) return null;
    if (ex) Object.assign(ex, row);
    else { ex = { ...(name === 'shoots' ? { id: 'shoot-' + (table.length + 1), stage: '촬영 대기' } : {}), ...row }; table.push(ex); }
    return ex;
  });
  return reply(201, out.filter(Boolean));
}

const calEv = (id, desc, s, e) => ({ getId: () => id, getTitle: () => 'T', getDescription: () => desc, getStartTime: () => D(s), getEndTime: () => D(e) });
const gmsg = (id, subject, date, from = 'me@co.com', draft = false) => ({
  getId: () => id, isDraft: () => draft, getFrom: () => from, getTo: () => 'c@x.com, d@x.com', getCc: () => '', getSubject: () => subject,
  getPlainBody: () => 'body', getAttachments: () => [], getDate: () => D(date), getThread: () => ({ getId: () => 'th1' }),
});

beforeEach(() => {
  db = { shoots: [], shoot_events: [], threads: [], messages: [], review_queue: [], settings: [], rpc: [] };
  reqs = []; failRpcFor = null; calEvents = []; gmailThreads = [];
  const store = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_KEY: 'k', SHOOT_CALENDAR_ID: 'cal', GMAIL_LAST_SYNC: String(Math.floor(D('2026-12-01') / 1000)) };
  props = store;
  globalThis.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => store[k] ?? null, setProperty: (k, v) => { store[k] = v; } }) };
  globalThis.UrlFetchApp = { fetch: fakeFetch };
  globalThis.CalendarApp = { getCalendarById: () => ({ getEvents: () => calEvents }) };
  globalThis.GmailApp = {
    getAliases: () => [],
    // after:/before:(초) 구간에 메시지가 하나라도 있는 스레드를 최신순으로, start/max로 잘라 돌려준다.
    search: (q, st, n) => {
      const a = Number(/after:(\d+)/.exec(q)[1]) * 1000, b = Number(/before:(\d+)/.exec(q)[1]) * 1000;
      const hit = gmailThreads.filter((t) => t.getMessages().some((m) => m.getDate() >= a && m.getDate() < b));
      return hit.sort((x, y) => y.getMessages()[0].getDate() - x.getMessages()[0].getDate()).slice(st, st + n);
    },
  };
  globalThis.Session = { getEffectiveUser: () => ({ getEmail: () => 'me@co.com' }) };
  globalThis.summarize = () => ({ summary: 's', todo: 't' });
});

test('tagged event → shoot upsert (no stage) + calendar set_stage; vanished event → 취소', () => {
  calEvents = [calEv('e1', '#룩북<br>c@x.com', '2026-12-10T01:00:00Z', '2026-12-10T05:00:00Z')];
  syncCalendar(D('2026-12-11T00:00:00Z'));
  const up = reqs.find((r) => r.method === 'post' && r.path.startsWith('shoots'));
  assert.equal(up.body[0].group_key, 'tag:룩북'); assert.deepEqual(up.body[0].client_emails, ['c@x.com']);
  assert.equal('stage' in up.body[0], false);
  assert.equal(db.rpc.length, 1);
  assert.equal(db.rpc[0].p_to, '셀렉본 발송 대기'); assert.equal(db.rpc[0].p_actor, 'auto'); assert.equal(db.rpc[0].p_reason, '캘린더');
  calEvents = [];
  syncCalendar(D('2026-12-12T00:00:00Z'));
  assert.equal(db.shoot_events[0].cancelled, true);
  assert.equal(db.rpc.at(-1).p_to, '취소');
  assert.equal(db.shoots.length, 1);
});

function setupKnownThread() {
  db.shoots.push({ id: 's1', stage: '셀렉본 발송 대기', client_emails: ['c@x.com'], title: 'T', tag: null });
  db.threads.push({ gmail_thread_id: 'th1', shoot_id: 's1' });
  gmailThreads = [{ getMessages: () => [gmsg('m1', '[mgkim - 셀렉본] 안내', '2026-12-05T00:00:00Z')] }];
}

test('outgoing 셀렉본 mail on known thread → messages insert then set_stage auto; rerun is a no-op', () => {
  setupKnownThread();
  syncGmail(D('2026-12-06T00:00:00Z'));
  const kinds = reqs.map((r) => (r.path.startsWith('rpc/') ? r.path : r.method + ' ' + r.path.split('?')[0]));
  assert.ok(kinds.indexOf('post messages') < kinds.indexOf('rpc/set_stage'));
  const rpc = db.rpc.find((r) => r.name === 'set_stage');
  assert.equal(rpc.p_actor, 'auto'); assert.equal(rpc.p_message, 'm1'); assert.equal(rpc.p_to, '고객 셀렉본 수신 대기');
  assert.equal(db.messages[0].direction, 'out'); assert.equal(db.messages[0].summary, 's');
  const before = reqs.length; const n = db.rpc.length;
  syncGmail(D('2026-12-06T00:10:00Z'));
  assert.equal(db.rpc.length, n); assert.equal(db.messages.length, 1);
  assert.equal(reqs.slice(before).filter((r) => r.method === 'post').length, 0);
});

test('failure on one message holds GMAIL_LAST_SYNC before it, others still processed, retry works', () => {
  setupKnownThread();
  gmailThreads = [{ getMessages: () => [gmsg('m1', '[mgkim - 셀렉본] a', '2026-12-05T00:00:00Z'), gmsg('m2', '[mgkim - 완성본] b', '2026-12-05T00:30:00Z')] }];
  failRpcFor = 'm1';
  syncGmail(D('2026-12-06T00:00:00Z'));
  assert.ok(Number(props.GMAIL_LAST_SYNC) < D('2026-12-05T00:00:00Z') / 1000);
  assert.ok(db.messages.find((m) => m.gmail_message_id === 'm2').decision_reason);
  assert.equal(db.messages.find((m) => m.gmail_message_id === 'm1').decision_reason, undefined);
  failRpcFor = null;
  syncGmail(D('2026-12-06T00:10:00Z'));
  assert.ok(db.messages.find((m) => m.gmail_message_id === 'm1').decision_reason);
});

// ---- 리뷰 후 추가 ----
const stubThreads = (n, t0 = '2026-12-02T00:00:00Z') => Array.from({ length: n }, (_, i) =>
  ({ getMessages: () => [gmsg('x' + String(i).padStart(4, '0'), 'hi', new Date(D(t0).getTime() + i * 20000).toISOString())] }));

test('옛 일정(조회 기간 밖)은 사라진 것으로 보지 않아 완성본 건이 취소되지 않는다', () => {
  db.shoots.push({ id: 's1', group_key: 'tag:old', tag: 'old', stage: '완성본 발송', client_emails: ['c@x.com'], title: 'T' });
  db.shoot_events.push({ calendar_event_id: 'old1', shoot_id: 's1', start_at: '2025-01-01T00:00:00Z', end_at: '2025-01-01T03:00:00Z', cancelled: false });
  syncCalendar(D('2026-12-12T00:00:00Z'));
  assert.equal(db.rpc.length, 0); assert.equal(db.shoot_events[0].cancelled, false);
});

test('메일 ID 조회는 40개씩 나눠 URL이 2000자를 넘지 않는다', () => {
  db.shoots.push({ id: 's1', stage: '셀렉본 발송 대기', client_emails: [], title: 'T', tag: null });
  db.threads.push({ gmail_thread_id: 'th1', shoot_id: 's1' });
  gmailThreads = stubThreads(130);
  syncGmail(D('2026-12-10T00:00:00Z'));
  const gets = reqs.filter((r) => r.method === 'get' && r.path === 'messages');
  assert.ok(gets.length >= 4); assert.ok(reqs.every((r) => r.urlLen < 2000));
});

test('재시도해도 decideMessage는 한 번, 연결은 한 번, 3번 실패하면 확인 필요로 넘기고 SYNC가 지나간다', () => {
  db.shoots.push({ id: 's1', stage: '셀렉본 발송 대기', client_emails: [], title: 'T', tag: null });
  gmailThreads = [{ getMessages: () => [gmsg('m1', 'hi', '2026-12-05T00:00:00Z')] }];
  let calls = 0;
  globalThis.decideMessage = () => { calls++; return { shootId: 's1', linkThread: true, toStage: '고객 셀렉본 수신 대기', review: null, ignore: false, reason: 'x' }; };
  failRpcFor = 'm1';
  for (let i = 0; i < 3; i++) syncGmail(D('2026-12-06T00:0' + i + ':00Z'));
  globalThis.decideMessage = require('../decide.js').decideMessage;
  assert.equal(calls, 1);
  assert.equal(db.rpc.filter((r) => r.name === 'link_thread').length, 1);
  const m = db.messages[0];
  assert.equal(m.attempts, 3); assert.match(m.decision_reason, /처리 실패 3회/);
  assert.equal(db.review_queue.length, 1); assert.equal(db.review_queue[0].kind, 'claude_error');
  assert.ok(Number(props.GMAIL_LAST_SYNC) >= D('2026-12-05T00:00:00Z') / 1000);
});

test('시간 구간으로 오래된 것부터 처리: 구간이 잘리면 반으로 줄이고, 모든 메일이 정확히 한 번 처리되며 SYNC가 미처리 메일을 건너뛰지 않는다', () => {
  db.shoots.push({ id: 's1', stage: '셀렉본 발송 대기', client_emails: [], title: 'T', tag: null });
  db.threads.push({ gmail_thread_id: 'th1', shoot_id: 's1' });
  const base = D('2026-12-02T00:00:00Z').getTime();
  const mk = (id, ms) => ({ getMessages: () => [gmsg(id, 'hi', new Date(base + ms).toISOString())] });
  gmailThreads = [];
  for (let i = 0; i < 700; i++) gmailThreads.push(mk('a' + i, i * 5000));            // 첫 1시간에 700개: 구간이 5페이지(500)를 넘어 잘림
  for (let j = 0; j < 100; j++) gmailThreads.push(mk('b' + j, 3600000 + j * 60000)); // 이후 구간
  props.GMAIL_LAST_SYNC = String(base / 1000 + 600);
  const seen = {};
  globalThis.summarize = (m) => { seen[m.id] = (seen[m.id] || 0) + 1; return { summary: 's', todo: 't' }; };
  const all = gmailThreads.map((t) => t.getMessages()[0]);
  for (let run = 0; run < 40; run++) {
    syncGmail(D('2026-12-02T04:00:00Z'));
    const floor = (Number(props.GMAIL_LAST_SYNC) - 600) * 1000; // 다음 실행이 다시 보는 가장 이른 시각
    const done = new Set(db.messages.filter((m) => m.decision_reason).map((m) => m.gmail_message_id));
    for (const m of all) if (!done.has(m.getId())) assert.ok(m.getDate() >= floor, 'SYNC skipped ' + m.getId());
    if (done.size === 800) break;
  }
  syncGmail(D('2026-12-02T04:00:00Z')); // 예산이 딱 맞게 끝난 경우를 위해 한 번 더
  assert.equal(db.messages.filter((m) => m.decision_reason).length, 800);
  assert.ok(Object.values(seen).every((c) => c === 1) && Object.keys(seen).length === 800);
  assert.ok(Number(props.GMAIL_LAST_SYNC) >= D('2026-12-02T03:59:00Z') / 1000);
  assert.ok(db.rpc.length === 0 || db.rpc.every((r) => r.name !== 'link_thread')); // 이미 연결된 스레드
});

test('add_review RPC: 같은 (메일, 종류)는 한 건만 쌓인다', () => {
  setupKnownThread();
  db.shoots.push({ id: 's2', stage: '촬영 대기', client_emails: [], title: 'T2', tag: null });
  globalThis.decideMessage = () => ({ shootId: 's1', linkThread: false, toStage: null, ignore: false, reason: 'x', review: { kind: 'stage', candidateShootIds: ['s1'], proposedStage: '리터칭 진행 중', reason: 'r' } });
  failRpcFor = 'zzz';
  syncGmail(D('2026-12-06T00:00:00Z'));
  db.messages[0].decision_reason = null; // 강제로 다시 처리
  props.GMAIL_LAST_SYNC = String(D('2026-12-04T00:00:00Z') / 1000);
  syncGmail(D('2026-12-06T00:10:00Z'));
  globalThis.decideMessage = require('../decide.js').decideMessage;
  assert.equal(db.rpc.filter((r) => r.name === 'add_review').length, 2);
  assert.equal(db.review_queue.length, 1);
});

test('동기화 시작 시각(-600초) 이전의 옛 메일은 처리하지 않는다', () => {
  setupKnownThread();
  gmailThreads = [{ getMessages: () => [gmsg('old', '[mgkim - 셀렉본] 옛 메일', '2026-11-01T00:00:00Z')] }];
  syncGmail(D('2026-12-06T00:00:00Z'));
  assert.equal(db.messages.length, 0); assert.equal(db.rpc.length, 0);
});

// ---- 브랜치 전체 리뷰 후 수정 ----
test('임시보관(draft) 메일은 기록하지도 처리하지도 않는다', () => {
  setupKnownThread();
  gmailThreads = [{ getMessages: () => [gmsg('d1', '[mgkim - 셀렉본] 작성 중', '2026-12-05T00:00:00Z', 'me@co.com', true)] }];
  syncGmail(D('2026-12-06T00:00:00Z'));
  assert.equal(db.messages.length, 0); assert.equal(db.rpc.length, 0);
  assert.equal(db.shoots[0].stage, '셀렉본 발송 대기');
});

test('캘린더 동기화는 resolve_review가 배운 고객 주소를 지우지 않고 합친다(소문자, 중복 제거)', () => {
  db.shoots.push({ id: 's1', group_key: 'tag:룩북', tag: '룩북', stage: '촬영 대기', client_emails: ['learned@y.com', 'c@x.com'], title: 'T' });
  calEvents = [calEv('e1', '#룩북<br>C@X.com', '2026-12-20T01:00:00Z', '2026-12-20T05:00:00Z')];
  syncCalendar(D('2026-12-11T00:00:00Z'));
  const up = reqs.find((r) => r.method === 'post' && r.path.startsWith('shoots'));
  assert.deepEqual(up.body[0].client_emails, ['learned@y.com', 'c@x.com']);
  assert.equal(up.body[0].missing_email, false);
  // 캘린더에 주소가 없어도 배운 주소가 있으면 missing_email이 아니다
  db.shoots[0].client_emails = ['learned@y.com'];
  calEvents = [calEv('e1', '#룩북', '2026-12-20T01:00:00Z', '2026-12-20T05:00:00Z')];
  reqs = [];
  syncCalendar(D('2026-12-11T00:00:00Z'));
  const up2 = reqs.find((r) => r.method === 'post' && r.path.startsWith('shoots'));
  assert.deepEqual(up2.body[0].client_emails, ['learned@y.com']); assert.equal(up2.body[0].missing_email, false);
});

test('태그를 붙여 일정이 옮겨가 비게 된 event: 촬영 건은 취소된다', () => {
  calEvents = [calEv('A', 'c@x.com', '2026-12-20T01:00:00Z', '2026-12-20T05:00:00Z')];
  syncCalendar(D('2026-12-11T00:00:00Z'));
  assert.equal(db.shoots.length, 1); assert.equal(db.shoots[0].group_key, 'event:A');
  calEvents = [calEv('A', '#x c@x.com', '2026-12-20T01:00:00Z', '2026-12-20T05:00:00Z'),
               calEv('B', '#x', '2026-12-21T01:00:00Z', '2026-12-21T05:00:00Z')];
  syncCalendar(D('2026-12-11T00:00:00Z'));
  const tagShoot = db.shoots.find((x) => x.group_key === 'tag:x');
  assert.ok(db.shoot_events.every((e) => e.shoot_id === tagShoot.id));
  const old = db.shoots.find((x) => x.group_key === 'event:A');
  assert.equal(old.stage, '취소');
  const rpc = db.rpc.find((r) => r.name === 'set_stage' && r.p_shoot === old.id);
  assert.equal(rpc.p_actor, 'auto'); assert.equal(rpc.p_reason, '일정이 다른 촬영 건으로 옮겨짐');
  // 다시 돌려도 더 부르지 않는다
  const n = db.rpc.length;
  syncCalendar(D('2026-12-11T00:00:00Z'));
  assert.equal(db.rpc.length, n);
});

test('연결을 되돌린 스레드(미해결 which_shoot)에 새 메일이 오면 자동 연결하지 않고 같은 후보로 확인 필요', () => {
  db.shoots.push({ id: 's1', stage: '고객 셀렉본 수신 대기', client_emails: ['c@x.com'], title: 'T', tag: null });
  db.messages.push({ gmail_message_id: 'm0', gmail_thread_id: 'th1', direction: 'in', decision_reason: 'x' });
  db.review_queue.push({ gmail_message_id: 'm0', kind: 'which_shoot', candidate_shoot_ids: ['s1'], resolved_at: null, reason: '연결 되돌림' });
  gmailThreads = [{ getMessages: () => [gmsg('m1', 'Re: 사진', '2026-12-05T00:00:00Z', 'c@x.com')] }];
  let calls = 0;
  globalThis.decideMessage = () => { calls++; throw new Error('should not decide'); };
  syncGmail(D('2026-12-06T00:00:00Z'));
  globalThis.decideMessage = require('../decide.js').decideMessage;
  assert.equal(calls, 0);
  assert.equal(db.rpc.filter((r) => r.name === 'link_thread' || r.name === 'set_stage').length, 0);
  const rv = db.review_queue.find((r) => r.gmail_message_id === 'm1');
  assert.equal(rv.kind, 'which_shoot'); assert.deepEqual(rv.candidate_shoot_ids, ['s1']);
  assert.ok(db.messages.find((m) => m.gmail_message_id === 'm1').decision_reason);
  // 확인 항목이 해결되면 다시 평소대로 판단한다
  db.review_queue.forEach((r) => { r.resolved_at = '2026-12-06'; });
  gmailThreads = [{ getMessages: () => [gmsg('m2', 'Re: 사진', '2026-12-06T00:05:00Z', 'c@x.com')] }];
  syncGmail(D('2026-12-06T00:10:00Z'));
  assert.equal(db.rpc.filter((r) => r.name === 'link_thread').length, 1);
});

test('Gmail after:가 경계 초를 빼더라도(엄격한 >) 구간 시작 초의 메일을 놓치지 않는다', () => {
  setupKnownThread();
  const floorSec = Number(props.GMAIL_LAST_SYNC) - 600;
  gmailThreads = [{ getMessages: () => [gmsg('edge', '[mgkim - 셀렉본] 경계', new Date(floorSec * 1000).toISOString())] }];
  const loose = GmailApp.search;
  GmailApp.search = (q, st, n) => {
    const a = Number(/after:(\d+)/.exec(q)[1]) * 1000, b = Number(/before:(\d+)/.exec(q)[1]) * 1000;
    return gmailThreads.filter((t) => t.getMessages().some((m) => m.getDate() > a && m.getDate() < b)).slice(st, st + n);
  };
  syncGmail(D('2026-12-01T01:00:00Z'));
  GmailApp.search = loose;
  assert.ok(db.messages.find((m) => m.gmail_message_id === 'edge' && m.decision_reason));
});
