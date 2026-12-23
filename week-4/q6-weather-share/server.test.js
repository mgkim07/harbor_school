const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pickClothes, needsUmbrella } = require('./server.js');

const closet = fs.readFileSync(path.join(__dirname, '내옷장.md'), 'utf8');

test('기온별 옷 (경계 포함)', () => {
  const cases = [
    [-10, '롱패딩'], [-1, '롱패딩'], [0, '코트'], [9, '코트'], [10, '후드'], [17, '후드'],
    [18, '긴팔'], [22, '긴팔'], [23, '반팔'], [35, '반팔'],
  ];
  for (const [temp, first] of cases) {
    assert.ok(pickClothes(closet, temp)?.startsWith(first), `${temp}도 → ${pickClothes(closet, temp)}`);
  }
});

test('우산', () => {
  const dry = Array(9).fill({ pop: 0 });
  assert.equal(needsUmbrella('clear', dry), false);
  assert.equal(needsUmbrella('snow', dry), true);
  assert.equal(needsUmbrella('clear', [{ pop: 0 }, { pop: 40 }]), true);
  assert.equal(needsUmbrella('clear', [...dry.slice(0, 5), { pop: 90 }]), false); // 12시간 뒤는 제외
});
