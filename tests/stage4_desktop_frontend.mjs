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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'stage4-'));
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
let id = 0; const pending = new Map(); const errors = [];
ws.addEventListener('message', e => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.text || 'exception');
  else if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error') errors.push(m.params.entry.text + ' ' + (m.params.entry.url || ''));
});
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalExpr = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.result?.exceptionDetails) return { evalError: res.result.exceptionDetails.text };
  return res.result?.result?.value;
};
await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: 'http://127.0.0.1:4199/' });

let metrics = null;
for (let i = 0; i < 50; i++) {
  await sleep(1000);
  const raw = await evalExpr(`window.__CAMPUS3D_APP__ ? JSON.stringify(window.__CAMPUS3D_APP__.getMetrics()) : null`);
  if (raw) {
    const m = JSON.parse(raw);
    if (m.triangles > 50000 && m.meshCount > 0) { metrics = m; break; }
  }
}
await sleep(2000);
const settled = JSON.parse(await evalExpr(`JSON.stringify({metrics: window.__CAMPUS3D_APP__.getMetrics(), lod: window.__CAMPUS3D_APP__.getRuntimeLodStats()})`));

const ui = JSON.parse(await evalExpr(`(() => {
  const text = document.body.innerText;
  const headings = [...document.querySelectorAll('h1,h2,h3,.panel-title,.card-title')].map(el => el.textContent.trim());
  return JSON.stringify({
    headings,
    hasLayer: text.includes('图层管理'),
    hasNav: text.includes('校园路径导航'),
    removed: ['属性与编辑','地标建筑标注','视角切换','光照与环境'].filter(s => text.includes(s)),
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  });
})()`));

const searches = JSON.parse(await evalExpr(`(() => {
  const app = window.__CAMPUS3D_APP__;
  const queries = ['东门','图书馆','南门','地铁3号线','地铁5号线','东北门','李文正图书馆','不存在的地方xyz'];
  const out = {};
  for (const q of queries) {
    out[q] = app.searchPlaces(q, 5).map(p => ({ id: p.id, name: p.name, buildingId: p.buildingId || null }));
  }
  return JSON.stringify(out);
})()`));

const routes = JSON.parse(await evalExpr(`(() => {
  const app = window.__CAMPUS3D_APP__;
  const pairs = [
    ['九龙湖校区东门','李文正图书馆'],
    ['计算机楼','软件楼'],
    ['教学楼2','圆形报告厅'],
    ['九龙湖校区南门','九龙湖校区北门'],
    ['地铁3号线·东大九龙湖校区站','地铁5号线·九龙湖南站'],
  ];
  const out = [];
  for (const [a,b] of pairs) {
    try {
      const r = app.planRoute(a, b);
      const fp = app.sampleRoamingTrajectory('first-person', 120);
      out.push({
        from: a, to: b, ok: true,
        start: r.start?.name, end: r.end?.name,
        totalDistanceM: r.totalDistanceM,
        points: r.pointsYUp ? r.pointsYUp.length : null,
        firstPerson: fp,
      });
    } catch (err) {
      out.push({ from: a, to: b, ok: false, error: String(err && err.message || err) });
    }
  }
  app.clearRoute();
  return JSON.stringify(out);
})()`));

await evalExpr(`document.getElementById('btn-reset-view')?.click()`);
await sleep(2000);
const afterReset = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getMetrics())`));
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('/workspace/campus-3d/tests/reports/stage4_desktop_frontend.png', Buffer.from(shot.result.data, 'base64'));

const report = { viewport: '1440x900', settled, ui, searches, routes, afterReset, errors };
fs.writeFileSync('/workspace/campus-3d/tests/reports/stage4_desktop_frontend.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
chrome.kill('SIGTERM');
