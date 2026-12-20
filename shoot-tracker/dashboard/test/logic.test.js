const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../logic.js');

const shoot = (id, stage, extra = {}) => ({ id, stage, title: 't' + id, stage_changed_at: '2026-12-01', ...extra });

test('overdueDays: 기준을 넘긴 날수', () => {
  const s = { stage: '고객 셀렉본 수신 대기', stage_changed_at: '2026-12-01' };
  assert.equal(L.overdueDays(s, { '고객 셀렉본 수신 대기': 5 }, new Date('2026-12-08')), 2);
});

test('overdueDays: 기준이 없거나 안 넘으면 null', () => {
  const s = { stage: '촬영 중', stage_changed_at: '2026-12-01' };
  assert.equal(L.overdueDays(s, {}, new Date('2026-12-30')), null);
  assert.equal(L.overdueDays(s, { '촬영 중': 5 }, new Date('2026-12-04')), null);
  assert.equal(L.overdueDays(s, { '촬영 중': 5 }, new Date('2026-12-06')), null);
  assert.equal(L.overdueDays(s, { '촬영 중': 5 }, new Date('2026-12-07')), 1);
});

test('groupByStage: 단계 순서대로 묶고 취소만 done으로', () => {
  const g = L.groupByStage([
    shoot('a', '촬영 대기'),
    shoot('b', '리터칭 진행 중'),
    shoot('c', '취소'),
    shoot('d', '완성본 발송'),
    shoot('e', '촬영 대기'),
  ]);
  assert.deepEqual(Object.keys(g), ['촬영 대기', '촬영 중', '셀렉본 발송 대기', '고객 셀렉본 수신 대기', '리터칭 진행 중', '완성본 발송', 'done']);
  assert.deepEqual(g['촬영 대기'].map((s) => s.id), ['a', 'e']);
  assert.deepEqual(g['촬영 중'], []);
  assert.deepEqual(g['리터칭 진행 중'].map((s) => s.id), ['b']);
  assert.deepEqual(g['완성본 발송'].map((s) => s.id), ['d']);
  assert.deepEqual(g.done.map((s) => s.id), ['c']);
  assert.equal(L.stageLabel('완성본 발송'), '완성본 발송 완료');
  assert.equal(L.stageLabel('촬영 중'), '촬영 중');
});

test('groupByStage: 완성본 발송 후 60일이 지나면 목록에서 뺀다', () => {
  const list = [shoot('d', '완성본 발송', { stage_changed_at: '2026-10-01T00:00:00Z' })];
  assert.equal(L.groupByStage(list, new Date('2026-11-30T00:00:00Z'))['완성본 발송'].length, 1); // 60일째
  assert.equal(L.groupByStage(list, new Date('2026-12-01T00:00:00Z'))['완성본 발송'].length, 0); // 61일째
  const other = [shoot('b', '리터칭 진행 중', { stage_changed_at: '2026-01-01T00:00:00Z' })];
  assert.equal(L.groupByStage(other, new Date('2026-12-01T00:00:00Z'))['리터칭 진행 중'].length, 1);
});

test('progress: done_at이 있는 세부 단계만 완료', () => {
  assert.deepEqual(L.progress([
    { done_at: '2026-12-02T00:00:00Z' },
    { done_at: null },
    { done_at: null },
  ]), { done: 1, total: 3 });
  assert.deepEqual(L.progress([]), { done: 0, total: 0 });
});

test('mine: 나에게 배정된 미완료 세부 단계가 있는 건만', () => {
  const shoots = [shoot('a', '촬영 중'), shoot('b', '촬영 중'), shoot('c', '촬영 중')];
  const subs = [
    { shoot_id: 'a', assignee_email: 'me@x.com', done_at: null },
    { shoot_id: 'b', assignee_email: 'me@x.com', done_at: '2026-12-02T00:00:00Z' },
    { shoot_id: 'c', assignee_email: 'other@x.com', done_at: null },
  ];
  assert.deepEqual(L.mine(shoots, subs, 'me@x.com').map((s) => s.id), ['a']);
  assert.deepEqual(L.mine(shoots, subs, 'nobody@x.com'), []);
});
