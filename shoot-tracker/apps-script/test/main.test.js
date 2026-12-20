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
const gmsg = (id, subject, date, from = 'me@co.com') => ({
  getId: () => id, getFrom: () => from, getTo: () => 'c@x.com, d@x.com', getCc: () => '', getSubject: () => subject,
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
  globalThis.GmailApp = { search: () => gmailThreads, getAliases: () => [] };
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
  gmailThreads = [{ getMessages: () => [gmsg('m1', '[mgkim - 셀렉본] a', '2026-12-05T00:00:00Z'), gmsg('m2', '[mgkim - 완성본] b', '2026-12-05T01:00:00Z')] }];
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
  ({ getMessages: () => [gmsg('x' + String(i).padStart(4, '0'), 'hi', new Date(D(t0).getTime() + i * 60000).toISOString())] }));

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

test('검색은 100개씩 페이지로 읽고, 5페이지에서 잘리면 SYNC를 가장 오래된 메일 앞에 둔다', () => {
  const starts = [];
  const all = stubThreads(520).reverse(); // 최신순
  globalThis.GmailApp.search = (q, st, n) => { starts.push(st); return all.slice(st, st + n); };
  db.shoots.push({ id: 's1', stage: '셀렉본 발송 대기', client_emails: [], title: 'T', tag: null });
  db.threads.push({ gmail_thread_id: 'th1', shoot_id: 's1' });
  syncGmail(D('2026-12-10T00:00:00Z'));
  assert.deepEqual(starts, [0, 100, 200, 300, 400]);
  // 보인 것 중 가장 오래된 메일은 인덱스 20번(2026-12-02 00:20)
  assert.ok(Number(props.GMAIL_LAST_SYNC) < D('2026-12-02T00:20:00Z') / 1000);
  starts.length = 0; all.splice(0, 270); // 250개: 3페이지
  syncGmail(D('2026-12-10T00:00:00Z'));
  assert.deepEqual(starts, [0, 100, 200]);
});

test('동기화 시작 시각(-600초) 이전의 옛 메일은 처리하지 않는다', () => {
  setupKnownThread();
  gmailThreads = [{ getMessages: () => [gmsg('old', '[mgkim - 셀렉본] 옛 메일', '2026-11-01T00:00:00Z')] }];
  syncGmail(D('2026-12-06T00:00:00Z'));
  assert.equal(db.messages.length, 0); assert.equal(db.rpc.length, 0);
});
