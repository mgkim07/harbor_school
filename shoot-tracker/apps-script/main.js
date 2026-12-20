// 트리거 진입점. 순수 판단은 rules.js·decide.js, 외부 호출은 db.js·claude.js.
const SYNC_PAST_DAYS = 180;
const SYNC_FUTURE_DAYS = 365;
const GMAIL_BATCH = 50;
const MAX_PAGES = 5;

function props_() { return PropertiesService.getScriptProperties(); }

function stripHtml_(s) {
  return String(s || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}

function toCalEvent_(e) {
  return { id: e.getId(), title: e.getTitle(), description: stripHtml_(e.getDescription()), start: e.getStartTime(), end: e.getEndTime(), cancelled: false };
}

function camelShoot_(r) {
  return { id: r.id, title: r.title, tag: r.tag, stage: r.stage, clientEmails: r.client_emails || [],
    firstStart: r.first_start ? new Date(r.first_start) : null, lastEnd: r.last_end ? new Date(r.last_end) : null };
}

function syncCalendar(now) {
  now = now || new Date();
  const day = 86400000;
  const winStart = new Date(now - SYNC_PAST_DAYS * day);
  const winEnd = new Date(+now + SYNC_FUTURE_DAYS * day);
  const cal = CalendarApp.getCalendarById(props_().getProperty('SHOOT_CALENDAR_ID'));
  const events = cal.getEvents(winStart, winEnd).map(toCalEvent_);
  const liveIds = new Set(events.map((e) => e.id));
  const shootRows = dbSelect('shoots', 'select=*');
  const byKey = new Map(shootRows.map((r) => [r.group_key, r]));
  const dbEvents = dbSelect('shoot_events', 'select=*');
  // 조회 기간 밖의 옛 일정은 "사라진 것"이 아니다. 기간 안에 있었는데 안 보일 때만 사라진 것으로 본다.
  const isGone = (x) => !liveIds.has(x.calendar_event_id) && x.start_at && new Date(x.start_at) >= winStart && new Date(x.start_at) <= winEnd;
  const groups = groupEvents(events);
  const seenKeys = new Set(groups.map((g) => g.key));
  // 일정이 전부 사라진 촬영 건은 취소된 일정만 가진 그룹으로 만든다(건은 지우지 않는다).
  for (const r of shootRows) {
    if (seenKeys.has(r.group_key)) continue;
    const mine = dbEvents.filter((x) => x.shoot_id === r.id);
    if (!mine.length || !mine.every(isGone)) continue;
    groups.push({ key: r.group_key, tag: r.tag, title: r.title, emails: r.client_emails || [], events: [] });
  }

  for (const g of groups) {
    try {
      const row = byKey.get(g.key);
      const gone = row ? dbEvents.filter((x) => x.shoot_id === row.id && isGone(x)) : [];
      const goneEvents = gone.map((x) => ({ id: x.calendar_event_id, title: '', description: '', start: new Date(x.start_at), end: new Date(x.end_at), cancelled: true }));
      const group = { ...g, events: [...g.events, ...goneEvents] };
      const upd = calendarUpdate(row ? camelShoot_(row) : { stage: '촬영 대기' }, group, now);
      let id = row && row.id;
      if (g.events.length) {
        const span = g.events;
        const out = dbUpsert('shoots', [{
          group_key: g.key, tag: g.tag, title: g.title, client_emails: g.emails,
          first_start: new Date(Math.min(...span.map((e) => e.start))).toISOString(),
          last_end: new Date(Math.max(...span.map((e) => e.end))).toISOString(),
          has_extra_event: upd.hasExtraEvent, missing_email: upd.missingEmail, // stage는 set_stage로만 바꾼다
        }], 'group_key');
        id = out[0].id;
      }
      const evRows = group.events.map((e) => ({ calendar_event_id: e.id, shoot_id: id, start_at: e.start.toISOString(), end_at: e.end.toISOString(), cancelled: !!e.cancelled }));
      if (evRows.length) dbUpsert('shoot_events', evRows, 'calendar_event_id');
      if (upd.stage) dbRpc('set_stage', { p_shoot: id, p_to: upd.stage, p_actor: 'auto', p_reason: '캘린더', p_message: null });
    } catch (e) {
      console.error('calendar group ' + g.key + ': ' + e.message);
    }
  }
}

function toMsg_(m, me) {
  const raw = m.getFrom();
  const from = (raw.match(/<([^>]+)>/) || [null, raw])[1].trim().toLowerCase();
  const split = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
  return {
    id: m.getId(), threadId: m.getThread().getId(), direction: me.has(from) ? 'out' : 'in', from: m.getFrom(),
    to: [...split(m.getTo()), ...split(m.getCc())], subject: m.getSubject(),
    bodyPreview: m.getPlainBody().slice(0, 2000), attachmentNames: m.getAttachments().map((a) => a.getName()), date: m.getDate(),
  };
}

// ids를 40개씩 나눠 조회한다(URL 길이 제한).
function selectByIds_(table, select, col, ids) {
  let out = [];
  for (let i = 0; i < ids.length; i += 40) {
    out = out.concat(dbSelect(table, 'select=' + select + '&' + col + '=in.(' + ids.slice(i, i + 40).join(',') + ')'));
  }
  return out;
}

const MAX_ATTEMPTS = 3;

// prev: messages에 이미 있는 행(decision, attempts). 결정은 한 번만 하고 저장해 둔다.
function processMessage_(msg, threshold, prev) {
  const base = { gmail_message_id: msg.id, gmail_thread_id: msg.threadId, direction: msg.direction };
  dbUpsert('messages', [{ ...base, from_addr: msg.from, subject: msg.subject, sent_at: msg.date.toISOString() }], 'gmail_message_id');
  let d = prev && prev.decision;
  if (!d) {
    const t0 = dbSelect('threads', 'select=shoot_id&gmail_thread_id=eq.' + encodeURIComponent(msg.threadId));
    const active = dbSelect('shoots', 'select=*').filter((r) => r.stage !== '완성본 발송' && r.stage !== '취소').map(camelShoot_);
    d = decideMessage(msg, { threadShootId: t0.length ? t0[0].shoot_id : null, activeShoots: active, threshold, ask: askClaude });
    dbUpsert('messages', [{ ...base, decision: d }], 'gmail_message_id');
  }
  if (d.linkThread && d.shootId) {
    const t = dbSelect('threads', 'select=shoot_id&gmail_thread_id=eq.' + encodeURIComponent(msg.threadId));
    if (!(t.length && t[0].shoot_id === d.shootId)) dbRpc('link_thread', { p_thread: msg.threadId, p_shoot: d.shootId, p_actor: 'auto', p_message: msg.id });
  }
  if (d.toStage && d.shootId) dbRpc('set_stage', { p_shoot: d.shootId, p_to: d.toStage, p_actor: 'auto', p_reason: d.reason, p_message: msg.id });
  if (d.review) {
    dbInsertIgnore('review_queue', [{ gmail_message_id: msg.id, shoot_id: d.shootId, kind: d.review.kind,
      candidate_shoot_ids: d.review.candidateShootIds, proposed_stage: d.review.proposedStage, reason: d.review.reason }]);
  }
  let s = { summary: null, todo: null };
  if (d.shootId && !d.summaryDone) {
    try { s = summarize(msg); } catch (e) { console.error('summarize ' + msg.id + ': ' + e.message); }
    // 요약은 성공·실패와 관계없이 한 번만 시도한다.
    dbUpsert('messages', [{ ...base, summary: s.summary, todo: s.todo, decision: { ...d, summaryDone: true } }], 'gmail_message_id');
  }
  // 마지막에 decision_reason을 채운다: 이 값이 있어야 "처리 완료"로 보고 다시 읽지 않는다.
  const row = { ...base, decision_reason: d.reason || '처리 완료' };
  if (d.shootId) row.shoot_id = d.shootId;
  dbUpsert('messages', [row], 'gmail_message_id');
}

// 실패 기록. 3번째 실패면 사람이 볼 수 있게 확인 필요로 넘기고 완료 처리한다. true면 완료 처리됨.
function recordFailure_(msg, prev, err) {
  const attempts = ((prev && prev.attempts) || 0) + 1;
  const base = { gmail_message_id: msg.id, gmail_thread_id: msg.threadId, direction: msg.direction, attempts };
  if (attempts < MAX_ATTEMPTS) { dbUpsert('messages', [base], 'gmail_message_id'); return false; }
  dbInsertIgnore('review_queue', [{ gmail_message_id: msg.id, kind: 'claude_error', candidate_shoot_ids: [], reason: '처리 실패 3회: ' + err.message }]);
  dbUpsert('messages', [{ ...base, decision_reason: '처리 실패 3회: ' + err.message }], 'gmail_message_id');
  return true;
}

function syncGmail(now) {
  now = now || new Date();
  const p = props_();
  const last = Number(p.getProperty('GMAIL_LAST_SYNC')) || Math.floor(now / 1000) - 86400;
  const me = new Set([Session.getEffectiveUser().getEmail(), ...GmailApp.getAliases()].map((a) => a.toLowerCase()));
  const q = 'after:' + (last - 600) + ' -in:spam -in:trash';
  const threads = [];
  let capped = true;
  for (let page = 0; page < MAX_PAGES; page++) {
    const got = GmailApp.search(q, page * 100, 100);
    threads.push(...got);
    if (got.length < 100) { capped = false; break; }
  }
  // 스레드에 섞여 있는 옛 메일(창 이전)은 소급 처리하지 않는다.
  const all = [];
  for (const th of threads) for (const m of th.getMessages()) if (m.getDate() >= (last - 600) * 1000) all.push(toMsg_(m, me));
  all.sort((a, b) => a.date - b.date);
  const rows = selectByIds_('messages', 'gmail_message_id,decision,attempts,decision_reason', 'gmail_message_id', all.map((m) => m.id));
  const byId = new Map(rows.map((r) => [r.gmail_message_id, r]));
  const fresh = filterNew(all, new Set(rows.filter((r) => r.decision_reason != null).map((r) => r.gmail_message_id)));
  const batch = fresh.slice(0, GMAIL_BATCH);
  const settings = dbSelect('settings', 'select=*&key=eq.threshold');
  const threshold = settings.length ? Number(settings[0].value) : 0.8;

  let firstFail = null;
  for (const msg of batch) {
    const prev = byId.get(msg.id);
    try {
      processMessage_(msg, threshold, prev);
    } catch (e) {
      console.error('message ' + msg.id + ': ' + e.message);
      let finished = false;
      try { finished = recordFailure_(msg, prev, e); } catch (e2) { console.error('record failure ' + msg.id + ': ' + e2.message); }
      if (!finished && firstFail === null) firstFail = msg.date;
    }
  }
  let next = fresh.length > batch.length ? batch[batch.length - 1].date : now; // 남은 메일이 있으면 처리한 데까지만
  // 검색이 잘렸으면 못 본 스레드가 더 오래된 쪽에 있다: 본 것 중 가장 오래된 메일 앞에서 멈춘다.
  if (capped) next = new Date(Math.min(next, all.length ? all[0].date - 1000 : last * 1000));
  if (firstFail !== null) next = new Date(Math.min(next, firstFail - 1000));
  p.setProperty('GMAIL_LAST_SYNC', String(Math.max(Math.floor(next / 1000), last)));
}

function syncAll() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return;
  try {
    for (const f of [syncCalendar, syncGmail]) {
      try { f(new Date()); } catch (e) { console.error(f.name + ': ' + e.message); }
    }
  } finally { lock.releaseLock(); }
}

function setupTrigger() {
  for (const t of ScriptApp.getProjectTriggers()) ScriptApp.deleteTrigger(t);
  ScriptApp.newTrigger('syncAll').timeBased().everyMinutes(10).create();
}

if (typeof module !== 'undefined') module.exports = { syncAll, syncCalendar, syncGmail, setupTrigger };
