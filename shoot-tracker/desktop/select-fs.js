// 파일 I/O. 원본(from)은 읽기 전용: 쓰기·이름 변경·삭제는 대상 폴더의 .part와 to에만 한다.
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileP = promisify(execFile);

// zipinfo는 한글 이름을 '?'로 깨뜨려서(macOS 3.00) 같은 맥 기본 도구인 bsdtar로 읽는다.
async function listZip(zipPath) {
  try {
    const fh = await fs.open(zipPath, 'r');
    const magic = Buffer.alloc(4);
    try { await fh.read(magic, 0, 4, 0); } finally { await fh.close(); }
    if (!['504b0304', '504b0506'].includes(magic.toString('hex'))) throw new Error('not zip');
    const { stdout } = await execFileP('/usr/bin/bsdtar', ['-tf', zipPath], { env: { ...process.env, LC_ALL: 'en_US.UTF-8' }, maxBuffer: 64 * 1024 * 1024 });
    return stdout.split('\n').filter(Boolean).map((s) => s.normalize('NFC'));
  } catch (err) {
    if (err.code === 'EPERM' || err.code === 'EACCES') throw err; // 접근 거부는 handlers가 안내한다
    const e = new Error('zip 파일만 읽을 수 있어요');
    e.code = 'ZIP_ONLY';
    throw e;
  }
}

async function walkFiles(root, excludeDir) {
  const norm = (x) => path.resolve(x).normalize('NFC'); // 외장 디스크는 NFD 이름을 줄 수 있다
  const skip = norm(excludeDir);
  const out = [];
  async function walk(dir) {
    for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (norm(p) !== skip) await walk(p);
      } else if (ent.isFile()) out.push(p); // 심볼릭 링크는 isFile()이 false
    }
  }
  await walk(path.resolve(root));
  return out;
}

async function listNames(dir) {
  try {
    return await fs.readdir(dir);
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

const exists = (p) => fs.access(p).then(() => true, () => false);

async function copyAll(copies, onProgress) {
  const copied = [];
  const alreadyThere = [];
  let failed = null;
  for (let i = 0; i < copies.length; i++) {
    const { from, to } = copies[i];
    const name = path.basename(to);
    const part = path.join(path.dirname(to), '.' + name + '.part');
    try {
      await fs.mkdir(path.dirname(to), { recursive: true });
      if (await exists(to)) alreadyThere.push(name);
      else {
        // 임시 파일로 복사한 뒤 이름을 바꿔서, 중간에 끊긴 불완전한 파일이 `to`에 남지 않게 한다.
        // shortcut: exists→rename 사이 경쟁은 막지 않음(셀렉 폴더는 이 앱만 쓴다).
        await fs.copyFile(from, part);
        await fs.rename(part, to);
        copied.push(name);
      }
    } catch (e) {
      await fs.rm(part, { force: true }).catch(() => {});
      failed = { name, error: e.message };
      break;
    }
    onProgress(i + 1, copies.length);
  }
  return { copied, alreadyThere, failed };
}

module.exports = { listZip, walkFiles, listNames, copyAll };
