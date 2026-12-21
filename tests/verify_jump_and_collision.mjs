import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';

const DIST_DIR = '/workspace/campus-3d-explore/app/dist';
const REPORT_DIR = '/workspace/campus-3d-explore/tests/reports';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.glb': 'model/gltf-binary', '.svg': 'image/svg+xml' };

const srv = http.createServer((req, res) => {
  const u = decodeURIComponent((req.url || '/').split('?')[0]);
  const fp = path.join(DIST_DIR, u === '/' ? 'index.html' : u);
  if (!fp.startsWith(DIST_DIR) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(res);
});
const httpPort = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const cdpPort = await new Promise((resolve, reject) => {
  const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on('error', reject);
});
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-jc-'));
const chrome = spawn('/usr/bin/google-chrome', [
  '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
  '--window-size=1440,900', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist', '--no-sandbox', '--disable-dev-shm-usage', 'about:blank',
], { stdio: 'ignore' });

let target;
for (let i = 0; i < 40; i++) {
  try { target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((p) => p.type === 'page'); if (target) break; } catch {}
  await sleep(250);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map();
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalExpr = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });

for (let i = 0; i < 50; i++) {
  await sleep(800);
  if (await evalExpr(`Boolean(window.__CAMPUS3D_APP__ && window.__CAMPUS3D_APP__.getExploreState().active)`)) break;
}
await sleep(1500);

// 1. Jump test: trigger jump, poll until airborne (z > 0.25), snap, then poll until landed
await evalExpr(`window.__CAMPUS3D_APP__.triggerExploreJump()`);
let maxZ = 0, airState = null;
for (let i = 0; i < 20; i++) {
  await sleep(300);
  const st = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getExploreState())`));
  if (st.z > maxZ) { maxZ = st.z; airState = st; }
  if (st.z > 0.35 && !fs.existsSync(path.join(REPORT_DIR, 'explore_jump_midair.png'))) {
    const cap = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(REPORT_DIR, 'explore_jump_midair.png'), Buffer.from(cap.result.data, 'base64'));
  }
  if (maxZ > 0.2 && st.grounded && st.animState === 'idle') {
    console.log('JUMP_RESULT', JSON.stringify({ maxZ, airState, landedState: st }));
    break;
  }
}

// 2. Building collision test: start 6m south of Library south wall (ENU y ≈ 34.7 -> start at y = 26.0, x = -141.5), sprint north (yaw = 0)
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-141.5, 26.0, 0)`);
await sleep(500);
const before = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getExploreState())`));
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys(['KeyW', 'ShiftLeft'])`);
const trace = [];
for (let i = 0; i < 12; i++) {
  await sleep(800);
  const st = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getExploreState())`));
  trace.push({ t: i, x: st.x, y: st.y, speed: st.speed });
}
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys([])`);
console.log('COLLISION_RESULT', JSON.stringify({ before: { x: before.x, y: before.y }, trace }));

chrome.kill('SIGTERM'); srv.close();
