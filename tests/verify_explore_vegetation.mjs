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
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-veg-'));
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
const key = async (k, code, vk) => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
};
const shot = async (name) => {
  const data = (await send('Page.captureScreenshot', { format: 'png' })).result.data;
  fs.writeFileSync(path.join(REPORT_DIR, name), Buffer.from(data, 'base64'));
};
const snap = async () => JSON.parse(await evalExpr(`(() => {
  const a = window.__CAMPUS3D_APP__;
  return JSON.stringify({
    metrics: a.getMetrics(),
    veg: a.getVegetationStats ? a.getVegetationStats() : null,
    lod: a.getRuntimeLodStats ? a.getRuntimeLodStats() : null,
    explore: a.getExploreState(),
  });
})()`));

function yawToward(x, y, tx, ty) {
  const fx = tx - x, fy = ty - y;
  const n = Math.hypot(fx, fy) || 1;
  return Math.atan2(-(fx / n), fy / n);
}

await send('Runtime.enable'); await send('Console.enable'); await send('Page.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });
for (let i = 0; i < 80; i++) {
  await sleep(700);
  if (await evalExpr(`Boolean(window.__CAMPUS3D_APP__ && window.__CAMPUS3D_APP__.getExploreState().active)`)) break;
}
await sleep(2500);

const views = {};
views.spawn = await snap();
await shot('explore_veg_spawn.png');

const spots = [
  ['roadside', 71.83, -222.0, 71.83, -204.04],
  ['building', -224.47, 78.0, -224.47, 96.15],
  ['lakeside', -334.1, 118.0, -334.1, 136.1],
];
for (const [name, x, y, tx, ty] of spots) {
  const yaw = yawToward(x, y, tx, ty);
  await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(${x}, ${y}, ${yaw})`);
  await sleep(1800);
  views[name] = await snap();
  views[name].teleport = { x, y, yaw: Number(yaw.toFixed(3)), lookAt: [tx, ty] };
  await shot(`explore_veg_${name}.png`);
}

// back to spawn
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-144.5, -120.0, 0)`);
await sleep(1200);

// movement
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys({ forward: true })`);
await sleep(1600);
const walk = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState())`));
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys({ forward: true, run: true })`);
await sleep(1600);
const run = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState())`));
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys({})`);
await sleep(800);
await evalExpr(`window.__CAMPUS3D_APP__.triggerExploreJump()`);
const jumpTrace = [];
for (let i = 0; i < 18; i++) {
  await sleep(350);
  const st = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getExploreState())`));
  jumpTrace.push({ z: st.z, grounded: st.grounded, anim: st.animState });
}
const jumpMax = Math.max(...jumpTrace.map((j) => j.z));
const jumpLanded = jumpTrace[jumpTrace.length - 1];

// zoom
await evalExpr(`window.__CAMPUS3D_APP__.setExploreCameraDistance(2.6)`);
await sleep(400);
const zoomNear = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState())`));
await evalExpr(`window.__CAMPUS3D_APP__.setExploreCameraDistance(14)`);
await sleep(400);
const zoomFar = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState())`));
await evalExpr(`window.__CAMPUS3D_APP__.setExploreCameraDistance(5.8)`);

// collision
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-141.5, 24.0, 0)`);
await sleep(500);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys({ forward: true, run: true })`);
await sleep(3500);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys({})`);
await sleep(600);
const collision = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getExploreState())`));

// green layer
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-144.5, -120.0, 0)`);
await sleep(800);
await evalExpr(`window.__CAMPUS3D_APP__.setSettingsOpen(true)`);
await sleep(500);
const layers = JSON.parse(await evalExpr(`(() => {
  const items = [...document.querySelectorAll('#layer-list label, #layer-list li')].map((el) => el.textContent.trim());
  const boxes = [...document.querySelectorAll('#layer-list input[type="checkbox"]')].map((el) => ({
    checked: el.checked, label: (el.closest('label')?.textContent || el.parentElement?.textContent || '').trim(),
  }));
  return JSON.stringify({ items, boxes });
})()`));
const beforeHide = await snap();
const hid = await evalExpr(`(() => {
  const boxes = [...document.querySelectorAll('#layer-list input[type="checkbox"]')];
  const hit = boxes.find((el) => /绿|植被/.test(el.closest('label')?.textContent || el.parentElement?.textContent || ''));
  if (!hit) return 'missing';
  if (hit.checked) hit.click();
  return (hit.closest('label')?.textContent || '').trim();
})()`);
await sleep(1600);
const afterHide = await snap();
await shot('explore_veg_green_off.png');
await evalExpr(`(() => {
  const boxes = [...document.querySelectorAll('#layer-list input[type="checkbox"]')];
  const hit = boxes.find((el) => /绿|植被/.test(el.closest('label')?.textContent || el.parentElement?.textContent || ''));
  if (hit && !hit.checked) hit.click();
})()`);
await sleep(1600);
const afterRestore = await snap();
await evalExpr(`window.__CAMPUS3D_APP__.setSettingsOpen(false)`);
await sleep(400);

// big map
await key('m', 'KeyM', 77);
await sleep(1800);
const bigmap = await snap();
await shot('explore_veg_bigmap.png');
let badge = '';
for (const [cx, cy] of [[720, 450], [680, 430], [700, 410], [660, 440], [740, 460], [640, 400]]) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
  await sleep(350);
  const txt = await evalExpr(`document.getElementById('building-name-badge')?.textContent?.trim() || ''`);
  const visible = await evalExpr(`(() => { const el = document.getElementById('building-name-badge'); return Boolean(el && !el.classList.contains('hidden') && getComputedStyle(el).display !== 'none'); })()`);
  if (visible && txt) { badge = txt; break; }
}
await key('m', 'KeyM', 77);
await sleep(900);

// export
await evalExpr(`window.__CAMPUS3D_APP__.setSettingsOpen(true)`);
await sleep(400);
await evalExpr(`document.getElementById('btn-export-glb')?.click()`);
let glbFile = null;
for (let i = 0; i < 40; i++) {
  await sleep(500);
  const files = fs.readdirSync(downloadDir).filter((f) => f.endsWith('.glb'));
  if (files.length) { glbFile = path.join(downloadDir, files[0]); break; }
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
    vegetationNodes: names.filter((n) => n.toLowerCase().includes('vegetation') || n.includes('__veg')).length,
    skyDomeNodes: names.filter((n) => n.includes('__sky_dome__')).length,
    characterNodes: names.filter((n) => n.includes('character') || n.includes('__explore')).length,
  };
}

const summary = {
  viewport: '1440x900',
  views: Object.fromEntries(Object.entries(views).map(([k, v]) => [k, {
    drawCalls: v.metrics.drawCalls,
    triangles: v.metrics.triangles,
    loadTimeMs: v.metrics.loadTimeMs,
    fps: v.metrics.fps,
    veg: v.veg,
    pos: { x: v.explore.x, y: v.explore.y, yawDeg: v.explore.yawDeg },
    teleport: v.teleport || null,
  }])),
  walk: { anim: walk.player?.anim, speed: walk.speed_mps, y: walk.player?.y },
  run: { anim: run.player?.anim, speed: run.speed_mps, y: run.player?.y },
  jump: { maxZ: jumpMax, landed: jumpLanded },
  zoom: { near: zoomNear.camera?.distance_m, far: zoomFar.camera?.distance_m },
  collision: { x: collision.x, y: collision.y, source: collision.collisionSource },
  layers,
  greenToggleLabel: hid,
  greenToggle: {
    before: { drawCalls: beforeHide.metrics.drawCalls, triangles: beforeHide.metrics.triangles, veg: beforeHide.veg },
    hidden: { drawCalls: afterHide.metrics.drawCalls, triangles: afterHide.metrics.triangles, veg: afterHide.veg },
    restored: { drawCalls: afterRestore.metrics.drawCalls, triangles: afterRestore.metrics.triangles, veg: afterRestore.veg },
  },
  bigmap: {
    drawCalls: bigmap.metrics.drawCalls,
    triangles: bigmap.metrics.triangles,
    mapOpen: bigmap.explore.mapOpen,
    veg: bigmap.veg,
    badge,
  },
  exportCheck,
  errors,
};
fs.writeFileSync(path.join(REPORT_DIR, 'explore_vegetation_review.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
chrome.kill('SIGTERM'); srv.close();
