// 셀렉 원본 판단 로직: 순수 함수만 (파일 I/O 없음).
const path = require('node:path');

const RAW_EXTS = ['.raf', '.cr3', '.cr2', '.nef', '.arw', '.dng', '.orf', '.rw2'];
const NAME_RE = /^(\d{3})_(.+)\.(jpe?g|png|tiff?|heic)$/i;

// macOS 파일명은 NFD일 수 있고 대소문자를 구분하지 않으므로 비교 키는 NFC+소문자.
const key = (s) => s.normalize('NFC').toLowerCase();

function parseSelectName(entry) {
  const parts = entry.split('/');
  const name = parts[parts.length - 1];
  if (entry.endsWith('/') || parts.includes('__MACOSX') || name.startsWith('.')) return { kind: 'ignore' };
  const m = NAME_RE.exec(name);
  return m ? { kind: 'ok', base: m[2] } : { kind: 'skip', name, reason: '이름 규칙과 다름' };
}

function selectDirFor(rawFolder) {
  const f = path.resolve(rawFolder);
  const parent = path.dirname(f);
  // /Volumes/<이름> 자체면 그 안에 만든다.
  return path.join(parent === '/Volumes' ? f : parent, '셀렉');
}

function diskNameOf(p) {
  const m = /^\/Volumes\/([^/]+)/.exec(p);
  return m ? m[1] : null;
}

function planCopy({ entries, files, selectDir, existing }) {
  const wanted = new Map(); // key -> 선택본에 적힌 첫 이름
  const skipped = [];
  for (const e of entries) {
    const r = parseSelectName(e);
    if (r.kind === 'skip') skipped.push({ name: r.name, reason: r.reason });
    else if (r.kind === 'ok' && !wanted.has(key(r.base))) wanted.set(key(r.base), r.base);
  }

  const dirKey = key(selectDir);
  const raws = new Map(); // key -> 원본 경로들
  const xmps = new Map(); // 폴더+key -> xmp 경로
  for (const f of files) {
    if (key(f).startsWith(dirKey + '/')) continue;
    const ext = path.extname(f);
    const stem = key(path.basename(f, ext));
    if (RAW_EXTS.includes(ext.toLowerCase())) {
      if (wanted.has(stem)) raws.set(stem, [...(raws.get(stem) || []), f]);
    } else if (ext.toLowerCase() === '.xmp') {
      xmps.set(key(path.dirname(f)) + '/' + stem, f);
    }
  }

  const duplicates = [];
  const copies = [];
  const alreadyThere = [];
  const have = new Set(existing.map(key));
  for (const [k, paths] of raws) {
    if (paths.length > 1) { duplicates.push({ base: wanted.get(k), paths }); continue; }
    const raw = paths[0];
    for (const from of [raw, xmps.get(key(path.dirname(raw)) + '/' + k)]) {
      if (!from) continue;
      const name = path.basename(from);
      if (have.has(key(name))) alreadyThere.push(name);
      else copies.push({ from, to: path.join(selectDir, name) });
    }
  }

  const missing = [...wanted].filter(([k]) => !raws.has(k)).map(([, b]) => b).sort();
  return {
    copies: duplicates.length ? [] : copies,
    missing,
    skipped,
    duplicates,
    alreadyThere: alreadyThere.sort(),
    total: wanted.size,
  };
}

module.exports = { RAW_EXTS, parseSelectName, selectDirFor, diskNameOf, planCopy };
