const test = require('node:test');
const assert = require('node:assert/strict');
const { RAW_EXTS, parseSelectName, selectDirFor, diskNameOf, planCopy } = require('../select-core');

test('RAW_EXTS', () => {
  assert.deepEqual(RAW_EXTS, ['.raf', '.cr3', '.cr2', '.nef', '.arw', '.dng', '.orf', '.rw2']);
});

test('parseSelectName ok', () => {
  assert.deepEqual(parseSelectName('021_30D2111.jpg'), { kind: 'ok', base: '30D2111' });
  assert.deepEqual(parseSelectName('고객폴더/005_A7R0042.JPEG'), { kind: 'ok', base: 'A7R0042' });
  assert.deepEqual(parseSelectName('021_30d2111.JPG'), { kind: 'ok', base: '30d2111' });
});

test('parseSelectName ignore', () => {
  for (const e of ['__MACOSX/고객폴더/._021_30D2111.jpg', '.DS_Store', '고객폴더/'])
    assert.deepEqual(parseSelectName(e), { kind: 'ignore' }, e);
});

test('parseSelectName skip', () => {
  for (const e of ['30D2111.jpg', '21_30D2111.jpg', '021_30D2111.pdf'])
    assert.deepEqual(parseSelectName('폴더/' + e), { kind: 'skip', name: e, reason: '이름 규칙과 다름' });
});

test('selectDirFor', () => {
  assert.equal(selectDirFor('/Volumes/SSD1/2026/촬영A/원본'), '/Volumes/SSD1/2026/촬영A/셀렉');
  assert.equal(selectDirFor('/Volumes/SSD1/2026/촬영A/원본/'), '/Volumes/SSD1/2026/촬영A/셀렉');
  assert.equal(selectDirFor('/Volumes/SSD1'), '/Volumes/SSD1/셀렉');
});

test('diskNameOf', () => {
  assert.equal(diskNameOf('/Volumes/SSD1/2026/a'), 'SSD1');
  assert.equal(diskNameOf('/Users/kim/a'), null);
});

const R = '/V/촬영A/원본';
const base = () => ({
  entries: ['021_30D2111.jpg', '022_A7R0042.jpg', '__MACOSX/._021_30D2111.jpg', 'memo.txt', '023_30D2111.jpg'],
  files: [`${R}/X-T5/30D2111.RAF`, `${R}/X-T5/30D2111.JPG`, `${R}/X-T5/30d2111.xmp`, `${R}/A7R/A7R0042.ARW`],
  selectDir: '/V/촬영A/셀렉',
  existing: [],
});

test('planCopy normal', () => {
  const p = planCopy(base());
  assert.deepEqual(p.copies, [
    { from: `${R}/X-T5/30D2111.RAF`, to: '/V/촬영A/셀렉/30D2111.RAF' },
    { from: `${R}/X-T5/30d2111.xmp`, to: '/V/촬영A/셀렉/30d2111.xmp' },
    { from: `${R}/A7R/A7R0042.ARW`, to: '/V/촬영A/셀렉/A7R0042.ARW' },
  ]);
  assert.deepEqual(p.missing, []);
  assert.deepEqual(p.skipped, [{ name: 'memo.txt', reason: '이름 규칙과 다름' }]);
  assert.equal(p.total, 2);
  assert.deepEqual(p.duplicates, []);
  assert.deepEqual(p.alreadyThere, []);
});

test('planCopy missing', () => {
  const b = base();
  b.entries.push('024_30D2290.jpg');
  assert.deepEqual(planCopy(b).missing, ['30D2290']);
});

test('planCopy duplicates copy nothing', () => {
  const b = base();
  b.files.push(`${R}/X-H2/30D2111.RAF`);
  const p = planCopy(b);
  assert.deepEqual(p.duplicates, [{ base: '30D2111', paths: [`${R}/X-T5/30D2111.RAF`, `${R}/X-H2/30D2111.RAF`] }]);
  assert.deepEqual(p.copies, []);
});

test('planCopy alreadyThere (case-insensitive)', () => {
  const b = base();
  b.existing = ['30d2111.raf'];
  const p = planCopy(b);
  assert.deepEqual(p.alreadyThere, ['30D2111.RAF']);
  assert.ok(!p.copies.some((c) => c.to.endsWith('.RAF')));
  assert.ok(p.copies.some((c) => c.to.endsWith('.xmp')));
});

test('planCopy ignores files under selectDir', () => {
  const b = base();
  b.files.push('/V/촬영A/셀렉/30D2111.RAF');
  const p = planCopy(b);
  assert.deepEqual(p.duplicates, []);
  assert.equal(p.copies.length, 3);
});

test('planCopy NFD names match NFC', () => {
  const p = planCopy({
    entries: ['021_가A1.jpg'.normalize('NFD')],
    files: ['/V/원본/가A1.RAF'.normalize('NFC')],
    selectDir: '/V/셀렉',
    existing: [],
  });
  assert.equal(p.copies.length, 1);
  assert.deepEqual(p.missing, []);
});
