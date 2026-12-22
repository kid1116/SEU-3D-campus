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

const sceneJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/processed/campus_scene.json'), 'utf8'));
const contractLandmarks = sceneJson.landmarks || [];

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
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-teleport-'));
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
const waitFrames = async (n = 2) => {
  await evalExpr(`new Promise((resolve) => {
    let k = 0;
    const step = () => { if (++k >= ${n}) resolve(true); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  })`);
};
const clickAt = async (x, y) => {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
};
const pressKey = async (key, code) => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code });
};

try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Console.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });

  for (let i = 0; i < 80; i++) {
    const ready = await evalExpr(`(() => {
      const a = window.__CAMPUS3D_APP__;
      if (!a || !a.getCollisionDebug || !a.getTeleportTargets) return false;
      const d = a.getCollisionDebug();
      const s = a.getExploreState();
      return s.active && d.trunkCount > 0 && d.obstacleCount > 200;
    })()`);
    if (ready) break;
    await sleep(500);
  }
  await waitFrames(4);

  const spawnMetrics = await evalExpr(`window.__CAMPUS3D_APP__.getMetrics()`);
  const spawnDbg = await evalExpr(`window.__CAMPUS3D_APP__.getCollisionDebug()`);

  // Open Big Map with real 'm' key
  await pressKey('m', 'KeyM');
  await waitFrames(3);
  const bigmapOpenAfterM = await evalExpr(`window.__CAMPUS3D_APP__.getExploreState().mapOpen`);
  const bigmapMetrics = await evalExpr(`window.__CAMPUS3D_APP__.getMetrics()`);

  // 1. Real mouse click on 李文正图书馆 label
  const libLabel = await evalExpr(`(() => {
    const els = Array.from(document.querySelectorAll('.landmark-pin'));
    const el = els.find((e) => (e.textContent || '').trim() === '李文正图书馆');
    if (!el) return { found: false, count: els.length };
    const r = el.getBoundingClientRect();
    return { found: true, count: els.length, pointerEvents: getComputedStyle(el).pointerEvents, x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (libLabel?.found) {
    await clickAt(libLabel.x, libLabel.y);
    await waitFrames(2);
  }
  const cardState = await evalExpr(`(() => {
    const badge = document.getElementById('building-name-badge');
    const btn = document.getElementById('btn-teleport-landmark');
    return {
      badgeVisible: badge ? !badge.classList.contains('hidden') : false,
      btnVisible: btn ? !btn.classList.contains('hidden') : false,
      text: document.getElementById('building-name-text')?.textContent || '',
      btnRect: btn ? (() => { const r = btn.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })() : null,
    };
  })()`);
  await shot('explore_teleport_card.png');

  // 2. Press Escape -> card closes, bigmap stays open
  await pressKey('Escape', 'Escape');
  await waitFrames(2);
  const afterEsc = await evalExpr(`({
    badgeVisible: !document.getElementById('building-name-badge')?.classList.contains('hidden'),
    mapOpen: window.__CAMPUS3D_APP__.getExploreState().mapOpen,
  })`);

  // 3. Re-click 李文正图书馆 and click real "传送到这里" button, observe fade
  if (libLabel?.found) {
    await clickAt(libLabel.x, libLabel.y);
    await waitFrames(2);
  }
  const btnPos = await evalExpr(`(() => {
    const r = document.getElementById('btn-teleport-landmark').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await clickAt(btnPos.x, btnPos.y);
  await sleep(120);
  const fadeMid = await evalExpr(`(() => {
    const el = document.querySelector('.teleport-fade');
    return el ? { active: el.classList.contains('active'), inlineOpacity: el.style.opacity, computedOpacity: getComputedStyle(el).opacity } : null;
  })()`);
  for (let i = 0; i < 40; i++) {
    const done = await evalExpr(`(() => {
      const el = document.querySelector('.teleport-fade');
      return el && !el.classList.contains('active') && !window.__CAMPUS3D_APP__.getExploreState().mapOpen;
    })()`);
    if (done) break;
    await sleep(100);
  }
  await waitFrames(3);
  const afterLibTeleport = await evalExpr(`({
    explore: window.__CAMPUS3D_APP__.getExploreState(),
    dbg: window.__CAMPUS3D_APP__.getCollisionDebug(),
    toast: document.getElementById('toast-container')?.textContent?.trim() || '',
  })`);
  await shot('explore_teleport_library.png');

  // 4. Verify WASD movement restored after teleport
  const beforeMove = afterLibTeleport.dbg;
  await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys(['w'])`);
  await waitFrames(5);
  await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys([])`);
  await waitFrames(2);
  const afterMove = await evalExpr(`window.__CAMPUS3D_APP__.getCollisionDebug()`);
  const postTeleportMoveDist = Number(Math.hypot(afterMove.x - beforeMove.x, afterMove.y - beforeMove.y).toFixed(3));

  // 5. Exhaustively test all 31 contract landmarks
  const allTargets = await evalExpr(`window.__CAMPUS3D_APP__.getTeleportTargets()`);
  const results = [];
  for (const lm of contractLandmarks) {
    await evalExpr(`window.__CAMPUS3D_APP__.toggleBigMap(true)`);
    const selected = await evalExpr(`window.__CAMPUS3D_APP__.selectTeleportLandmark(${JSON.stringify(lm.name)})`);
    const res = await evalExpr(`window.__CAMPUS3D_APP__.confirmTeleport()`);
    await waitFrames(1);
    const state = await evalExpr(`({
      explore: window.__CAMPUS3D_APP__.getExploreState(),
      dbg: window.__CAMPUS3D_APP__.getCollisionDebug(),
    })`);
    const distFromTarget = Math.hypot(state.dbg.x - lm.position[0], state.dbg.y - lm.position[1]);
    results.push({
      id: lm.id,
      name: lm.name,
      category: lm.category,
      target: lm.position,
      selected,
      ok: Boolean(res?.ok),
      reason: res?.reason || null,
      mapClosed: !state.explore.mapOpen,
      blocked: Boolean(res?.blocked),
      grounded: Boolean(state.dbg.grounded),
      x: state.dbg.x,
      y: state.dbg.y,
      posZ: state.dbg.posZ,
      groundZ: state.dbg.groundZ,
      footClearance: state.dbg.footClearance,
      nearestTrunkDist: state.dbg.nearestTrunkDist,
      distFromTarget: Number(distFromTarget.toFixed(2)),
    });
    if (lm.name === '九龙湖') {
      await waitFrames(2);
      await shot('explore_teleport_lake.png');
    } else if (lm.name === '地铁3号线·东大九龙湖校区站') {
      await waitFrames(2);
      await shot('explore_teleport_metro3.png');
    }
  }

  const report = {
    timestamp: new Date().toISOString(),
    errors,
    spawnMetrics,
    spawnDbg,
    bigmapOpenAfterM,
    bigmapMetrics,
    uiFlow: {
      libLabel,
      cardState,
      afterEsc,
      fadeMid,
      afterLibTeleport,
      postTeleportMoveDist,
    },
    uiTargetCount: allTargets.length,
    contractLandmarkCount: contractLandmarks.length,
    results,
  };
  fs.writeFileSync(path.join(REPORT_DIR, 'explore_teleport_review.json'), JSON.stringify(report, null, 2));

  console.log(JSON.stringify({
    errorsCount: errors.length,
    spawnMetrics,
    bigmapMetrics,
    bigmapOpenAfterM,
    cardState,
    afterEsc,
    fadeMid,
    postTeleportMoveDist,
    uiTargetCount: allTargets.length,
    passedLandmarks: results.filter((r) => r.ok && r.mapClosed && !r.blocked && r.grounded).length,
    totalContractLandmarks: results.length,
    maxAbsFootClearanceMm: Number((Math.max(...results.map((r) => Math.abs(r.footClearance))) * 1000).toFixed(2)),
    failed: results.filter((r) => !(r.ok && r.mapClosed && !r.blocked && r.grounded)),
  }, null, 2));
} finally {
  ws.close();
  chrome.kill('SIGTERM');
  srv.close();
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
