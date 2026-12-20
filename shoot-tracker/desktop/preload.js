// sandbox 프리로드: electron 모듈만 쓸 수 있다.
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const arg = process.argv.find((a) => a.startsWith('--studio-origin='));
const origin = arg && arg.slice('--studio-origin='.length);

if (origin && location.origin === origin) {
  contextBridge.exposeInMainWorld('studioDesktop', {
    pickFolder: () => ipcRenderer.invoke('pickFolder'),
    pickZip: () => ipcRenderer.invoke('pickZip'),
    pathForFile: (file) => webUtils.getPathForFile(file),
    checkFolder: (p) => ipcRenderer.invoke('checkFolder', p),
    previewSelects: (args) => ipcRenderer.invoke('previewSelects', args),
    copySelects: (token, onProgress) => {
      const fn = (e, t, done, total) => { if (t === token && typeof onProgress === 'function') onProgress(done, total); };
      ipcRenderer.on('select-progress', fn);
      return ipcRenderer.invoke('copySelects', token).finally(() => ipcRenderer.removeListener('select-progress', fn));
    },
  });
}
