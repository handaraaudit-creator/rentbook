// Desktop program ("main" mode): runs the data service inside the app, data stored on this computer. No browser, no open network port (loopback only).
// Later "connect" mode (colleague) = same app with RENTBOOK_URL / a saved server address instead of starting the local service.
const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const path = require('node:path'); const fs = require('node:fs'); const net = require('node:net');
if (!app.requestSingleInstanceLock()) app.quit();
let win = null;
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });   // opening the app twice just brings the window back
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
async function pdf(html) {
  const w = new BrowserWindow({ show: false, webPreferences: { offscreen: false } });
  const f = path.join(app.getPath('temp'), 'rb-' + Date.now() + '.html'); fs.writeFileSync(f, html);
  try { await w.loadFile(f); return await w.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true }); } finally { w.destroy(); fs.rmSync(f, { force: true }); }
}
app.whenReady().then(start).catch(e => { dialog.showErrorBox('دفتر الإيجارات', 'تعذّر تشغيل البرنامج:\n' + (e && e.stack || e)); app.quit(); });
async function start() {
  const data = process.env.RENTBOOK_DATA || path.join(app.getPath('documents'), 'دفتر الإيجارات - بيانات');   // visible, easy to copy/back up
  fs.mkdirSync(data, { recursive: true });
  const port = await freePort();
  Object.assign(process.env, { PORT: String(port), RENTBOOK_HOST: '127.0.0.1', RENTBOOK_DB: path.join(data, 'rentbook.db'), RENTBOOK_UPLOADS: path.join(data, 'uploads'), RENTBOOK_BACKUPS: path.join(data, 'backups') });
  global.rentbookPdf = pdf;
  require('../server/server.js');
  Menu.setApplicationMenu(null);
  const w = win = new BrowserWindow({ width: 1360, height: 860, minWidth: 1000, minHeight: 640, title: 'دفتر الإيجارات', show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  w.once('ready-to-show', () => w.show());
  w.webContents.setWindowOpenHandler(({ url }) => { if (/^http:\/\/127\.0\.0\.1:/.test(url)) return { action: 'allow' }; return { action: 'deny' }; });   // export links open in-app
  // Excel / JSON exports: ask where to save (defaults to Downloads), then offer to open the file
  w.webContents.session.on('will-download', (e, item) => {
    item.setSaveDialogOptions({ title: 'حفظ الملف', defaultPath: path.join(app.getPath('downloads'), item.getFilename()) });
    item.once('done', (ev, state) => { if (state === 'completed') shell.showItemInFolder(item.getSavePath()); });
  });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) { try { await fetch(`http://127.0.0.1:${port}/api/auth/status`); up = true; } catch { await new Promise(r => setTimeout(r, 150)); } }
  if (!up) throw new Error('الخدمة الداخلية لم تبدأ');
  await w.loadURL(`http://127.0.0.1:${port}/`);   // 127.0.0.1, not "localhost": on Windows localhost may resolve to IPv6 (::1) where nothing listens
  if (process.env.RENTBOOK_SELFTEST) {   // developer check only: screenshot the real window + render a PDF with the app's own engine
    const out = process.env.RENTBOOK_SELFTEST; await new Promise(r => setTimeout(r, 1500));
    fs.writeFileSync(path.join(out, 'login.png'), (await w.webContents.capturePage()).toPNG());
    const st = await w.webContents.executeJavaScript(`fetch('/api/auth/status').then(r=>r.json())`);
    fs.writeFileSync(path.join(out, 'sample.pdf'), await pdf('<html dir="rtl"><body style="font-family:sans-serif"><h1>اختبار PDF من داخل البرنامج</h1><p>دفتر الإيجارات</p></body></html>'));
    await w.webContents.executeJavaScript(`fetch('/api/auth/setup',{method:'POST',body:JSON.stringify(['أحمد','ahmed','demo-pass-123'])}).then(r=>r.json())`); await w.loadURL(`http://127.0.0.1:${port}/`); await new Promise(r => setTimeout(r, 2500));
    fs.writeFileSync(path.join(out, 'app.png'), (await w.webContents.capturePage()).toPNG());
    await w.webContents.executeJavaScript(`document.querySelector('nav a[data-v=admin]').click()`); await new Promise(r => setTimeout(r, 1200));
    fs.writeFileSync(path.join(out, 'admin.png'), (await w.webContents.capturePage()).toPNG());
    for (const v of ['tenants', 'tx', 'bank', 'vat']) { await w.webContents.executeJavaScript(`document.querySelector('nav a[data-v=${v}]').click()`); await new Promise(r => setTimeout(r, 1000)); fs.writeFileSync(path.join(out, v + '.png'), (await w.webContents.capturePage()).toPNG()); }
    fs.writeFileSync(path.join(out, 'status.json'), JSON.stringify(st)); app.quit();
  }
}
app.on('window-all-closed', () => app.quit());
