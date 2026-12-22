import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';

const ROOT = '/workspace/campus-3d-explore';
const DIST_DIR = path.join(ROOT, 'app/dist');
const REPORT_DIR = path.join(ROOT, 'tests/reports');
fs.mkdirSync(REPORT_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
};

const veg = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/processed/vegetation.json'), 'utf8'));
const streetTrees = veg.instances.filter((i) => i.species === 'street_tree');
// Pick an isolated street tree near central avenue / spawn
streetTrees.sort((a, b) => {
  const da = Math.hypot(a.position[0] - (-185), a.position[1] - 180);
  const db = Math.hypot(b.position[0] - (-185), b.position[1] - 180);
  return da - db;
});
const targetTree = streetTrees[0];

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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-collision-'));
const chrome = spawn('/usr/bin/google-chrome', [
  '--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`,
  '--window-size=1440,900', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist', '--no-sandbox', '--disable-dev-shm-usage', 'about:blank',
], { stdio: 'ignore' });

let target;
for (let i = 0; i < 40; i++) {
  try {
    target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((p) => p.type === 'page');
    if (target) break;
  } catch {}
  await sleep(250);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0;
const pending = new Map();
const errors = [];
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
const waitFrames = async (n = 3) => {
  await evalExpr(`new Promise((resolve) => {
    let k = 0;
    const step = () => { if (++k >= ${n}) resolve(true); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  })`);
};
const getDebug = async () => JSON.parse(await evalExpr(`JSON.stringify({
  explore: window.__CAMPUS3D_APP__.getExploreState(),
  dbg: window.__CAMPUS3D_APP__.getCollisionDebug(),
  metrics: window.__CAMPUS3D_APP__.getMetrics()
})`));

await send('Page.enable');
await send('Runtime.enable');
await send('Console.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });

// Wait until scene, vegetation, road details, and trunk colliders are ready
for (let i = 0; i < 80; i++) {
  const ready = await evalExpr(`(() => {
    const a = window.__CAMPUS3D_APP__;
    if (!a || !a.getCollisionDebug) return false;
    const d = a.getCollisionDebug();
    const s = a.getExploreState();
    return s.active && d.trunkCount > 0 && d.obstacleCount > 200;
  })()`);
  if (ready) break;
  await sleep(500);
}
await waitFrames(4);

const report = {
  timestamp: new Date().toISOString(),
  errors: [],
  spawn: null,
  bigmap: null,
  surfaceGrounding: [],
  lawnJump: null,
  zhishanStairs: null,
  gymStairs: null,
  treeTrunk: null,
  libraryWall: null,
};

// 1. Spawn baseline & screenshot
report.spawn = await getDebug();
await shot('explore_collision_spawn.png');

// 2. Multi-surface grounding check
const surfaceProbes = [
  { name: 'spawn_lawn', x: -144.5, y: -120.0, yaw: 0 },
  { name: 'library_plaza', x: -144.5, y: 15.0, yaw: 0 },
  { name: 'central_sidewalk', x: -193.0, y: 193.5, yaw: 0 },
  { name: 'central_asphalt', x: -193.0, y: 199.0, yaw: 0 },
  { name: 'central_median_or_curb', x: -193.0, y: 205.5, yaw: 0 },
];
for (const p of surfaceProbes) {
  await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(${p.x}, ${p.y}, ${p.yaw})`);
  await waitFrames(3);
  const st = await getDebug();
  report.surfaceGrounding.push({ name: p.name, ...st.dbg });
}
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-193.0, 193.5, 0)`);
await waitFrames(3);
await shot('explore_collision_sidewalk.png');

// 3. Flat lawn jump & landing
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-144.5, -120.0, 0)`);
await waitFrames(3);
const beforeJump = (await getDebug()).dbg;
const jumpTriggered = await evalExpr(`window.__CAMPUS3D_APP__.triggerExploreJump()`);
let peakZ = beforeJump.posZ;
let airborneSeen = false;
let landed = null;
for (let i = 0; i < 40; i++) {
  await waitFrames(1);
  const d = (await getDebug()).dbg;
  if (d.posZ > peakZ) peakZ = d.posZ;
  if (!d.grounded) airborneSeen = true;
  if (airborneSeen && d.grounded) { landed = d; break; }
}
report.lawnJump = { jumpTriggered, before: beforeJump, peakZ, airborneSeen, landed };

// 4. Zhishan Pavilion stairs climb & descend
// Scan south approach x=-164.8, y=366..390
const zhishanProfile = JSON.parse(await evalExpr(`(() => {
  const a = window.__CAMPUS3D_APP__;
  const pts = [];
  for (let y = 366; y <= 391; y += 1) {
    pts.push({ y, z: a.sampleGroundAt(-164.8, y, 2.5) });
  }
  return JSON.stringify(pts);
})()`));
// Start at south foot of stairs (y=368) and walk north (yaw=0 -> +y)
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-164.8, 368.0, 0)`);
await waitFrames(3);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys(['w', 'shift'])`);
const zhishanTrace = [];
for (let i = 0; i < 55; i++) {
  await waitFrames(1);
  const d = (await getDebug()).dbg;
  zhishanTrace.push({ step: i, y: d.y, posZ: d.posZ, groundZ: d.groundZ, footClearance: d.footClearance, grounded: d.grounded });
  if (d.y >= 389.0) break;
}
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys([])`);
await waitFrames(3);
const zhishanTop = (await getDebug()).dbg;
await shot('explore_collision_zhishan.png');
// Jump on Zhishan platform and verify landing on raised groundZ
const zJumpTrig = await evalExpr(`window.__CAMPUS3D_APP__.triggerExploreJump()`);
let zPeak = zhishanTop.posZ, zAir = false, zLanded = null;
for (let i = 0; i < 35; i++) {
  await waitFrames(1);
  const d = (await getDebug()).dbg;
  if (d.posZ > zPeak) zPeak = d.posZ;
  if (!d.grounded) zAir = true;
  if (zAir && d.grounded) { zLanded = d; break; }
}
// Walk back down south (['s'])
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys(['s', 'shift'])`);
for (let i = 0; i < 55; i++) {
  await waitFrames(1);
  const d = (await getDebug()).dbg;
  if (d.y <= 370.0) break;
}
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys([])`);
await waitFrames(3);
const zhishanDown = (await getDebug()).dbg;
report.zhishanStairs = {
  profile: zhishanProfile,
  maxZReached: Math.max(...zhishanTrace.map((t) => t.posZ)),
  top: zhishanTop,
  platformJump: { triggered: zJumpTrig, peakZ: zPeak, airborneSeen: zAir, landed: zLanded },
  afterDescend: zhishanDown,
  traceCount: zhishanTrace.length,
};

// 5. Jiulonghu Gymnasium west stairs climb (cx=563.9, cy=-6.5, x=[465.9, 661.8])
const gymProfile = JSON.parse(await evalExpr(`(() => {
  const a = window.__CAMPUS3D_APP__;
  const pts = [];
  for (let x = 468; x <= 535; x += 2) {
    pts.push({ x, z: a.sampleGroundAt(x, -6.5, 5.0) });
  }
  return JSON.stringify(pts);
})()`));
// Find first stair rise x
const firstRise = gymProfile.find((p) => p.z > 0.25);
const startGymX = firstRise ? firstRise.x - 4 : 478;
// Facing +X: fx = -sin(yaw) = 1 => yaw = -Math.PI / 2
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(${startGymX}, -6.5, ${-Math.PI / 2})`);
await waitFrames(3);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys(['w', 'shift'])`);
const gymTrace = [];
for (let i = 0; i < 75; i++) {
  await waitFrames(1);
  const d = (await getDebug()).dbg;
  gymTrace.push({ step: i, x: d.x, posZ: d.posZ, groundZ: d.groundZ, footClearance: d.footClearance, grounded: d.grounded });
  if (d.posZ >= 3.1 && d.x >= startGymX + 16) break;
}
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys([])`);
await waitFrames(3);
const gymTop = (await getDebug()).dbg;
await shot('explore_collision_gym_stairs.png');
report.gymStairs = {
  profile: gymProfile,
  startX: startGymX,
  maxZReached: Math.max(...gymTrace.map((t) => t.posZ)),
  top: gymTop,
  traceSamples: gymTrace.filter((_, idx) => idx % 5 === 0 || idx === gymTrace.length - 1),
};

// 6. Tree trunk collision (head-on + oblique slide)
const tx = targetTree.position[0];
const ty = targetTree.position[1];
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(${tx}, ${ty - 2.6}, 0)`);
await waitFrames(3);
const treeStart = (await getDebug()).dbg;
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys(['w'])`);
for (let i = 0; i < 30; i++) await waitFrames(1);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys([])`);
await waitFrames(3);
const treeHeadOn = (await getDebug()).dbg;
await shot('explore_collision_tree_trunk.png');
// Oblique slide: start slightly offset in x (+0.28 m)
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(${tx + 0.28}, ${ty - 2.0}, 0)`);
await waitFrames(3);
const slideStart = (await getDebug()).dbg;
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys(['w'])`);
for (let i = 0; i < 35; i++) await waitFrames(1);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys([])`);
await waitFrames(3);
const slideEnd = (await getDebug()).dbg;
report.treeTrunk = {
  tree: { id: targetTree.id, species: targetTree.species, x: tx, y: ty, height: targetTree.height },
  headOnStart: treeStart,
  headOnEnd: treeHeadOn,
  blockedBeforeCenter: treeHeadOn.y < ty - 0.35,
  slideStart,
  slideEnd,
  lateralSlideDeltaX: Number((slideEnd.x - slideStart.x).toFixed(3)),
  passedTreeY: slideEnd.y > ty,
};

// 7. Library south wall blocking (y=29.9)
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-144.5, 25.5, 0)`);
await waitFrames(3);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys(['w', 'shift'])`);
for (let i = 0; i < 30; i++) await waitFrames(1);
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys([])`);
await waitFrames(3);
report.libraryWall = (await getDebug()).dbg;

// 8. Bigmap performance check
await evalExpr(`window.__CAMPUS3D_APP__.toggleBigMap(true)`);
await waitFrames(4);
report.bigmap = await getDebug();
await evalExpr(`window.__CAMPUS3D_APP__.toggleBigMap(false)`);
await waitFrames(2);

report.errors = errors;
fs.writeFileSync(path.join(REPORT_DIR, 'explore_collision_review.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({
  errors: report.errors,
  spawnMetrics: report.spawn.metrics,
  spawnDbg: report.spawn.dbg,
  bigmapMetrics: report.bigmap.metrics,
  surfaceGrounding: report.surfaceGrounding.map((s) => ({ name: s.name, groundZ: s.groundZ, posZ: s.posZ, footClearance: s.footClearance })),
  lawnJump: { triggered: report.lawnJump.jumpTriggered, peakZ: report.lawnJump.peakZ, airborne: report.lawnJump.airborneSeen, landedZ: report.lawnJump.landed?.posZ, landedGroundZ: report.lawnJump.landed?.groundZ },
  zhishan: { maxZ: report.zhishanStairs.maxZReached, top: report.zhishanStairs.top, platformJumpLanded: report.zhishanStairs.platformJump.landed?.posZ, downZ: report.zhishanStairs.afterDescend.posZ },
  gym: { maxZ: report.gymStairs.maxZReached, top: report.gymStairs.top },
  treeTrunk: { tree: report.treeTrunk.tree, headOnEnd: { x: report.treeTrunk.headOnEnd.x, y: report.treeTrunk.headOnEnd.y, nearestTrunkDist: report.treeTrunk.headOnEnd.nearestTrunkDist }, blockedBeforeCenter: report.treeTrunk.blockedBeforeCenter, lateralSlideDeltaX: report.treeTrunk.lateralSlideDeltaX, passedTreeY: report.treeTrunk.passedTreeY },
  libraryWall: { y: report.libraryWall.y, posZ: report.libraryWall.posZ, groundZ: report.libraryWall.groundZ },
}, null, 2));

ws.close();
chrome.kill('SIGKILL');
srv.close();
fs.rmSync(profile, { recursive: true, force: true });
