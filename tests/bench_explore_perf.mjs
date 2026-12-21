import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';

const label = process.argv[2] || 'baseline';
const DIST_DIR = '/workspace/campus-3d-explore/app/dist';
const REPORT_DIR = '/workspace/campus-3d-explore/tests/reports';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary', '.svg': 'image/svg+xml', '.png': 'image/png',
};

const srv = http.createServer((req, res) => {
  const u = decodeURIComponent((req.url || '/').split('?')[0]);
  const fp = path.join(DIST_DIR, u === '/' ? 'index.html' : u);
  if (!fp.startsWith(DIST_DIR) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
    res.writeHead(404); res.end(); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(res);
});
const httpPort = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const cdpPort = await new Promise((resolve, reject) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  s.on('error', reject);
});
const profile = fs.mkdtempSync(path.join(os.tmpdir(), `explore-bench-${label}-`));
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
let id = 0; const pending = new Map(); const errors = [];
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.text || 'exception');
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalExpr = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });

for (let i = 0; i < 60; i++) {
  await sleep(800);
  if (await evalExpr(`Boolean(window.__CAMPUS3D_APP__ && window.__CAMPUS3D_APP__.getExploreState().active)`)) break;
}
await sleep(2500);

const readSnap = async () => JSON.parse(await evalExpr(`(() => {
  const a = window.__CAMPUS3D_APP__;
  return JSON.stringify({
    metrics: a.getMetrics(),
    lod: typeof a.getRuntimeLodStats === 'function' ? a.getRuntimeLodStats() : null,
    explore: a.getExploreState(),
  });
})()`));

// 1. Third-person spawn view
const spawnSnap = await readSnap();

// 2. M-key big map overview
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
await sleep(2000);
const bigmap = await readSnap();

// Return to explore
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
await sleep(1000);

const out = {
  label,
  viewport: '1440x900',
  renderer: 'headless-chrome-angle-swiftshader',
  spawn: {
    drawCalls: spawnSnap.metrics.drawCalls,
    triangles: spawnSnap.metrics.triangles,
    fps: spawnSnap.metrics.fps,
    loadTimeMs: spawnSnap.metrics.loadTimeMs,
    objectCount: spawnSnap.metrics.objectCount,
    lod: spawnSnap.lod ? { detailMeshes: spawnSnap.lod.detailMeshes, hidden: spawnSnap.lod.hidden } : null,
  },
  bigmap: {
    drawCalls: bigmap.metrics.drawCalls,
    triangles: bigmap.metrics.triangles,
    fps: bigmap.metrics.fps,
    objectCount: bigmap.metrics.objectCount,
    lod: bigmap.lod ? { detailMeshes: bigmap.lod.detailMeshes, hidden: bigmap.lod.hidden } : null,
  },
  errors,
};

fs.writeFileSync(path.join(REPORT_DIR, `explore_perf_${label}.json`), JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out, null, 2));

chrome.kill('SIGTERM'); srv.close();
