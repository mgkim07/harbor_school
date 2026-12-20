// 트리거 진입점. 순수 판단은 rules.js·decide.js, 외부 호출은 db.js·claude.js.
const SYNC_PAST_DAYS = 180;
const SYNC_FUTURE_DAYS = 365;
const GMAIL_BATCH = 50;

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
  const cal = CalendarApp.getCalendarById(props_().getProperty('SHOOT_CALENDAR_ID'));
  const events = cal.getEvents(new Date(now - SYNC_PAST_DAYS * day), new Date(+now + SYNC_FUTURE_DAYS * day)).map(toCalEvent_);
  const liveIds = new Set(events.map((e) => e.id));
  const shootRows = dbSelect('shoots', 'select=*');
  const byKey = new Map(shootRows.map((r) => [r.group_key, r]));
  const dbEvents = dbSelect('shoot_events', 'select=*');
  const groups = groupEvents(events);
  const seenKeys = new Set(groups.map((g) => g.key));
  // 일정이 전부 사라진 촬영 건은 취소된 일정만 가진 그룹으로 만든다(건은 지우지 않는다).
  for (const r of shootRows) {
    if (seenKeys.has(r.group_key) || !dbEvents.some((x) => x.shoot_id === r.id)) continue;
    groups.push({ key: r.group_key, tag: r.tag, title: r.title, emails: r.client_emails || [], events: [] });
  }

  for (const g of groups) {
    try {
      const row = byKey.get(g.key);
      const gone = row ? dbEvents.filter((x) => x.shoot_id === row.id && !liveIds.has(x.calendar_event_id)) : [];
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

function processMessage_(msg, threshold) {
  dbUpsert('messages', [{ gmail_message_id: msg.id, gmail_thread_id: msg.threadId, direction: msg.direction,
    from_addr: msg.from, subject: msg.subject, sent_at: msg.date.toISOString() }], 'gmail_message_id');
  const t = dbSelect('threads', 'select=shoot_id&gmail_thread_id=eq.' + encodeURIComponent(msg.threadId));
  const active = dbSelect('shoots', 'select=*').filter((r) => r.stage !== '완성본 발송' && r.stage !== '취소').map(camelShoot_);
  const d = decideMessage(msg, { threadShootId: t.length ? t[0].shoot_id : null, activeShoots: active, threshold, ask: askClaude });
  if (d.linkThread && d.shootId) dbRpc('link_thread', { p_thread: msg.threadId, p_shoot: d.shootId, p_actor: 'auto', p_message: msg.id });
  if (d.toStage && d.shootId) dbRpc('set_stage', { p_shoot: d.shootId, p_to: d.toStage, p_actor: 'auto', p_reason: d.reason, p_message: msg.id });
  if (d.review) {
    dbInsert('review_queue', [{ gmail_message_id: msg.id, shoot_id: d.shootId, kind: d.review.kind,
      candidate_shoot_ids: d.review.candidateShootIds, proposed_stage: d.review.proposedStage, reason: d.review.reason }]);
  }
  let s = { summary: null, todo: null };
  if (d.shootId) {
    try { s = summarize(msg); } catch (e) { console.error('summarize ' + msg.id + ': ' + e.message); }
  }
  // 마지막에 decision_reason을 채운다: 이 값이 있어야 "처리 완료"로 보고 다시 읽지 않는다.
  const row = { gmail_message_id: msg.id, gmail_thread_id: msg.threadId, direction: msg.direction,
    summary: s.summary, todo: s.todo, decision_reason: d.reason || '처리 완료' };
  if (d.shootId) row.shoot_id = d.shootId;
  dbUpsert('messages', [row], 'gmail_message_id');
}

function syncGmail(now) {
  now = now || new Date();
  const p = props_();
  const last = Number(p.getProperty('GMAIL_LAST_SYNC')) || Math.floor(now / 1000) - 86400;
  const me = new Set([Session.getEffectiveUser().getEmail(), ...GmailApp.getAliases()].map((a) => a.toLowerCase()));
  const threads = GmailApp.search('after:' + (last - 600) + ' -in:spam -in:trash', 0, 100);
  let all = [];
  for (const th of threads) for (const m of th.getMessages()) all.push(toMsg_(m, me));
  all.sort((a, b) => a.date - b.date);
  const ids = all.map((m) => m.id);
  const done = new Set(ids.length ? dbSelect('messages', 'select=gmail_message_id&decision_reason=not.is.null&gmail_message_id=in.(' + ids.join(',') + ')').map((r) => r.gmail_message_id) : []);
  const fresh = filterNew(all, done);
  const batch = fresh.slice(0, GMAIL_BATCH);
  const settings = dbSelect('settings', 'select=*&key=eq.threshold');
  const threshold = settings.length ? Number(settings[0].value) : 0.8;

  let firstFail = null;
  for (const msg of batch) {
    try {
      processMessage_(msg, threshold);
    } catch (e) {
      console.error('message ' + msg.id + ': ' + e.message);
      if (firstFail === null) firstFail = msg.date;
    }
  }
  let next = fresh.length > batch.length ? batch[batch.length - 1].date : now; // 남은 메일이 있으면 처리한 데까지만
  if (firstFail !== null) next = new Date(Math.min(next, firstFail - 1000));
  p.setProperty('GMAIL_LAST_SYNC', String(Math.floor(next / 1000)));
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
