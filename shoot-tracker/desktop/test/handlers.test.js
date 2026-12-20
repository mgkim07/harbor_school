const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandlers, isAllowedUrl } = require('../handlers');
const { selectDirFor } = require('../select-core');

function make(over = {}) {
  const calls = { walk: [], copy: [] };
  const deps = {
    listZip: async () => ['021_30D2111.jpg'],
    walkFiles: async (root, ex) => { calls.walk.push([root, ex]); return ['/Volumes/SSD1/raw/cam1/30D2111.RAF']; },
    listNames: async () => [],
    copyAll: async (copies) => { calls.copy.push(copies); return { copied: copies.map((c) => c.to), alreadyThere: [], failed: null }; },
    stat: async () => ({ isDirectory: () => true }),
    randomUUID: (() => { let n = 0; return () => 'tok' + ++n; })(),
    homedir: () => '/Users/me',
    ...over,
  };
  return { h: createHandlers(deps), calls };
}
const ok = { rawFolder: '/Volumes/SSD1/raw', zipPath: '/a.zip' };

test('isAllowedUrl', () => {
  assert.equal(isAllowedUrl('https://x.vercel.app/#a', 'https://x.vercel.app'), true);
  assert.equal(isAllowedUrl('https://evil.com/', 'https://x.vercel.app'), false);
  assert.equal(isAllowedUrl('file:///etc/passwd', 'https://x.vercel.app'), false);
});

test('previewSelects 입력 검증', async () => {
  const { h } = make();
  await assert.rejects(h.previewSelects({ rawFolder: '원본', zipPath: '/a.zip' }));
  await assert.rejects(h.previewSelects({ rawFolder: '/x', zipPath: 5 }));
  await assert.rejects(h.previewSelects({ ...ok, zipPath: '/a.rar' }), { message: 'zip 파일만 읽을 수 있어요' });
  const bad = make({ stat: async () => { throw new Error('ENOENT'); } }).h;
  await assert.rejects(bad.previewSelects(ok), { message: '원본 폴더를 찾을 수 없어요' });
  const file = make({ stat: async () => ({ isDirectory: () => false }) }).h;
  await assert.rejects(file.previewSelects(ok), { message: '원본 폴더를 찾을 수 없어요' });
});

test('원본 폴더로 쓸 수 없는 위치', async () => {
  const { h } = make();
  for (const p of ['/', '/Volumes', '/Volumes/', '/Users', '/Users/me', '/Users/me/']) {
    await assert.rejects(h.previewSelects({ rawFolder: p, zipPath: '/a.zip' }), { message: '이 폴더는 원본 폴더로 쓸 수 없어요' }, p);
    assert.equal((await h.checkFolder(p)).exists, false);
  }
  // 외장 디스크 통째는 허용
  assert.ok((await h.previewSelects({ rawFolder: '/Volumes/SSD1', zipPath: '/a.zip' })).token);
});

test('정상 미리보기', async () => {
  const { h, calls } = make();
  const r = await h.previewSelects(ok);
  assert.equal(typeof r.token, 'string');
  assert.equal(r.selectDir, selectDirFor(ok.rawFolder));
  assert.deepEqual(calls.walk[0], [ok.rawFolder, r.selectDir]);
  assert.equal(r.plan.copies.length, 1);
});

test('copySelects: 위조 토큰 거부, 정상 토큰은 계획의 copies 그대로, 재사용 허용', async () => {
  const { h, calls } = make();
  await assert.rejects(h.copySelects('위조토큰', () => {}));
  assert.equal(calls.copy.length, 0);
  const { token, plan } = await h.previewSelects(ok);
  const r = await h.copySelects(token, () => {});
  assert.deepEqual(calls.copy[0], plan.copies);
  assert.equal(r.copied, 1);
  await h.copySelects(token, () => {});
  assert.equal(calls.copy.length, 2);
});

test('계획은 최근 5개만 보관', async () => {
  const { h } = make();
  const first = (await h.previewSelects(ok)).token;
  for (let i = 0; i < 5; i++) await h.previewSelects(ok);
  await assert.rejects(h.copySelects(first, () => {}));
});

test('duplicates가 있으면 token null', async () => {
  const { h } = make({ walkFiles: async () => ['/Volumes/SSD1/raw/a/30D2111.RAF', '/Volumes/SSD1/raw/b/30D2111.RAF'] });
  const r = await h.previewSelects(ok);
  assert.equal(r.token, null);
  assert.equal(r.plan.duplicates.length, 1);
});

test('checkFolder', async () => {
  const bad = make({ stat: async () => { throw new Error('x'); } }).h;
  assert.deepEqual(await bad.checkFolder('/Volumes/SSD1/a'), { exists: false, disk: 'SSD1' });
  assert.deepEqual(await make().h.checkFolder('/Volumes/SSD1/a'), { exists: true, disk: 'SSD1' });
  assert.deepEqual(await make().h.checkFolder('상대'), { exists: false, disk: null });
});

test('같은 토큰 동시 복사는 거부, 끝나면 다시 가능', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const { h, calls } = make({ copyAll: async (c) => { calls.copy.push(c); await gate; return { copied: [], alreadyThere: [], failed: null }; } });
  const { token } = await h.previewSelects(ok);
  const first = h.copySelects(token, () => {});
  await assert.rejects(h.copySelects(token, () => {}), { message: '이미 복사 중이에요' });
  release();
  await first;
  assert.equal(calls.copy.length, 1);
  await h.copySelects(token, () => {});
  assert.equal(calls.copy.length, 2);
});

const DENIED = "맥이 이 폴더 접근을 막았어요. 시스템 설정 → 개인정보 보호 및 보안 → 파일 및 폴더에서 '촬영 현황'을 허용해 주세요";
const eperm = (code = 'EPERM') => async () => { throw Object.assign(new Error('operation not permitted'), { code }); };

test('checkFolder: 접근 거부와 쓸 수 없는 폴더를 구분', async () => {
  assert.deepEqual(await make({ stat: eperm() }).h.checkFolder('/Volumes/SSD1/a'), { exists: false, disk: 'SSD1', denied: true });
  assert.deepEqual(await make({ stat: eperm('EACCES') }).h.checkFolder('/Users/me/raw'), { exists: false, disk: null, denied: true });
  assert.deepEqual(await make().h.checkFolder('/Users/me'), { exists: false, disk: null, forbidden: true });
  assert.deepEqual(await make().h.checkFolder('/Volumes'), { exists: false, disk: null, forbidden: true });
});

test('previewSelects: 접근 거부는 한국어 안내로', async () => {
  await assert.rejects(make({ stat: eperm() }).h.previewSelects(ok), { message: DENIED });
  for (const n of ['walkFiles', 'listNames', 'listZip']) {
    await assert.rejects(make({ [n]: eperm(n === 'listZip' ? 'EACCES' : 'EPERM') }).h.previewSelects(ok), { message: DENIED }, n);
  }
  // 다른 오류는 그대로
  await assert.rejects(make({ walkFiles: async () => { throw new Error('boom'); } }).h.previewSelects(ok), { message: 'boom' });
});

test('copySelects: 사진 수는 원본 확장자만 센다', async () => {
  const { h } = make({ copyAll: async () => ({ copied: ['30D2111.RAF', '30D2111.xmp', 'A.cr3'], alreadyThere: [], failed: null }) });
  const { token } = await h.previewSelects(ok);
  const r = await h.copySelects(token, () => {});
  assert.equal(r.copied, 3);
  assert.equal(r.photos, 2);
});
