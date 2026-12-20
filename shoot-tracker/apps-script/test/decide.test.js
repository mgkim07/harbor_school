const { test } = require('node:test');
const assert = require('node:assert/strict');
Object.assign(globalThis, require('../rules.js'), require('../claude.js'));
const { decideMessage } = require('../decide.js');

const D = (s) => new Date(s);
const shoot = (id, over = {}) => ({ id, title: id, tag: null, stage: '촬영 대기', clientEmails: [], firstStart: D('2026-12-01'), lastEnd: D('2026-12-02'), ...over });
const msg = (over = {}) => ({ id: 'm', threadId: 't', direction: 'out', from: 'me@x.com', to: ['a@c.com'], subject: 'hi', bodyPreview: '', attachmentNames: [], date: D('2026-12-05'), ...over });
function mk(answer, confidence = 0.95) {
  const calls = [];
  const ask = (kind, payload, allowed) => {
    calls.push({ kind, payload, allowed });
    if (answer instanceof Error) throw answer;
    return { answer, confidence, reason: 'r' };
  };
  return { ask, calls };
}
const ctx = (o) => ({ threadShootId: null, activeShoots: [], threshold: 0.8, ask: mk('none').ask, ...o });
const sel = '[mgkim - 셀렉본] 안내';

test('known thread + [mgkim - 셀렉본] → advance, no Claude call', () => {
  const f = mk('none');
  const d = decideMessage(msg({ subject: sel }), ctx({ threadShootId: 's1', activeShoots: [shoot('s1', { stage: '셀렉본 발송 대기' })], ask: f.ask }));
  assert.equal(d.shootId, 's1'); assert.equal(d.linkThread, false);
  assert.equal(d.toStage, '고객 셀렉본 수신 대기'); assert.equal(d.review, null); assert.equal(d.ignore, false);
  assert.equal(f.calls.length, 0);
});

test('new thread, one candidate by address → link + advance', () => {
  const f = mk('none');
  const d = decideMessage(msg({ subject: sel, to: ['Kim <A@C.com>'] }), ctx({
    activeShoots: [shoot('s1', { stage: '셀렉본 발송 대기', clientEmails: ['a@c.com'] }), shoot('s2', { clientEmails: ['z@c.com'] })], ask: f.ask }));
  assert.equal(d.shootId, 's1'); assert.equal(d.linkThread, true);
  assert.equal(d.toStage, '고객 셀렉본 수신 대기'); assert.equal(f.calls.length, 0);
});

test('new thread, two candidates → asks which_shoot with only those ids + none', () => {
  const f = mk('s2');
  const d = decideMessage(msg({ subject: sel }), ctx({
    activeShoots: [shoot('s1', { clientEmails: ['a@c.com'] }), shoot('s2', { stage: '셀렉본 발송 대기', clientEmails: ['a@c.com'] }), shoot('s3')], ask: f.ask }));
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].kind, 'which_shoot');
  assert.deepEqual(f.calls[0].allowed, ['s1', 's2', 'none']);
  assert.deepEqual(f.calls[0].payload.shoots.map((s) => s.id), ['s1', 's2']);
  assert.equal(d.shootId, 's2'); assert.equal(d.linkThread, true); assert.equal(d.toStage, '고객 셀렉본 수신 대기');
});

test('which_shoot low confidence → review which_shoot with both candidate ids', () => {
  const f = mk('s1', 0.5);
  const d = decideMessage(msg(), ctx({ activeShoots: [shoot('s1', { clientEmails: ['a@c.com'] }), shoot('s2', { clientEmails: ['a@c.com'] })], ask: f.ask }));
  assert.equal(d.review.kind, 'which_shoot'); assert.deepEqual(d.review.candidateShootIds, ['s1', 's2']);
  assert.equal(d.shootId, null); assert.equal(d.linkThread, false); assert.equal(d.toStage, null); assert.equal(f.calls.length, 1);
});

test('which_shoot answers id outside candidates → ClaudeError → review claude_error', () => {
  const f = mk(new ClaudeError('후보에 없는 답'));
  const d = decideMessage(msg(), ctx({ activeShoots: [shoot('s1', { clientEmails: ['a@c.com'] }), shoot('s2', { clientEmails: ['a@c.com'] })], ask: f.ask }));
  assert.equal(d.review.kind, 'claude_error'); assert.equal(d.shootId, null); assert.equal(d.toStage, null); assert.equal(d.linkThread, false);
  assert.equal(f.calls.length, 1);
});

test('unknown sender, Claude says none → ignore; says id with high confidence → link', () => {
  const shoots = [shoot('s1'), shoot('s2')];
  let f = mk('none');
  let d = decideMessage(msg({ direction: 'in', from: 'q@q.com' }), ctx({ activeShoots: shoots, ask: f.ask }));
  assert.equal(d.ignore, true); assert.equal(d.shootId, null); assert.equal(d.review, null);
  assert.deepEqual(f.calls[0].allowed, ['s1', 's2', 'none']);
  f = mk('s2', 0.9);
  d = decideMessage(msg({ direction: 'in', from: 'q@q.com' }), ctx({ activeShoots: shoots, ask: f.ask }));
  assert.equal(d.shootId, 's2'); assert.equal(d.linkThread, true); assert.equal(d.ignore, false);
  // low confidence with zero candidates → no_shoot
  f = mk('s2', 0.3);
  d = decideMessage(msg({ direction: 'in', from: 'q@q.com' }), ctx({ activeShoots: shoots, ask: f.ask }));
  assert.equal(d.review.kind, 'no_shoot'); assert.deepEqual(d.review.candidateShootIds, []); assert.equal(d.shootId, null);
});

test('two candidates, Claude says none → review which_shoot', () => {
  const f = mk('none');
  const d = decideMessage(msg(), ctx({ activeShoots: [shoot('s1', { clientEmails: ['a@c.com'] }), shoot('s2', { clientEmails: ['a@c.com'] })], ask: f.ask }));
  assert.equal(d.review.kind, 'which_shoot'); assert.equal(d.ignore, false);
});

test('noise sender never calls Claude', () => {
  const f = mk('s1');
  const d = decideMessage(msg({ direction: 'in', from: 'noreply@x.com' }), ctx({ activeShoots: [shoot('s1')], ask: f.ask }));
  assert.equal(d.ignore, true); assert.equal(d.shootId, null); assert.equal(f.calls.length, 0);
});

test('client zip while stage 고객 셀렉본 수신 대기 → 리터칭 대기', () => {
  const f = mk('other');
  const d = decideMessage(msg({ direction: 'in', from: 'a@c.com', attachmentNames: ['picks.ZIP'] }), ctx({
    threadShootId: 's1', activeShoots: [shoot('s1', { stage: '고객 셀렉본 수신 대기' })], ask: f.ask }));
  assert.equal(d.toStage, '리터칭 대기'); assert.equal(d.review, null); assert.equal(f.calls.length, 0);
});

test('client zip while stage 촬영 대기 → never auto-advances, review stage with proposed 리터칭 대기', () => {
  const f = mk('picks');
  const d = decideMessage(msg({ direction: 'in', from: 'a@c.com', attachmentNames: ['ref.zip'] }), ctx({
    threadShootId: 's1', activeShoots: [shoot('s1')], ask: f.ask }));
  assert.equal(d.shootId, 's1'); assert.equal(d.toStage, null); assert.equal(f.calls.length, 0);
  assert.equal(d.review.kind, 'stage'); assert.deepEqual(d.review.candidateShootIds, ['s1']);
  assert.equal(d.review.proposedStage, '리터칭 대기'); assert.equal(d.review.reason, '셀렉본 수신 대기 전 단계에서 압축파일 회신');
});

test('client zip while stage 리터칭 대기 or later → no review (not forward)', () => {
  for (const stage of ['리터칭 대기', '리터칭 진행 중', '완성본 발송']) {
    const d = decideMessage(msg({ direction: 'in', from: 'a@c.com', attachmentNames: ['a.zip'] }), ctx({
      threadShootId: 's1', activeShoots: [shoot('s1', { stage })] }));
    assert.equal(d.toStage, null); assert.equal(d.review, null);
  }
});

test('client reply without zip → picks → advance; revision → review revision, stage unchanged; low → review stage', () => {
  const c = { threadShootId: 's1', activeShoots: [shoot('s1', { stage: '고객 셀렉본 수신 대기' })] };
  const m = msg({ direction: 'in', from: 'a@c.com' });
  let f = mk('picks');
  let d = decideMessage(m, ctx({ ...c, ask: f.ask }));
  assert.equal(d.toStage, '리터칭 대기'); assert.equal(f.calls[0].kind, 'client_reply'); assert.deepEqual(f.calls[0].allowed, ['picks', 'revision', 'other']);
  f = mk('revision');
  d = decideMessage(m, ctx({ ...c, ask: f.ask }));
  assert.equal(d.review.kind, 'revision'); assert.equal(d.toStage, null); assert.deepEqual(d.review.candidateShootIds, ['s1']); assert.equal(f.calls.length, 1);
  f = mk('picks', 0.4);
  d = decideMessage(m, ctx({ ...c, ask: f.ask }));
  assert.equal(d.review.kind, 'stage'); assert.equal(d.review.proposedStage, '리터칭 대기'); assert.equal(d.toStage, null);
  f = mk('other');
  d = decideMessage(m, ctx({ ...c, ask: f.ask }));
  assert.equal(d.toStage, null); assert.equal(d.review, null);
});

test('outgoing drive link without prefix → outgoing_kind final 0.95 → 완성본 발송', () => {
  const f = mk('final', 0.95);
  const d = decideMessage(msg({ bodyPreview: 'https://drive.google.com/x' }), ctx({
    threadShootId: 's1', activeShoots: [shoot('s1', { stage: '리터칭 진행 중' })], ask: f.ask }));
  assert.equal(d.toStage, '완성본 발송'); assert.equal(f.calls.length, 1); assert.equal(f.calls[0].kind, 'outgoing_kind');
  assert.deepEqual(f.calls[0].allowed, ['select', 'final', 'other']);
});

test('outgoing drive link low confidence → review stage; no link → no ask', () => {
  const c = { threadShootId: 's1', activeShoots: [shoot('s1', { stage: '리터칭 진행 중' })] };
  let f = mk('final', 0.5);
  let d = decideMessage(msg({ bodyPreview: 'drive.google.com/x' }), ctx({ ...c, ask: f.ask }));
  assert.equal(d.review.kind, 'stage'); assert.equal(d.review.proposedStage, '완성본 발송'); assert.equal(d.toStage, null);
  f = mk('final');
  d = decideMessage(msg({ bodyPreview: 'plain' }), ctx({ ...c, ask: f.ask }));
  assert.equal(d.toStage, null); assert.equal(f.calls.length, 0);
});

test('prefix stage not forward (already 완성본 발송) → toStage null', () => {
  const d = decideMessage(msg({ subject: sel }), ctx({ threadShootId: 's1', activeShoots: [shoot('s1', { stage: '완성본 발송' })] }));
  assert.equal(d.toStage, null); assert.equal(d.review, null); assert.equal(d.shootId, 's1');
});

test('shoot 취소 → never toStage', () => {
  const f = mk('final');
  const s = [shoot('s1', { stage: '취소' })];
  let d = decideMessage(msg({ subject: sel }), ctx({ threadShootId: 's1', activeShoots: s, ask: f.ask }));
  assert.equal(d.toStage, null); assert.equal(d.shootId, 's1');
  d = decideMessage(msg({ direction: 'in', from: 'a@c.com', attachmentNames: ['a.zip'] }), ctx({ threadShootId: 's1', activeShoots: s, ask: f.ask }));
  assert.equal(d.toStage, null); assert.equal(f.calls.length, 0);
});

test('non-ClaudeError propagates', () => {
  const ask = () => { throw new TypeError('bug'); };
  assert.throws(() => decideMessage(msg(), ctx({ activeShoots: [shoot('s1'), shoot('s2')], ask })), TypeError);
});

test('ClaudeError at stage step keeps shootId and linkThread', () => {
  const f = mk(new ClaudeError('x'));
  const d = decideMessage(msg({ bodyPreview: 'drive.google.com/x' }), ctx({ activeShoots: [shoot('s1', { clientEmails: ['a@c.com'] })], ask: f.ask }));
  assert.equal(d.review.kind, 'claude_error'); assert.equal(d.shootId, 's1'); assert.equal(d.linkThread, true);
});

test('말머리 보낸 메일인데 촬영 건을 못 찾음 → 무시하지 않고 no_shoot 확인 필요(제안 단계 포함)', () => {
  const f = mk('none');
  const d = decideMessage(msg({ subject: '[mgkim - 완성본] 판교 촬영 완성본', to: ['x@y.com'] }),
    ctx({ activeShoots: [shoot('s1', { title: '오브디자인', stage: '리터칭 진행 중' })], ask: f.ask }));
  assert.equal(d.ignore, false); assert.equal(d.review.kind, 'no_shoot'); assert.equal(d.review.proposedStage, '완성본 발송');
  assert.equal(d.toStage, null); assert.equal(d.linkThread, false);
});

test('말머리 없는 메일은 촬영 건을 못 찾으면 지금처럼 무시', () => {
  const d = decideMessage(msg({ subject: '안녕하세요' }), ctx({ activeShoots: [shoot('s1')], ask: mk('none').ask }));
  assert.equal(d.ignore, true); assert.equal(d.review, null);
});

test('말머리 메일, 확신 낮음 → 제안 단계와 함께 확인 필요', () => {
  const d = decideMessage(msg({ subject: '[mgkim - 완성본] x' }), ctx({ activeShoots: [shoot('s1')], ask: mk('s1', 0.5).ask }));
  assert.equal(d.review.kind, 'no_shoot'); assert.equal(d.review.proposedStage, '완성본 발송');
});
