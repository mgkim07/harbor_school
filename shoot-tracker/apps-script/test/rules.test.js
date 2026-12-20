const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../rules.js');
const { STAGES, isForward, stageRank, parseDescription, groupEvents, calendarUpdate,
  outgoingPrefixStage, hasZip, hasDriveLink, isObviousNoise, filterNew } = R;

const D = (s) => new Date(s);
const ev = (id, desc, start = '2026-03-01T10:00:00Z', end = '2026-03-01T18:00:00Z', cancelled = false) =>
  ({ id, title: 't' + id, description: desc, start: D(start), end: D(end), cancelled });
const mk = (stage, events, emails = ['a@b.com']) => [{ stage }, { events, emails }];

test('stage order & forward-only', () => {
  assert.deepEqual(STAGES, ['촬영 대기','셀렉본 발송 대기','고객 셀렉본 수신 대기','리터칭 대기','리터칭 진행 중','완성본 발송']);
  assert.equal(R.CANCELLED, '취소');
  assert.equal(stageRank('취소'), -1);
  assert.equal(isForward('촬영 대기','리터칭 진행 중'), true);
  assert.equal(isForward('리터칭 진행 중','고객 셀렉본 수신 대기'), false);
  assert.equal(isForward('취소','촬영 대기'), false);
});

test('parseDescription', () => {
  assert.deepEqual(parseDescription('담당 Kim@Brand.com, kim@brand.com\n#3월룩북 2일차'),
    { emails: ['kim@brand.com'], tag: '3월룩북' });
  assert.deepEqual(parseDescription(''), { emails: [], tag: null });
});

test('groupEvents merges same tag, keeps untagged separate', () => {
  const g = groupEvents([ev('a','#룩북'), ev('b','#룩북'), ev('c','')]);
  assert.equal(g.length, 2);
  assert.deepEqual(g.find(x => x.tag === '룩북').events.map(e => e.id), ['a','b']);
  assert.equal(g.find(x => x.tag === null).key, 'event:c');
});

test('calendarUpdate: 마지막 촬영일 다음날 0시(한국 시간) → 셀렉본 발송 대기', () => {
  // 한국 시간 3/1 10~18시, 3/2 10~18시 촬영
  const events = [ev('a','', '2026-03-01T01:00:00Z','2026-03-01T09:00:00Z'),
                  ev('b','', '2026-03-02T01:00:00Z','2026-03-02T09:00:00Z')];
  const u = (stage, now) => calendarUpdate(...mk(stage, events), D(now)).stage;
  assert.equal(u('촬영 대기', '2026-03-01T02:00:00Z'), null);           // 촬영 중이어도 그대로
  assert.equal(u('촬영 대기', '2026-03-02T10:00:00Z'), null);           // 끝났어도 같은 날(한국 19시)은 그대로
  assert.equal(u('촬영 대기', '2026-03-02T14:59:59Z'), null);           // 한국 23:59:59
  assert.equal(u('촬영 대기', '2026-03-02T15:00:00Z'), '셀렉본 발송 대기'); // 한국 3/3 0시
});

test('calendarUpdate: 0시에 끝나는 종일 일정은 그날이 촬영일', () => {
  // 한국 3/1 종일 일정: 3/1 0시 ~ 3/2 0시
  const events = [ev('a','', '2026-02-28T15:00:00Z','2026-03-01T15:00:00Z')];
  const u = (now) => calendarUpdate(...mk('촬영 대기', events), D(now)).stage;
  assert.equal(u('2026-03-01T14:59:59Z'), null);
  assert.equal(u('2026-03-01T15:00:00Z'), '셀렉본 발송 대기');
});

test('calendarUpdate: future event after 셀렉본 발송 대기 sets hasExtraEvent, never moves back', () => {
  const events = [ev('a','', '2026-03-01T10:00:00Z','2026-03-01T18:00:00Z'),
                  ev('b','', '2026-03-10T10:00:00Z','2026-03-10T18:00:00Z')];
  const r = calendarUpdate(...mk('셀렉본 발송 대기', events), D('2026-03-05T00:00:00Z'));
  assert.equal(r.hasExtraEvent, true);
  assert.equal(r.stage, null);
  const r2 = calendarUpdate(...mk('촬영 대기', events), D('2026-03-05T00:00:00Z'));
  assert.equal(r2.hasExtraEvent, false);
  const r3 = calendarUpdate(...mk('리터칭 진행 중', events), D('2026-03-05T00:00:00Z'));
  assert.equal(r3.stage, null);
});

test('calendarUpdate: all events cancelled → stage 취소', () => {
  const events = [ev('a','', undefined, undefined, true)];
  assert.equal(calendarUpdate(...mk('촬영 대기', events), D('2026-03-01T00:00:00Z')).stage, '취소');
  assert.equal(calendarUpdate(...mk('리터칭 진행 중', events), D('2026-03-01T00:00:00Z')).stage, '취소');
  assert.equal(calendarUpdate(...mk('완성본 발송', events), D('2026-03-01T00:00:00Z')).stage, null);
});

test('calendarUpdate: no emails → missingEmail true', () => {
  const events = [ev('a','')];
  assert.equal(calendarUpdate(...mk('촬영 대기', events, []), D('2026-02-01T00:00:00Z')).missingEmail, true);
  assert.equal(calendarUpdate(...mk('촬영 대기', events), D('2026-02-01T00:00:00Z')).missingEmail, false);
});

test('calendarUpdate: 취소 shoot is never changed automatically', () => {
  const events = [ev('a','')];
  assert.equal(calendarUpdate(...mk('취소', events), D('2026-03-02T00:00:00Z')).stage, null);
});

test('calendarUpdate: cancelled events are ignored for dates', () => {
  const events = [ev('a','', '2026-03-01T10:00:00Z','2026-03-01T18:00:00Z', true),
                  ev('b','', '2026-03-05T10:00:00Z','2026-03-05T18:00:00Z')];
  assert.equal(calendarUpdate(...mk('촬영 대기', events), D('2026-03-02T00:00:00Z')).stage, null);
});

test('outgoingPrefixStage strict start', () => {
  assert.equal(outgoingPrefixStage('  [mgkim - 셀렉본] 룩북'), '고객 셀렉본 수신 대기');
  assert.equal(outgoingPrefixStage('[mgkim - 완성본] 룩북'), '완성본 발송');
  assert.equal(outgoingPrefixStage('Re: [mgkim - 셀렉본] 룩북'), null);
  assert.equal(outgoingPrefixStage('Fwd: [mgkim - 완성본] 룩북'), null);
  assert.equal(outgoingPrefixStage('[셀렉본] 룩북'), null);
});

test('hasZip / hasDriveLink / isObviousNoise / filterNew', () => {
  assert.equal(hasZip(['PICK.ZIP']), true);
  assert.equal(hasZip(['a.7z']), true);
  assert.equal(hasZip(['a.rar']), true);
  assert.equal(hasZip(['ref.jpg']), false);
  assert.equal(hasDriveLink('https://drive.google.com/drive/folders/x'), true);
  assert.equal(hasDriveLink('https://docs.google.com/x'), true);
  assert.equal(hasDriveLink('https://example.com'), false);
  assert.equal(isObviousNoise({ from: 'no-reply@x.com' }), true);
  assert.equal(isObviousNoise({ from: 'Mailer-Daemon@x.com' }), true);
  assert.equal(isObviousNoise({ from: 'kim@brand.com' }), false);
  assert.deepEqual(filterNew([{id:'1'},{id:'2'}], new Set(['1'])).map(m => m.id), ['2']);
});
