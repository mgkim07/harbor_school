// IPC 처리 로직. electron을 require하지 않는다(테스트가 Node만으로 돈다).
const path = require('node:path');
const os = require('node:os');
const fsp = require('node:fs/promises');
const crypto = require('node:crypto');
const { RAW_EXTS, selectDirFor, diskNameOf, planCopy } = require('./select-core');

const KEEP = 5;
const nfc = (s) => path.resolve(s).normalize('NFC');
const fail = (m) => Promise.reject(new Error(m));
// macOS 개인정보 보호(파일 및 폴더)가 막으면 EPERM/EACCES가 난다.
const isDenied = (e) => !!e && (e.code === 'EPERM' || e.code === 'EACCES');
const DENIED_MSG = "맥이 이 폴더 접근을 막았어요. 시스템 설정 → 개인정보 보호 및 보안 → 파일 및 폴더에서 '촬영 현황'을 허용해 주세요";
const mapDenied = (e) => { throw isDenied(e) ? new Error(DENIED_MSG) : e; };

function isAllowedUrl(url, dashboardOrigin) {
  try { return new URL(url).origin === dashboardOrigin; } catch { return false; }
}

function createHandlers(deps = {}) {
  const d = {
    stat: fsp.stat,
    randomUUID: crypto.randomUUID,
    homedir: os.homedir,
    ...deps,
  };
  // select-fs는 Node 기본 모듈만 쓰지만 가짜를 주입하는 테스트에선 불필요하므로 늦게 읽는다.
  const fsx = () => (d._fs ||= require('./select-fs'));
  const io = (n) => d[n] || fsx()[n];
  const running = new Set(); // 복사 중인 토큰
  const plans = new Map(); // token -> plan (삽입 순서 = 오래된 순)

  const isAbs = (p) => typeof p === 'string' && path.isAbsolute(p);
  const forbidden = (p) => {
    const r = nfc(p);
    return ['/', '/Volumes', '/Users', nfc(d.homedir())].includes(r);
  };
  // 접근이 막히면 'denied', 없으면 false
  const isDir = async (p) => { try { return (await d.stat(p)).isDirectory(); } catch (e) { return isDenied(e) ? 'denied' : false; } };

  async function checkFolder(p) {
    if (!isAbs(p)) return { exists: false, disk: null };
    const disk = diskNameOf(p);
    if (forbidden(p)) return { exists: false, disk, forbidden: true };
    const r = await isDir(p);
    return r === 'denied' ? { exists: false, disk, denied: true } : { exists: r, disk };
  }

  async function previewSelects({ rawFolder, zipPath } = {}) {
    if (!isAbs(rawFolder) || !isAbs(zipPath)) return fail('경로가 올바르지 않아요');
    if (!/\.zip$/i.test(zipPath)) return fail('zip 파일만 읽을 수 있어요');
    if (forbidden(rawFolder)) return fail('이 폴더는 원본 폴더로 쓸 수 없어요');
    const dir = await isDir(rawFolder);
    if (dir === 'denied') return fail(DENIED_MSG);
    if (!dir) return fail('원본 폴더를 찾을 수 없어요');
    const selectDir = selectDirFor(rawFolder);
    const entries = await io('listZip')(zipPath).catch(mapDenied);
    const files = await io('walkFiles')(rawFolder, selectDir).catch(mapDenied);
    const existing = await io('listNames')(selectDir).catch(mapDenied);
    const plan = planCopy({ entries, files, selectDir, existing });
    if (plan.duplicates.length) return { token: null, selectDir, plan };
    const token = d.randomUUID();
    plans.set(token, plan);
    while (plans.size > KEEP) plans.delete(plans.keys().next().value);
    return { token, selectDir, plan };
  }

  async function copySelects(token, onProgress = () => {}) {
    const plan = plans.get(token);
    if (!plan) return fail('복사 계획을 찾을 수 없어요. 다시 확인해 주세요');
    if (running.has(token)) return fail('이미 복사 중이에요');
    running.add(token);
    let r;
    try { r = await io('copyAll')(plan.copies, onProgress); } finally { running.delete(token); }
    const photos = r.copied.filter((n) => RAW_EXTS.includes(path.extname(n).toLowerCase())).length;
    return { copied: r.copied.length, photos, alreadyThere: r.alreadyThere, failed: r.failed };
  }

  return { checkFolder, previewSelects, copySelects };
}

module.exports = { createHandlers, isAllowedUrl };
