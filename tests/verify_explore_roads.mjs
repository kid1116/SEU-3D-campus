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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-roads-'));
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
const shot = async (name) => {
  const data = (await send('Page.captureScreenshot', { format: 'png' })).result.data;
  fs.writeFileSync(path.join(REPORT_DIR, name), Buffer.from(data, 'base64'));
};
const snap = async () => JSON.parse(await evalExpr(`(() => {
  const a = window.__CAMPUS3D_APP__;
  return JSON.stringify({
    metrics: a.getMetrics(),
    road: a.getRoadDetailStats ? a.getRoadDetailStats() : null,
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

// Wait until explore active AND roadDetails loaded
for (let i = 0; i < 80; i++) {
  await sleep(600);
  const ready = await evalExpr(`(() => {
    const a = window.__CAMPUS3D_APP__;
    if (!a || !a.getExploreState().active) return false;
    const r = a.getRoadDetailStats ? a.getRoadDetailStats() : null;
    return Boolean(r && (r.meshCount > 0 || r.markings > 0 || r.curbs > 0 || r.totalMeshes > 0));
  })()`);
  if (ready) break;
}
await sleep(2500);

// 1. Spawn view
const spawnView = await snap();
await shot('explore_road_spawn.png');

// 2. Intersection view (central avenue x road intersection near (-10, -280) or (75, -245) — let's pick a verified main intersection!)
// Let's inspect actual intersections from campus_scene.json? Better: use known main avenue spots:
// Central Avenue south-east of lawn: (72, -238) looking north toward (72, -190), and west-east avenue (-144.5, -260) looking east!
const spots = [
  ['intersection', 66.0, -252.0, 74.0, -210.0],
  ['avenue_sidewalk', 58.0, -225.0, 76.0, -195.0],
  ['building_paving', -255.0, 78.0, -224.0, 96.0],
  ['lakeside', -334.1, 154.0, -320.0, 136.0],
];
const views = { spawn: spawnView };
for (const [name, x, y, tx, ty] of spots) {
  const yaw = yawToward(x, y, tx, ty);
  await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(${x}, ${y}, ${yaw})`);
  await sleep(2000);
  views[name] = await snap();
  await shot(`explore_road_${name}.png`);
}

// 3. Back to spawn -> test walk, run, jump, zoom, collision
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-144.5, -120.0, 0)`);
await sleep(1000);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys(['KeyW'])`);
await sleep(1800);
const walk = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState())`));
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys(['KeyW', 'ShiftLeft'])`);
await sleep(1800);
const run = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState())`));
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys([])`);
await sleep(600);
await evalExpr(`window.__CAMPUS3D_APP__.triggerExploreJump()`);
let jumpMaxZ = 0;
let jumpLand = null;
for (let i = 0; i < 16; i++) {
  await sleep(300);
  const st = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getExploreState())`));
  if (st.z > jumpMaxZ) jumpMaxZ = st.z;
  jumpLand = { z: st.z, grounded: st.grounded, anim: st.animState };
}

// Collision at library south wall
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-141.5, 24.0, 0)`);
await sleep(500);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys(['KeyW', 'ShiftLeft'])`);
await sleep(3200);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys([])`);
await sleep(500);
const collision = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getExploreState())`));

// 4. Layer toggles: roads AND green (verify both hide and restore!)
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-144.5, -120.0, 0)`);
await sleep(800);
await evalExpr(`window.__CAMPUS3D_APP__.setSettingsOpen(true)`);
await sleep(500);
const beforeToggle = (await snap()).metrics;

// Toggle roads off -> check -> on
await evalExpr(`(() => {
  const boxes = [...document.querySelectorAll('#layer-list input[type="checkbox"]')];
  const hit = boxes.find((el) => /道路/.test(el.closest('label')?.textContent || el.parentElement?.textContent || ''));
  if (hit && hit.checked) hit.click();
})()`);
await sleep(1600);
const roadsOff = (await snap()).metrics;
await evalExpr(`(() => {
  const boxes = [...document.querySelectorAll('#layer-list input[type="checkbox"]')];
  const hit = boxes.find((el) => /道路/.test(el.closest('label')?.textContent || el.parentElement?.textContent || ''));
  if (hit && !hit.checked) hit.click();
})()`);
await sleep(1600);
const roadsOn = (await snap()).metrics;

// Toggle green off -> check vegetation ALSO hides! -> on
await evalExpr(`(() => {
  const boxes = [...document.querySelectorAll('#layer-list input[type="checkbox"]')];
  const hit = boxes.find((el) => /绿地/.test(el.closest('label')?.textContent || el.parentElement?.textContent || ''));
  if (hit && hit.checked) hit.click();
})()`);
await sleep(1600);
const greenOff = (await snap()).metrics;
await evalExpr(`(() => {
  const boxes = [...document.querySelectorAll('#layer-list input[type="checkbox"]')];
  const hit = boxes.find((el) => /绿地/.test(el.closest('label')?.textContent || el.parentElement?.textContent || ''));
  if (hit && !hit.checked) hit.click();
})()`);
await sleep(1600);
const greenOn = (await snap()).metrics;
await evalExpr(`window.__CAMPUS3D_APP__.setSettingsOpen(false)`);
await sleep(400);

// 5. Big map via toggleBigMap + real click on batched building
await evalExpr(`window.__CAMPUS3D_APP__.toggleBigMap()`);
await sleep(2200);
const bigmap = await snap();
await shot('explore_road_bigmap.png');
let bigmapBadge = '';
for (const [cx, cy] of [[720, 450], [680, 430], [700, 410], [660, 440], [740, 460]]) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', clickCount: 1 });
  await sleep(350);
  const txt = await evalExpr(`document.getElementById('building-name-badge')?.textContent?.trim() || ''`);
  const visible = await evalExpr(`!document.getElementById('building-name-badge')?.classList.contains('hidden')`);
  if (visible && txt) { bigmapBadge = txt; break; }
}
await evalExpr(`window.__CAMPUS3D_APP__.toggleBigMap()`);
await sleep(1000);

// 6. GLB export check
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
    roadDetailNodes: names.filter((n) => n.includes('__road_details__') || n.includes('__campus_ground_infill__')).length,
    vegetationNodes: names.filter((n) => n.toLowerCase().includes('vegetation') || n.includes('__veg')).length,
    skyDomeNodes: names.filter((n) => n.includes('__sky_dome__')).length,
    characterNodes: names.filter((n) => n.includes('__explore_character__')).length,
  };
}

const summary = {
  viewport: '1440x900',
  roadStats: spawnView.road,
  views: Object.fromEntries(Object.entries(views).map(([k, v]) => [k, {
    drawCalls: v.metrics.drawCalls,
    triangles: v.metrics.triangles,
    loadTimeMs: v.metrics.loadTimeMs,
    fps: v.metrics.fps,
  }])),
  bigmap: {
    mapOpen: bigmap.explore.mapOpen,
    drawCalls: bigmap.metrics.drawCalls,
    triangles: bigmap.metrics.triangles,
    badge: bigmapBadge,
  },
  controls: {
    walk: { anim: walk.player?.anim, speed: walk.speed_mps, y: walk.player?.y },
    run: { anim: run.player?.anim, speed: run.speed_mps, y: run.player?.y },
    jump: { maxZ: jumpMaxZ, land: jumpLand },
    collision: { x: collision.x, y: collision.y, source: collision.collisionSource },
  },
  layerToggles: {
    before: { drawCalls: beforeToggle.drawCalls, triangles: beforeToggle.triangles },
    roadsOff: { drawCalls: roadsOff.drawCalls, triangles: roadsOff.triangles },
    roadsOn: { drawCalls: roadsOn.drawCalls, triangles: roadsOn.triangles },
    greenOff: { drawCalls: greenOff.drawCalls, triangles: greenOff.triangles },
    greenOn: { drawCalls: greenOn.drawCalls, triangles: greenOn.triangles },
  },
  exportCheck,
  errors,
};

fs.writeFileSync(path.join(REPORT_DIR, 'explore_roads_review.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));

chrome.kill('SIGTERM'); srv.close();
