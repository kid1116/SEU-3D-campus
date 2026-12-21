import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';

const DIST_DIR = '/workspace/campus-3d/app/dist';
const REPORT_DIR = '/workspace/campus-3d/tests/reports';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.obj': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json',
};

const staticServer = http.createServer((req, res) => {
  const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  let filePath = path.join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!filePath.startsWith(DIST_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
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

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-ui-prof-'));
const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sky-ui-dl-'));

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
    errors.push(`${m.params.entry.text} ${m.params.entry.url || ''}`.trim());
  }
});

const send = (method, params = {}) => new Promise((r) => {
  const i = ++id;
  pending.set(i, r);
  ws.send(JSON.stringify({ id: i, method, params }));
});
const evalExpr = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.result?.exceptionDetails) {
    return { evalError: res.result.exceptionDetails.text };
  }
  return res.result?.result?.value;
};

await send('Runtime.enable');
await send('Log.enable');
await send('Page.enable');
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });

for (let i = 0; i < 60; i++) {
  await sleep(1000);
  const raw = await evalExpr(`window.__CAMPUS3D_APP__ ? JSON.stringify(window.__CAMPUS3D_APP__.getMetrics()) : null`);
  if (raw) {
    const m = JSON.parse(raw);
    if (m.triangles > 50000 && m.meshCount > 0) break;
  }
}
await sleep(2500);

// 1. Default state & full-screen map check
const defaultState = JSON.parse(await evalExpr(`(() => {
  const app = window.__CAMPUS3D_APP__;
  const canvas = document.querySelector('#viewport-container canvas');
  const cRect = canvas ? canvas.getBoundingClientRect() : null;
  const fab = document.getElementById('btn-settings');
  const fabRect = fab ? fab.getBoundingClientRect() : null;
  const drawer = document.getElementById('settings-drawer');
  const badge = document.getElementById('building-name-badge');
  const visibleText = document.body.innerText.trim();
  const labels = [...document.querySelectorAll('.landmark-label, .label-tag, [class*="label"]')].filter(el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== 'none';
  }).map(el => el.textContent?.trim()).filter(Boolean);
  return JSON.stringify({
    metrics: app.getMetrics(),
    lod: app.getRuntimeLodStats(),
    canvasRect: cRect ? { x: cRect.x, y: cRect.y, w: cRect.width, h: cRect.height } : null,
    fabRect: fabRect ? { x: Math.round(fabRect.x), y: Math.round(fabRect.y), w: Math.round(fabRect.width), h: Math.round(fabRect.height) } : null,
    drawerHidden: drawer ? drawer.classList.contains('hidden') : null,
    drawerAriaHidden: drawer ? drawer.getAttribute('aria-hidden') : null,
    fabAriaExpanded: fab ? fab.getAttribute('aria-expanded') : null,
    badgeHidden: badge ? badge.classList.contains('hidden') : null,
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
    visibleTextSample: visibleText.slice(0, 300),
    visibleLabelsCount: labels.length,
    visibleLabelsSample: labels.slice(0, 10),
    legacyUiPresent: {
      topbar: !!document.querySelector('.topbar'),
      sidebar: !!document.querySelector('.sidebar'),
      compass: !!document.querySelector('.compass-badge'),
      editPanel: visibleText.includes('属性与编辑'),
    }
  });
})()`));

const defaultShot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(REPORT_DIR, 'sky_ui_default.png'), Buffer.from(defaultShot.result.data, 'base64'));

// 2. Tilt camera with Ctrl+drag downward to show horizon & sky dome, capture screenshot
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 720, y: 500, button: 'left', buttons: 1, clickCount: 1, modifiers: 2 });
for (let step = 1; step <= 12; step++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 720, y: 500 - step * 22, button: 'left', buttons: 1, modifiers: 2 });
  await sleep(40);
}
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 720, y: 500 - 12 * 22, button: 'left', buttons: 0, clickCount: 1, modifiers: 2 });
await sleep(1200);
const horizonShot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(REPORT_DIR, 'sky_ui_horizon.png'), Buffer.from(horizonShot.result.data, 'base64'));

// Reset view before selection test
await evalExpr(`document.getElementById('btn-reset-view')?.click()`);
await sleep(1500);

// 3. Click building on canvas & verify name badge (also test unnamed / named via selectEntity & real click)
// First try clicking several points near campus center where major buildings sit, or project Library via viewport?
// Let's do real click sweep around center first to verify real mouse raycast click works on canvas!
let realClickHit = null;
const clickPoints = [
  [720, 450], [700, 430], [740, 460], [680, 470], [760, 440],
  [650, 420], [790, 480], [720, 390], [720, 510], [600, 450],
  [840, 450], [660, 520], [780, 380], [560, 480], [880, 420],
];
for (const [cx, cy] of clickPoints) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cx, y: cy, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cx, y: cy, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(250);
  const st = JSON.parse(await evalExpr(`(() => {
    const badge = document.getElementById('building-name-badge');
    const text = document.getElementById('building-name-text')?.textContent?.trim() || '';
    return JSON.stringify({ hidden: badge?.classList.contains('hidden'), text });
  })()`));
  if (!st.hidden && st.text) {
    realClickHit = { x: cx, y: cy, text: st.text };
    break;
  }
}

// Capture screenshot of selected building badge (if real click hit, capture it; also test Library specifically)
const selectedShot1 = realClickHit ? await send('Page.captureScreenshot', { format: 'png' }) : null;
if (selectedShot1) {
  fs.writeFileSync(path.join(REPORT_DIR, 'sky_ui_selected_click.png'), Buffer.from(selectedShot1.result.data, 'base64'));
}

// Test close button on badge
let badgeClosedByBtn = null;
if (realClickHit) {
  await evalExpr(`document.getElementById('btn-close-building-name')?.click()`);
  await sleep(300);
  badgeClosedByBtn = await evalExpr(`document.getElementById('building-name-badge')?.classList.contains('hidden')`);
}

// Also test selecting 李文正图书馆 via app API to check multi-submesh landmark selection + badge + no edit panel
const libSelection = JSON.parse(await evalExpr(`(() => {
  const app = window.__CAMPUS3D_APP__;
  const hits = app.searchPlaces('李文正图书馆', 3);
  const lib = hits[0];
  let sel = null;
  if (lib?.buildingId && typeof app.selectEntity === 'function') {
    sel = app.selectEntity(lib.buildingId);
  }
  const badge = document.getElementById('building-name-badge');
  const text = document.getElementById('building-name-text')?.textContent?.trim() || '';
  return JSON.stringify({
    lib,
    sel,
    badgeHidden: badge?.classList.contains('hidden'),
    badgeText: text,
    hasEditPanel: document.body.innerText.includes('属性与编辑'),
    metricsWhileSelected: app.getMetrics(),
  });
})()`));
await sleep(500);
const selectedLibShot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(REPORT_DIR, 'sky_ui_selected.png'), Buffer.from(selectedLibShot.result.data, 'base64'));

// Click empty sky/corner to test blank click clears badge
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 30, y: 30, button: 'left', buttons: 1, clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 30, y: 30, button: 'left', buttons: 0, clickCount: 1 });
await sleep(400);
const badgeAfterBlankClick = await evalExpr(`document.getElementById('building-name-badge')?.classList.contains('hidden')`);

// 4. Open settings drawer via top-right icon
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: defaultState.fabRect.x + 15, y: defaultState.fabRect.y + 15, button: 'left', buttons: 1, clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: defaultState.fabRect.x + 15, y: defaultState.fabRect.y + 15, button: 'left', buttons: 0, clickCount: 1 });
await sleep(500);

const drawerOpenState = JSON.parse(await evalExpr(`(() => {
  const drawer = document.getElementById('settings-drawer');
  const fab = document.getElementById('btn-settings');
  const headings = [...drawer.querySelectorAll('h2,h3')].map(el => el.textContent?.trim());
  const buttons = [...drawer.querySelectorAll('button')].map(el => el.id || el.textContent?.trim());
  const layers = [...drawer.querySelectorAll('#layer-list input[type="checkbox"]')].length;
  return JSON.stringify({
    hidden: drawer.classList.contains('hidden'),
    ariaHidden: drawer.getAttribute('aria-hidden'),
    fabAriaExpanded: fab.getAttribute('aria-expanded'),
    headings,
    buttons,
    layerCheckboxes: layers,
  });
})()`));

const settingsOpenShot = await send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(REPORT_DIR, 'sky_ui_settings_open.png'), Buffer.from(settingsOpenShot.result.data, 'base64'));

// Test Esc key closes drawer
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
await sleep(300);
const drawerClosedByEsc = await evalExpr(`document.getElementById('settings-drawer')?.classList.contains('hidden')`);

// Reopen drawer and test close button
await evalExpr(`document.getElementById('btn-settings')?.click()`);
await sleep(300);
await evalExpr(`document.getElementById('btn-settings-close')?.click()`);
await sleep(300);
const drawerClosedByBtn = await evalExpr(`document.getElementById('settings-drawer')?.classList.contains('hidden')`);

// 5. Reopen drawer, test navigation UI + search + export
await evalExpr(`document.getElementById('btn-settings')?.click()`);
await sleep(300);

const navAndSearch = JSON.parse(await evalExpr(`(() => {
  const app = window.__CAMPUS3D_APP__;
  const s = document.getElementById('nav-start');
  const e = document.getElementById('nav-end');
  s.value = '东门';
  e.value = '李文正图书馆';
  document.getElementById('btn-nav-go').click();
  const resultText = document.getElementById('nav-result')?.textContent?.trim() || '';
  const searches = {
    东门: app.searchPlaces('东门', 5).map(p => p.name),
    快递: app.searchPlaces('快递', 5).map(p => p.name),
    图书馆: app.searchPlaces('图书馆', 5).map(p => p.name),
  };
  document.getElementById('btn-nav-clear').click();
  const clearedText = document.getElementById('nav-result')?.textContent?.trim() || '';
  return JSON.stringify({ resultText, clearedText, searches });
})()`));

// Trigger exports via drawer buttons
await evalExpr(`document.getElementById('btn-export-glb')?.click()`);
let glbFile = null;
for (let i = 0; i < 40; i++) {
  await sleep(500);
  const files = fs.readdirSync(downloadDir).filter((f) => f.endsWith('.glb'));
  if (files.length > 0) {
    glbFile = path.join(downloadDir, files[0]);
    break;
  }
}

await evalExpr(`document.getElementById('btn-export-json')?.click()`);
let jsonFile = null;
for (let i = 0; i < 20; i++) {
  await sleep(300);
  const files = fs.readdirSync(downloadDir).filter((f) => f.endsWith('.json'));
  if (files.length > 0) {
    jsonFile = path.join(downloadDir, files[0]);
    break;
  }
}

let exportedGlbAudit = null;
if (glbFile) {
  const buf = fs.readFileSync(glbFile);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const nodeNames = (gltf.nodes || []).map((n) => n.name || '');
  const hasSkyDome = nodeNames.some((n) => n.includes('__sky_dome__') || n.toLowerCase().includes('sky'));
  const hasBatched = nodeNames.some((n) => n.includes('__batched__'));
  const detailCount = nodeNames.filter((n) => /(colonnade_cream|rib_steel|gold_accent|bronze_accent)/.test(n)).length;
  exportedGlbAudit = {
    bytes: buf.length,
    nodes: nodeNames.length,
    meshes: (gltf.meshes || []).length,
    hasSkyDome,
    hasBatched,
    detailCount,
  };
}

// 6. Close drawer & check distance LOD (zoom out with wheel) and reset
await evalExpr(`document.getElementById('btn-settings-close')?.click()`);
await sleep(300);
for (let i = 0; i < 18; i++) {
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 720, y: 450, deltaX: 0, deltaY: 600 });
  await sleep(80);
}
await sleep(1200);
const farState = JSON.parse(await evalExpr(`JSON.stringify({ metrics: window.__CAMPUS3D_APP__.getMetrics(), lod: window.__CAMPUS3D_APP__.getRuntimeLodStats() })`));

await evalExpr(`document.getElementById('btn-reset-view')?.click()`);
await sleep(1500);
const resetState = JSON.parse(await evalExpr(`JSON.stringify({ metrics: window.__CAMPUS3D_APP__.getMetrics(), lod: window.__CAMPUS3D_APP__.getRuntimeLodStats() })`));

const report = {
  viewport: '1440x900',
  defaultState,
  realClickHit,
  badgeClosedByBtn,
  libSelection,
  badgeAfterBlankClick,
  drawerOpenState,
  drawerClosedByEsc,
  drawerClosedByBtn,
  navAndSearch,
  exportedGlbAudit,
  exportedJsonBytes: jsonFile ? fs.statSync(jsonFile).size : null,
  farState: {
    drawCalls: farState.metrics.drawCalls,
    triangles: farState.metrics.triangles,
    lodHidden: farState.lod.hidden,
    lodDetailMeshes: farState.lod.detailMeshes,
  },
  resetState: {
    drawCalls: resetState.metrics.drawCalls,
    triangles: resetState.metrics.triangles,
    lodHidden: resetState.lod.hidden,
  },
  errors,
};

fs.writeFileSync(path.join(REPORT_DIR, 'sky_settings_ui_review.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));

chrome.kill('SIGTERM');
staticServer.close();
