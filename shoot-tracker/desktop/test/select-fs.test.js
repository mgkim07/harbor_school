const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { listZip, walkFiles, listNames, copyAll } = require('../select-fs');

async function tmp(t) {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'sel-'));
  t.after(() => fs.rm(d, { recursive: true, force: true }));
  return d;
}
async function put(file, content = 'x') {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

test('listZip: 항목 이름 목록 (NFC)', async (t) => {
  const d = await tmp(t);
  await put(path.join(d, '고객폴더', '021_30D2111.jpg'));
  await put(path.join(d, '고객폴더', '.DS_Store'));
  execFileSync('/usr/bin/zip', ['-rq', 'a.zip', '고객폴더'], { cwd: d });
  const names = await listZip(path.join(d, 'a.zip'));
  assert.ok(names.includes('고객폴더/021_30D2111.jpg'.normalize('NFC')));
  assert.ok(!names.includes(''));
});

test('listZip: zip이 아니면 ZIP_ONLY', async (t) => {
  const d = await tmp(t);
  await put(path.join(d, 'a.zip'), 'not a zip');
  await assert.rejects(listZip(path.join(d, 'a.zip')), (e) => e.code === 'ZIP_ONLY' && e.message === 'zip 파일만 읽을 수 있어요');
});

test('walkFiles: 숨김·excludeDir 제외, 링크 안 따라감', async (t) => {
  const d = await tmp(t);
  const root = path.join(d, '원본');
  await put(path.join(root, 'X-T5', '30D2111.RAF'));
  await put(path.join(root, 'A7R', 'A7R0042.ARW'));
  await put(path.join(root, '.Trashes', 'x'));
  await put(path.join(root, 'A7R', '.hidden.RAF'));
  await put(path.join(root, '셀렉', 'old.RAF'));
  await fs.symlink(path.join(root, 'A7R'), path.join(root, 'link'));
  const got = (await walkFiles(root, path.join(root, '셀렉'))).sort();
  assert.deepEqual(got, [path.join(root, 'A7R', 'A7R0042.ARW'), path.join(root, 'X-T5', '30D2111.RAF')]);
});

test('listNames: 없는 폴더는 []', async (t) => {
  const d = await tmp(t);
  await put(path.join(d, 'a.txt'));
  assert.deepEqual(await listNames(d), ['a.txt']);
  assert.deepEqual(await listNames(path.join(d, 'nope')), []);
});

test('copyAll: 정상 복사와 진행률', async (t) => {
  const d = await tmp(t);
  await put(path.join(d, 'src', 'a.RAF'), 'A');
  await put(path.join(d, 'src', 'b.RAF'), 'B');
  const copies = ['a.RAF', 'b.RAF'].map((n) => ({ from: path.join(d, 'src', n), to: path.join(d, 'out', '셀렉', n) }));
  const prog = [];
  const r = await copyAll(copies, (a, b) => prog.push([a, b]));
  assert.deepEqual(r, { copied: ['a.RAF', 'b.RAF'], alreadyThere: [], failed: null });
  assert.deepEqual(prog, [[1, 2], [2, 2]]);
  assert.equal(await fs.readFile(copies[1].to, 'utf8'), 'B');
  assert.equal(await fs.readFile(copies[0].from, 'utf8'), 'A');
});

test('copyAll: 덮어쓰지 않음', async (t) => {
  const d = await tmp(t);
  await put(path.join(d, 'src', 'a.RAF'), 'NEW');
  await put(path.join(d, 'out', 'a.RAF'), 'OLD');
  const r = await copyAll([{ from: path.join(d, 'src', 'a.RAF'), to: path.join(d, 'out', 'a.RAF') }], () => {});
  assert.deepEqual(r.alreadyThere, ['a.RAF']);
  assert.deepEqual(r.copied, []);
  assert.equal(await fs.readFile(path.join(d, 'out', 'a.RAF'), 'utf8'), 'OLD');
});

test('copyAll: 중간 실패 후 이어서', async (t) => {
  const d = await tmp(t);
  await put(path.join(d, 'src', '1.RAF'), '1');
  await put(path.join(d, 'src', '3.RAF'), '3');
  const copies = ['1.RAF', '2.RAF', '3.RAF'].map((n) => ({ from: path.join(d, 'src', n), to: path.join(d, 'out', n) }));
  const r1 = await copyAll(copies, () => {});
  assert.deepEqual(r1.copied, ['1.RAF']);
  assert.equal(r1.failed.name, '2.RAF');
  await assert.rejects(fs.access(copies[2].to));
  await put(copies[1].from, '2');
  const r2 = await copyAll(copies, () => {});
  assert.deepEqual(r2, { copied: ['2.RAF', '3.RAF'], alreadyThere: ['1.RAF'], failed: null });
});

test('copyAll: 남은 .part는 덮어써서 완전한 파일을 만든다', async (t) => {
  const d = await tmp(t);
  await put(path.join(d, 'src', '30D2111.RAF'), 'FULL-CONTENT');
  await put(path.join(d, 'out', '.30D2111.RAF.part'), 'TRUNC');
  const to = path.join(d, 'out', '30D2111.RAF');
  const r = await copyAll([{ from: path.join(d, 'src', '30D2111.RAF'), to }], () => {});
  assert.deepEqual(r.copied, ['30D2111.RAF']);
  assert.equal(await fs.readFile(to, 'utf8'), 'FULL-CONTENT');
  assert.deepEqual(await fs.readdir(path.join(d, 'out')), ['30D2111.RAF']);
});

test('copyAll: 이미 있는 파일은 그대로, .part 안 남김', async (t) => {
  const d = await tmp(t);
  await put(path.join(d, 'src', 'a.RAF'), 'NEW');
  await put(path.join(d, 'out', 'a.RAF'), 'OLD');
  const r = await copyAll([{ from: path.join(d, 'src', 'a.RAF'), to: path.join(d, 'out', 'a.RAF') }], () => {});
  assert.deepEqual(r.alreadyThere, ['a.RAF']);
  assert.equal(await fs.readFile(path.join(d, 'out', 'a.RAF'), 'utf8'), 'OLD');
  assert.deepEqual(await fs.readdir(path.join(d, 'out')), ['a.RAF']);
});

test('copyAll: 실패 뒤 .part가 남지 않는다', async (t) => {
  const d = await tmp(t);
  await put(path.join(d, 'out', '.x.RAF.part'), 'old');
  const r = await copyAll([{ from: path.join(d, 'nope.RAF'), to: path.join(d, 'out', 'x.RAF') }], () => {});
  assert.equal(r.failed.name, 'x.RAF');
  assert.deepEqual(await fs.readdir(path.join(d, 'out')), []);
});

test('walkFiles: excludeDir를 NFC/NFD 구분 없이 비교', async (t) => {
  const d = await tmp(t);
  const root = path.join(d, '원본');
  await put(path.join(root, '셀렉', 'old.RAF'));
  await put(path.join(root, 'A7R', 'a.ARW'));
  for (const form of ['NFD', 'NFC']) {
    const got = await walkFiles(root, path.join(root, '셀렉').normalize(form));
    assert.deepEqual(got, [path.join(root, 'A7R', 'a.ARW')]);
  }
});

test('listZip: 빈 zip은 []', async (t) => {
  const d = await tmp(t);
  await fs.writeFile(path.join(d, 'e.zip'), Buffer.concat([Buffer.from([0x50, 0x4b, 5, 6]), Buffer.alloc(18)]));
  assert.deepEqual(await listZip(path.join(d, 'e.zip')), []);
});
