const { app, BrowserWindow } = require('electron'); const path = require('path');
app.setPath('userData', path.join(__dirname, 'results/.profile-dbg'));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 900, height: 600, show: false, webPreferences: { preload: path.join(__dirname, 'dist/preload.cjs') } });
  await win.loadFile('dist/index.html');
  console.log('T3', await win.webContents.executeJavaScript(`(async()=>{await trial.ready; try { await trial.open('t3', {cols:80,rows:24}); return 'opened '+Object.getOwnPropertyNames(Object.getPrototypeOf(trial.engines[0].term)).join(' ') } catch(e) { return e.stack } })()`));
  await win.reload(); await new Promise(r => setTimeout(r, 1500));
  console.log('A11Y', await win.webContents.executeJavaScript(`(async()=>{await trial.ready; await trial.open('xterm', {cols:80,rows:24,screenReader:true}); const e=trial.engines[0]; e.write('read me'); await trial.sleep(500); const n=document.querySelector('.xterm-accessibility'); return [e.box.contains(n), e.box.className, e.box.querySelectorAll('[role=list]').length, n?.textContent.slice(0,30), n?.innerText]})()`));
  app.exit(0);
});
