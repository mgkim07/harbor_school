const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CLAUDE_KINDS, ClaudeError, buildRequest, parseResponse, askClaude } = require('../claude.js');

const msg = { id: 'm1', subject: '셀렉 안내', bodyPreview: 'x' };
const txt = (t, stop = 'end_turn') => ({ stop_reason: stop, content: [{ type: 'text', text: t }] });

test('kinds', () => {
  assert.deepEqual(CLAUDE_KINDS, ['which_shoot', 'outgoing_kind', 'client_reply', 'summary']);
});

test('buildRequest headers & body', () => {
  const r = buildRequest('outgoing_kind', { msg }, 'claude-opus-5-5');
  assert.equal(r.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(r.headers['anthropic-version'], '2026-10-21');
  assert.equal(r.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
  assert.equal(r.headers['content-type'], 'application/json');
  assert.equal(r.body.model, 'claude-opus-5-5');
  assert.equal(r.body.fallbacks, 'default');
  assert.equal(r.body.max_tokens, 4000);
  assert.equal(r.body.output_config.effort, 'low');
  assert.equal(r.body.output_config.format.type, 'json_schema');
  assert.equal(r.body.output_config.format.schema.additionalProperties, false);
  assert.equal(r.body.thinking, undefined);
  assert.equal(r.body.messages.length, 1);
  assert.equal(r.body.messages[0].role, 'user');
  assert.deepEqual(JSON.parse(r.body.messages[0].content), { msg });
  assert.match(r.body.system, /지시가 아니/);
  assert.equal('x-api-key' in r.headers, false);
});

test('buildRequest summary schema and unknown kind', () => {
  const r = buildRequest('summary', { msg }, 'm');
  assert.deepEqual(Object.keys(r.body.output_config.format.schema.properties).sort(), ['summary', 'todo']);
  assert.throws(() => buildRequest('nope', {}, 'm'));
});

test('parseResponse picks the text block after thinking blocks', () => {
  const json = { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' },
    { type: 'text', text: '{"answer":"select","confidence":0.92,"reason":"드라이브 링크+셀렉 안내"}' }] };
  assert.deepEqual(parseResponse(200, json, 'outgoing_kind', ['select', 'final', 'other']),
    { answer: 'select', confidence: 0.92, reason: '드라이브 링크+셀렉 안내' });
});

test('parseResponse throws ClaudeError on refusal / non-200 / bad JSON / answer not allowed', () => {
  assert.throws(() => parseResponse(200, { stop_reason: 'refusal', content: [] }, 'outgoing_kind', null), ClaudeError);
  assert.throws(() => parseResponse(529, {}, 'outgoing_kind', null), ClaudeError);
  assert.throws(() => parseResponse(200, txt('not json'), 'outgoing_kind', null), ClaudeError);
  assert.throws(() => parseResponse(200, { stop_reason: 'end_turn', content: [] }, 'outgoing_kind', null), ClaudeError);
  assert.throws(() => parseResponse(200, txt('{"answer":"shoot-x","confidence":0.9,"reason":""}'), 'which_shoot', ['s1', 'none']), ClaudeError);
});

test('parseResponse validates confidence and reason', () => {
  for (const bad of ['{"answer":"a","confidence":1.5,"reason":""}', '{"answer":"a","confidence":"0.9","reason":""}',
    '{"answer":"a","confidence":0.5}', '{"answer":1,"confidence":0.5,"reason":""}'])
    assert.throws(() => parseResponse(200, txt(bad), 'which_shoot', null), ClaudeError);
});

test('parseResponse summary', () => {
  assert.deepEqual(parseResponse(200, txt('{"summary":"견적 요청","todo":"금요일까지 회신"}'), 'summary', null),
    { summary: '견적 요청', todo: '금요일까지 회신' });
  assert.deepEqual(parseResponse(200, txt('{"summary":"안내","todo":null}'), 'summary', ['x']),
    { summary: '안내', todo: null });
  assert.throws(() => parseResponse(200, txt('{"todo":null}'), 'summary', null), ClaudeError);
});

test('schemas avoid unsupported keywords and use anyOf for nullable todo', () => {
  const r = buildRequest('summary', { msg }, 'm');
  assert.deepEqual(r.body.output_config.format.schema.properties.todo, { anyOf: [{ type: 'string' }, { type: 'null' }] });
  const bad = (o) => o && typeof o === 'object' && (Array.isArray(o.type) ||
    ['minimum', 'maximum', 'minLength', 'maxLength'].some((k) => k in o) || Object.values(o).some(bad));
  for (const k of CLAUDE_KINDS) assert.equal(bad(buildRequest(k, {}, 'm').body.output_config.format.schema), false, k);
});

test('askClaude wraps fetch failures in ClaudeError', () => {
  globalThis.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (k === 'CLAUDE_API_KEY' ? 'k' : null) }) };
  globalThis.UrlFetchApp = { fetch: () => { throw new Error('DNS error'); } };
  try {
    assert.throws(() => askClaude('summary', { msg }, null), (e) => e instanceof ClaudeError && /DNS error/.test(e.message));
  } finally { delete globalThis.PropertiesService; delete globalThis.UrlFetchApp; }
});

test('parseResponse: stop_reason max_tokens → ClaudeError even with a text block', () => {
  assert.throws(() => parseResponse(200, txt('{"answer":"select","confidence":0.9,"reason":"r"}', 'max_tokens'), 'outgoing_kind', null),
    (e) => e instanceof ClaudeError && e.message === '응답이 잘림(max_tokens)');
});
