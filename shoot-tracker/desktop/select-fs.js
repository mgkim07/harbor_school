// 파일 I/O. 원본(from)은 읽기 전용: 복사는 COPYFILE_EXCL로만 한다.
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const execFileP = promisify(execFile);

// zipinfo는 한글 이름을 '?'로 깨뜨려서(macOS 3.00) 같은 맥 기본 도구인 bsdtar로 읽는다.
async function listZip(zipPath) {
  try {
    const fh = await fs.open(zipPath, 'r');
    const magic = Buffer.alloc(2);
    try { await fh.read(magic, 0, 2, 0); } finally { await fh.close(); }
    if (magic.toString() !== 'PK') throw new Error('not zip');
    const { stdout } = await execFileP('/usr/bin/bsdtar', ['-tf', zipPath], { env: { ...process.env, LC_ALL: 'en_US.UTF-8' }, maxBuffer: 64 * 1024 * 1024 });
    return stdout.split('\n').filter(Boolean).map((s) => s.normalize('NFC'));
  } catch {
    const e = new Error('zip 파일만 읽을 수 있어요');
    e.code = 'ZIP_ONLY';
    throw e;
  }
}

async function walkFiles(root, excludeDir) {
  const skip = path.resolve(excludeDir);
  const out = [];
  async function walk(dir) {
    for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
      if (ent.name.startsWith('.')) continue;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (path.resolve(p) !== skip) await walk(p);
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

async function copyAll(copies, onProgress) {
  const copied = [];
  const alreadyThere = [];
  let failed = null;
  for (let i = 0; i < copies.length; i++) {
    const { from, to } = copies[i];
    const name = path.basename(to);
    try {
      await fs.mkdir(path.dirname(to), { recursive: true });
      await fs.copyFile(from, to, constants.COPYFILE_EXCL);
      copied.push(name);
    } catch (e) {
      if (e.code === 'EEXIST') alreadyThere.push(name);
      else {
        failed = { name, error: e.message };
        break;
      }
    }
    onProgress(i + 1, copies.length);
  }
  return { copied, alreadyThere, failed };
}

module.exports = { listZip, walkFiles, listNames, copyAll };
