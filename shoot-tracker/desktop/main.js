const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('node:path');
const { createHandlers, isAllowedUrl } = require('./handlers');

const PLACEHOLDER = 'YOUR-DASHBOARD';
const url = process.env.STUDIO_DASHBOARD_URL || require('./config.json').dashboardUrl;
// http/https만 신뢰한다(그 밖은 origin이 'null'이 될 수 있다).
const origin = (() => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.origin : ''; } catch { return ''; } })();

const openExternal = (u) => { if (/^https?:\/\//i.test(u)) shell.openExternal(u); };

function senderOk(event) {
  try { return new URL(event.senderFrame.url).origin === origin; } catch { return false; }
}

app.whenReady().then(() => {
  if (!origin || url.includes(PLACEHOLDER)) {
    console.log('dashboardUrl이 비어 있음: desktop/config.json을 채우고 npm run dist로 다시 만드세요.');
    dialog.showErrorBox('촬영 현황', '대시보드 주소가 설정되지 않은 설치 파일이에요. 관리자에게 주소를 넣어 다시 만든 설치 파일을 받아 주세요.');
    return app.quit();
  }

  const h = createHandlers();
  const guard = (fn) => async (event, ...args) => {
    if (!senderOk(event)) throw new Error('허용되지 않은 요청이에요');
    return fn(event, ...args);
  };
  const pick = (props, filters) => async (e) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), { properties: props, filters });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  };
  ipcMain.handle('pickFolder', guard(pick(['openDirectory'])));
  ipcMain.handle('pickZip', guard(pick(['openFile'], [{ name: 'zip', extensions: ['zip'] }])));
  ipcMain.handle('checkFolder', guard((e, p) => h.checkFolder(p)));
  ipcMain.handle('previewSelects', guard((e, a) => h.previewSelects(a)));
  ipcMain.handle('copySelects', guard((e, token) =>
    h.copySelects(token, (done, total) => e.sender.send('select-progress', token, done, total))));

  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    title: '촬영 현황',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      additionalArguments: ['--studio-origin=' + origin],
    },
  });
  const block = (e, u) => { if (!isAllowedUrl(u, origin)) { e.preventDefault(); openExternal(u); } };
  win.webContents.on('will-navigate', block);
  win.webContents.on('will-redirect', block);
  win.webContents.on('will-frame-navigate', (e) => block(e, e.url));
  win.webContents.setWindowOpenHandler(({ url: u }) => { openExternal(u); return { action: 'deny' }; });
  win.loadURL(url);
});

app.on('window-all-closed', () => app.quit());
