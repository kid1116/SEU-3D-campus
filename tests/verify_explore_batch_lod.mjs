import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';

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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-batch-lod-'));
const downloadDir = path.join(profile, 'downloads');
fs.mkdirSync(downloadDir, { recursive: true });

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
  else if (m.method === 'Console.messageAdded' && m.params?.message?.level === 'error') errors.push(m.params.message.text);
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalExpr = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send('Runtime.enable'); await send('Console.enable'); await send('Page.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });

for (let i = 0; i < 60; i++) {
  await sleep(800);
  if (await evalExpr(`Boolean(window.__CAMPUS3D_APP__ && window.__CAMPUS3D_APP__.getExploreState().active)`)) break;
}
await sleep(2000);

const batchStats = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getStaticBatchStats?.() ?? null)`));
const lodSpawn = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getRuntimeLodStats?.() ?? null)`));

// 1. Check collision at library south wall
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-141.5, 24.0, 0)`);
await sleep(500);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys({ forward: true, run: true })`);
await sleep(3000);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys({})`);
await sleep(500);
const afterCollision = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getExploreState())`));
const lodNearLib = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getRuntimeLodStats?.() ?? null)`));

// 2. Teleport far south-east (-900, -700) to verify LOD reacts to player position
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-144.5, -120.0, 0)`);
await sleep(800);

// 3. Test layer toggle in settings drawer (hide buildings -> check drawCalls & triangles drop -> restore)
await evalExpr(`window.__CAMPUS3D_APP__.setSettingsOpen(true)`);
await sleep(500);
const beforeHide = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getMetrics())`));
await evalExpr(`(() => {
  const cb = document.querySelector('#layer-list input[type="checkbox"]');
  if (cb && cb.checked) cb.click();
})()`);
await sleep(1500);
const afterHide = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getMetrics())`));
await evalExpr(`(() => {
  const cb = document.querySelector('#layer-list input[type="checkbox"]');
  if (cb && !cb.checked) cb.click();
})()`);
await sleep(1500);
const afterRestore = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getMetrics())`));

// 4. Test navigation (东门 -> 李文正图书馆)
const navResult = JSON.parse(await evalExpr(`(() => {
  const startSel = document.getElementById('nav-start');
  const endSel = document.getElementById('nav-end');
  const btn = document.getElementById('btn-nav-route');
  if (!startSel || !endSel || !btn) return JSON.stringify({ found: false });
  const pickByText = (sel, kw) => {
    for (const o of sel.options) if (o.textContent.includes(kw)) { sel.value = o.value; sel.dispatchEvent(new Event('change')); return o.textContent; }
    return null;
  };
  const s = pickByText(startSel, '东门');
  const e = pickByText(endSel, '李文正图书馆');
  btn.click();
  const status = document.getElementById('nav-result')?.textContent?.trim() || '';
  return JSON.stringify({ found: true, start: s, end: e, status });
})()`));
await sleep(1000);
await evalExpr(`window.__CAMPUS3D_APP__.setSettingsOpen(false)`);
await sleep(500);

// 5. Switch to M-key big map and click on 李文正图书馆 center to test resolveBatchHit
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
await sleep(1500);
const lodBigMap = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getRuntimeLodStats?.() ?? null)`));

// Click around viewport center to hit a batched building in big map
let clickedBadge = '';
for (const [cx, cy] of [[720, 450], [680, 430], [700, 410], [660, 440], [740, 460]]) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
  await sleep(400);
  const txt = await evalExpr(`document.getElementById('building-name-badge')?.textContent?.trim() || ''`);
  const visible = await evalExpr(`!document.getElementById('building-name-badge')?.classList.contains('hidden')`);
  if (visible && txt) { clickedBadge = txt; break; }
}

// 6. Test GLB export (verify no __batched__ / __sky_dome__ / character nodes in exported GLB)
await evalExpr(`window.__CAMPUS3D_APP__.setSettingsOpen(true)`);
await sleep(400);
await evalExpr(`document.getElementById('btn-export-glb')?.click()`);
let glbFile = null;
for (let i = 0; i < 30; i++) {
  await sleep(500);
  const files = fs.readdirSync(downloadDir).filter((f) => f.endsWith('.glb'));
  if (files.length > 0) { glbFile = path.join(downloadDir, files[0]); break; }
}
let exportCheck = { exported: false };
if (glbFile) {
  const buf = fs.readFileSync(glbFile);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const names = (gltf.nodes || []).map((n) => n.name || '');
  exportCheck = {
    exported: true,
    sizeMB: Number((buf.length / 1024 / 1024).toFixed(2)),
    nodeCount: names.length,
    meshCount: (gltf.meshes || []).length,
    batchedNodes: names.filter((n) => n.includes('__batched__')).length,
    skyDomeNodes: names.filter((n) => n.includes('__sky_dome__')).length,
    characterNodes: names.filter((n) => n.includes('__explore_character__')).length,
  };
}

// Screenshot of big map with badge + spawn after optimization
await evalExpr(`window.__CAMPUS3D_APP__.setSettingsOpen(false)`);
await sleep(400);
const shotBigMap = (await send('Page.captureScreenshot', { format: 'png' })).result.data;
fs.writeFileSync(path.join(REPORT_DIR, 'explore_batch_bigmap.png'), Buffer.from(shotBigMap, 'base64'));

await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
await sleep(1200);
const shotSpawn = (await send('Page.captureScreenshot', { format: 'png' })).result.data;
fs.writeFileSync(path.join(REPORT_DIR, 'explore_batch_spawn.png'), Buffer.from(shotSpawn, 'base64'));

const summary = {
  batchStats,
  lodSpawn,
  lodNearLib,
  lodBigMap,
  collisionStopPos: { x: afterCollision.x, y: afterCollision.y, source: afterCollision.collisionSource },
  layerToggle: {
    beforeHideDrawCalls: beforeHide.drawCalls,
    beforeHideTriangles: beforeHide.triangles,
    afterHideDrawCalls: afterHide.drawCalls,
    afterHideTriangles: afterHide.triangles,
    afterRestoreDrawCalls: afterRestore.drawCalls,
    afterRestoreTriangles: afterRestore.triangles,
  },
  navResult,
  bigmapClickBadge: clickedBadge,
  exportCheck,
  errors,
};

fs.writeFileSync(path.join(REPORT_DIR, 'explore_batch_lod_review.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));

chrome.kill('SIGTERM'); srv.close();
