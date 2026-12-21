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
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webmanifest': 'application/manifest+json',
};

const staticServer = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  const filePath = path.join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!filePath.startsWith(DIST_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

const httpPort = await new Promise((resolve) => {
  staticServer.listen(0, '127.0.0.1', () => resolve(staticServer.address().port));
});

const cdpPort = await new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.listen(0, '127.0.0.1', () => {
    const p = srv.address().port;
    srv.close(() => resolve(p));
  });
  srv.on('error', reject);
});

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-tp-prof-'));
const chrome = spawn('/usr/bin/google-chrome', [
  '--headless=new',
  `--remote-debugging-port=${cdpPort}`,
  `--user-data-dir=${profile}`,
  '--window-size=1440,900',
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--no-sandbox',
  '--disable-dev-shm-usage',
  'about:blank',
], { stdio: 'ignore' });

let target;
for (let i = 0; i < 40; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    target = list.find((p) => p.type === 'page');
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
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m);
    pending.delete(m.id);
  } else if (m.method === 'Runtime.exceptionThrown') {
    errors.push(m.params?.exceptionDetails?.text || 'exception');
  } else if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error') {
    const txt = `${m.params.entry.text} ${m.params.entry.url || ''}`.trim();
    if (!txt.includes('seu_jiulonghu_core')) errors.push(txt);
  }
});

const send = (method, params = {}) => new Promise((r) => {
  const i = ++id;
  pending.set(i, r);
  ws.send(JSON.stringify({ id: i, method, params }));
});
const evalExpr = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  return res.result?.result?.value;
};
const snap = async (filename) => {
  const cap = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(REPORT_DIR, filename), Buffer.from(cap.result.data, 'base64'));
};

await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });

for (let i = 0; i < 60; i++) {
  await sleep(800);
  const ready = await evalExpr(`(() => {
    const a = window.__CAMPUS3D_APP__;
    if (!a) return false;
    const m = a.getMetrics();
    const s = a.getExploreState();
    return m.triangles > 30000 && s.active;
  })()`);
  if (ready) break;
}
await sleep(2000);

// 1. Default full-screen spawn state
const spawnCheck = JSON.parse(await evalExpr(`(() => {
  const a = window.__CAMPUS3D_APP__;
  const canvas = document.querySelector('#viewport-container canvas');
  const r = canvas ? canvas.getBoundingClientRect() : null;
  const fab = document.getElementById('btn-settings');
  const fr = fab ? fab.getBoundingClientRect() : null;
  const drawer = document.getElementById('settings-drawer');
  return JSON.stringify({
    metrics: a.getMetrics(),
    exploreState: a.getExploreState(),
    contract: a.getContractState(),
    canvasRect: r ? { x: r.x, y: r.y, w: r.width, h: r.height } : null,
    fabRect: fr ? { x: Math.round(fr.x), y: Math.round(fr.y), w: Math.round(fr.width), h: Math.round(fr.height) } : null,
    drawerHidden: drawer ? drawer.classList.contains('hidden') : null,
    scrollWidth: document.documentElement.scrollWidth,
    scrollHeight: document.documentElement.scrollHeight,
    legacyUi: {
      topbar: !!document.querySelector('.topbar'),
      sidebar: !!document.querySelector('.sidebar'),
      statusbar: !!document.querySelector('.statusbar'),
    }
  });
})()`));
await snap('explore_spawn_default.png');

// 2. Settings drawer open/close check
await evalExpr(`document.getElementById('btn-settings')?.click()`);
await sleep(400);
const settingsOpenCheck = JSON.parse(await evalExpr(`(() => {
  const d = document.getElementById('settings-drawer');
  return JSON.stringify({
    hidden: d?.classList.contains('hidden'),
    headings: [...(d?.querySelectorAll('h2,h3') || [])].map(e => e.textContent?.trim()),
    buttons: [...(d?.querySelectorAll('button') || [])].map(e => e.id || e.textContent?.trim()),
    layers: d?.querySelectorAll('#layer-list input[type="checkbox"]').length || 0,
  });
})()`));
await snap('explore_settings_open.png');

await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await sleep(300);
const settingsClosedByEsc = await evalExpr(`document.getElementById('settings-drawer')?.classList.contains('hidden')`);

// 3. Walk (W) and Run (W + Shift)
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 });
await sleep(1600);
const walkCheck = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState())`));

await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
await sleep(1600);
const runCheck = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState())`));
await snap('explore_run.png');

await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87 });
await sleep(800);

// 4. Jump (Space) and capture mid-air + landing
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
await sleep(350);
const jumpAirCheck = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState())`));
await snap('explore_jump.png');
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
await sleep(1500);
const jumpLandCheck = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState())`));

// 5. Mouse drag rotation + Wheel zoom in & out
const camBeforeDrag = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState().camera)`));
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 720, y: 450, button: 'left', buttons: 1, clickCount: 1 });
for (let i = 1; i <= 8; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 720 + i * 25, y: 450 - i * 8, button: 'left', buttons: 1 });
  await sleep(40);
}
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 920, y: 386, button: 'left', buttons: 0, clickCount: 1 });
await sleep(500);
const camAfterDrag = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState().camera)`));

// Wheel zoom in (near)
for (let i = 0; i < 8; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 450, deltaX: 0, deltaY: -240 });
  await sleep(60);
}
await sleep(800);
const camZoomNear = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState().camera)`));
await snap('explore_zoom_near.png');

// Wheel zoom out (far)
for (let i = 0; i < 16; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 450, deltaX: 0, deltaY: 320 });
  await sleep(60);
}
await sleep(800);
const camZoomFar = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState().camera)`));
await snap('explore_zoom_far.png');

// 6. Building collision test against 李文正图书馆 south wall
// Library south facade is around ENU y ≈ 34.7 (Three.js z ≈ -34.7), x ≈ -141.5
// Teleport to ENU (-141.5, 18.0) facing north (yaw = 0) and sprint north for 3s
await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(-141.5, 18.0, 0)`);
await sleep(400);
const collBefore = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState().player)`));
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys(['KeyW', 'ShiftLeft'])`);
await sleep(3200);
const collAfter = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getContractState().player)`));
await evalExpr(`window.__CAMPUS3D_APP__.setExploreKeys([])`);
await sleep(300);

// 7. Big map toggle via M key
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
await sleep(1200);
const bigMapOpenCheck = JSON.parse(await evalExpr(`JSON.stringify({
  exploreState: window.__CAMPUS3D_APP__.getExploreState(),
  contract: window.__CAMPUS3D_APP__.getContractState(),
})`));
await snap('explore_bigmap.png');

await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 });
await sleep(600);
const bigMapClosedCheck = JSON.parse(await evalExpr(`JSON.stringify(window.__CAMPUS3D_APP__.getExploreState())`));

const report = {
  viewport: '1440x900',
  spawnCheck,
  settingsOpenCheck,
  settingsClosedByEsc,
  walkCheck,
  runCheck,
  jumpAirCheck,
  jumpLandCheck,
  cameraChecks: {
    beforeDrag: camBeforeDrag,
    afterDrag: camAfterDrag,
    zoomNear: camZoomNear,
    zoomFar: camZoomFar,
  },
  collisionCheck: {
    before: collBefore,
    after: collAfter,
  },
  bigMapOpenCheck,
  bigMapClosedCheck,
  errors,
};

fs.writeFileSync(path.join(REPORT_DIR, 'explore_third_person_review.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));

chrome.kill('SIGTERM');
staticServer.close();
