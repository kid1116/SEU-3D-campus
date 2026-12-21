import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  srv.on('error', reject);
});
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lod-reset-'));
const dl = fs.mkdtempSync(path.join(os.tmpdir(), 'lod-dl-'));
const chrome = spawn('/usr/bin/google-chrome', [
  '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  '--window-size=1440,900', '--use-gl=angle', '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--disable-dev-shm-usage',
  'about:blank',
], { stdio: 'ignore' });
let target;
for (let i = 0; i < 40; i++) {
  try { const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); target = list.find(p => p.type === 'page'); if (target) break; } catch {}
  await sleep(250);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener('open', r));
let id = 0; const pending = new Map();
ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalExpr = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  return res.result?.result?.value;
};
await send('Runtime.enable');
await send('Page.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl }).catch(() => {});
await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: 'http://127.0.0.1:4199/' });

async function state() {
  const raw = await evalExpr(`(() => {
    const app = window.__CAMPUS3D_APP__;
    if (!app || !app.getRuntimeLodStats) return null;
    const m = app.getMetrics();
    const lod = app.getRuntimeLodStats();
    const d = lod.distances || [];
    const panels = [...document.querySelectorAll('h2,h3,.panel-title,button')].map(el => el.textContent.trim()).filter(Boolean);
    return JSON.stringify({
      drawCalls: m.drawCalls, triangles: m.triangles, meshCount: m.meshCount, entityCount: m.entityCount,
      detailMeshes: lod.detailMeshes, hidden: lod.hidden,
      distanceMin: d.length ? d[d.length-1] : null,
      distanceMax: d.length ? d[0] : null,
      panels
    });
  })()`);
  return raw ? JSON.parse(raw) : null;
}
let settled = null;
for (let i = 0; i < 50; i++) {
  await sleep(1000);
  const s = await state();
  if (s && s.triangles > 50000) { settled = s; break; }
}
await sleep(2000);
const def = await state();

async function wheel(deltaY, n) {
  for (let i = 0; i < n; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 480, deltaX: 0, deltaY });
    await sleep(60);
  }
  await sleep(1600);
}
await wheel(900, 28);
const far = await state();

// export while far, details hidden from drawing only
await evalExpr(`document.getElementById('btn-export-glb')?.click() || [...document.querySelectorAll('button')].find(b => b.textContent.includes('导出 GLB'))?.click()`);
let exported = null;
for (let i = 0; i < 40; i++) {
  await sleep(1000);
  const files = fs.readdirSync(dl).filter(f => f.endsWith('.glb'));
  if (files.length) {
    const fp = path.join(dl, files[0]);
    const st = fs.statSync(fp);
    if (st.size > 1000) { exported = { name: files[0], size: st.size, path: fp }; break; }
  }
}

await evalExpr(`document.getElementById('btn-reset-view')?.click()`);
await sleep(2500);
const reset = await state();
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/workspace/campus-3d/tests/reports/stage3_lod_desktop_reset.png', Buffer.from(shot.result.data, 'base64'));

const sel = await evalExpr(`(() => {
  const app = window.__CAMPUS3D_APP__;
  app.selectByFeatureId('osm:way/300020024');
  return JSON.stringify({ partCount: app.getSelectedPartCount(), metrics: app.getMetrics(), lod: { detailMeshes: app.getRuntimeLodStats().detailMeshes, hidden: app.getRuntimeLodStats().hidden } });
})()`);
await sleep(1500);
const afterSel = await state();

const report = { default: def, far, exported, reset, selection: sel ? JSON.parse(sel) : null, afterSelect: afterSel, downloadDir: dl };
fs.writeFileSync('/workspace/campus-3d/tests/reports/stage3_lod_desktop_reset.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
chrome.kill('SIGTERM');
