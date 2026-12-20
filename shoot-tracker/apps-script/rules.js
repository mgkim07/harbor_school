// Apps Script(V8)와 Node 공용: require/import 없이 전역 함수만 쓴다.
const STAGES = ['촬영 대기', '셀렉본 발송 대기', '고객 셀렉본 수신 대기', '리터칭 대기', '리터칭 진행 중', '완성본 발송'];
const CANCELLED = '취소';
const PREFIX_SELECT = '[mgkim - 셀렉본]';
const PREFIX_FINAL = '[mgkim - 완성본]';
const DAY_MS = 24 * 60 * 60 * 1000;
const KST_MS = 9 * 60 * 60 * 1000; // 한국은 서머타임이 없어 +9시간 고정

function stageRank(stage) {
  return stage === CANCELLED ? -1 : STAGES.indexOf(stage);
}

function isForward(from, to) {
  return from !== CANCELLED && stageRank(to) > stageRank(from);
}

function parseDescription(text) {
  const s = String(text || '').toLowerCase();
  const emails = [...new Set(s.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g) || [])];
  const m = s.match(/#(\S+)/);
  return { emails, tag: m ? m[1] : null };
}

function groupEvents(events) {
  const map = new Map();
  for (const e of events) {
    const { emails, tag } = parseDescription(e.description);
    const key = tag ? 'tag:' + tag : 'event:' + e.id;
    if (!map.has(key)) map.set(key, { key, tag, title: e.title, emails: [], events: [] });
    const g = map.get(key);
    g.events.push(e);
    for (const m of emails) if (!g.emails.includes(m)) g.emails.push(m);
  }
  return [...map.values()];
}

function calendarUpdate(shoot, group, now) {
  const cur = shoot.stage;
  const missingEmail = group.emails.length === 0;
  const live = group.events.filter((e) => !e.cancelled);
  if (cur === CANCELLED) return { stage: null, hasExtraEvent: false, missingEmail };
  // 완성본까지 보낸 건은 일정을 지워도 취소로 바꾸지 않는다(set_stage도 같은 규칙).
  if (live.length === 0) return { stage: cur === '완성본 발송' ? null : CANCELLED, hasExtraEvent: false, missingEmail };

  const lastEnd = Math.max(...live.map((e) => e.end));
  // 마지막 촬영일 다음날 0시(한국 시간)가 되면 셀렉본 발송 대기로. 0시에 끝나는 종일 일정은 그 전날이 촬영일이다.
  const kstDay = Math.floor((lastEnd - 1 + KST_MS) / DAY_MS);
  const nextDayStart = (kstDay + 1) * DAY_MS - KST_MS;
  const next = cur === '촬영 대기' && now >= nextDayStart ? '셀렉본 발송 대기' : cur;

  const hasExtraEvent = stageRank(cur) >= stageRank('셀렉본 발송 대기') && live.some((e) => e.start > now);
  return { stage: next === cur ? null : next, hasExtraEvent, missingEmail };
}

function outgoingPrefixStage(subject) {
  const s = String(subject || '').trim();
  if (s.startsWith(PREFIX_SELECT)) return '고객 셀렉본 수신 대기';
  if (s.startsWith(PREFIX_FINAL)) return '완성본 발송';
  return null;
}

function hasZip(names) {
  return (names || []).some((n) => /\.(zip|7z|rar)$/i.test(n));
}

function hasDriveLink(text) {
  return /drive\.google\.com|docs\.google\.com/i.test(String(text || ''));
}

// shortcut: 2차에서 은행·홈택스 알림을 읽을 때 예외 목록을 추가한다.
function isObviousNoise(msg) {
  return /no-?reply|mailer-daemon|newsletter|notification/i.test(msg.from || '');
}

function filterNew(msgs, seenIds) {
  return msgs.filter((m) => !seenIds.has(m.id));
}

if (typeof module !== 'undefined') {
  module.exports = { STAGES, CANCELLED, PREFIX_SELECT, PREFIX_FINAL, stageRank, isForward, parseDescription,
    groupEvents, calendarUpdate, outgoingPrefixStage, hasZip, hasDriveLink, isObviousNoise, filterNew };
}
