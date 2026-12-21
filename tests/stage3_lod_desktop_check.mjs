import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

const OUT = '/workspace/campus-3d/tests/reports/stage3_lod_desktop_check.json';
const SHOT_DEFAULT = '/workspace/campus-3d/tests/reports/stage3_lod_desktop_default.png';
const SHOT_FAR = '/workspace/campus-3d/tests/reports/stage3_lod_desktop_far.png';
const SHOT_BACK = '/workspace/campus-3d/tests/reports/stage3_lod_desktop_back.png';
const URL = 'http://127.0.0.1:4199/';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.errors = [];
  }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.errors.push(msg.params?.exceptionDetails?.text || 'exception');
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || 'eval failed');
    return res.result?.value;
  }
}

const port = await freePort();
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'lod-qa-'));
const chrome = spawn('/usr/bin/google-chrome', [
  '--headless=new',
  `--remote-debugging-port=${port}`,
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
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = list.find((p) => p.type === 'page');
    if (target) break;
  } catch {}
  await sleep(250);
}
if (!target) {
  chrome.kill('SIGTERM');
  throw new Error('chrome did not start');
}
const cdp = new CDP(target.webSocketDebuggerUrl);
await cdp.connect();
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await cdp.send('Page.navigate', { url: URL });

async function readState() {
  return cdp.eval(`(() => {
    const app = window.__CAMPUS3D_APP__;
    if (!app) return null;
    const metrics = app.getMetrics();
    const lod = app.getRuntimeLodStats ? app.getRuntimeLodStats() : null;
    const status = document.body.innerText;
    return { metrics, lod, statusTail: status.slice(-240) };
  })()`);
}

let settled = null;
for (let i = 0; i < 60; i++) {
  await sleep(1000);
  const state = await readState();
  if (state && state.metrics && state.metrics.triangles > 50000 && state.metrics.meshCount > 0) {
    settled = state;
    break;
  }
}
if (!settled) {
  const state = await readState();
  fs.writeFileSync(OUT, JSON.stringify({ error: 'scene did not settle', state, errors: cdp.errors }, null, 2));
  chrome.kill('SIGTERM');
  process.exit(2);
}

async function samples(n = 4) {
  const out = [];
  for (let i = 0; i < n; i++) {
    await sleep(700);
    out.push(await readState());
  }
  return out;
}

function summarize(state) {
  const lod = state.lod || {};
  const distances = lod.distances || [];
  return {
    drawCalls: state.metrics.drawCalls,
    triangles: state.metrics.triangles,
    meshCount: state.metrics.meshCount,
    entityCount: state.metrics.entityCount,
    detailMeshes: lod.detailMeshes,
    hidden: lod.hidden,
    distanceMin: distances.length ? distances[distances.length - 1] : null,
    distanceMax: distances.length ? distances[0] : null,
    distanceMedian: distances.length ? distances[Math.floor(distances.length / 2)] : null,
  };
}

const defaultSamples = await samples();
const shot = async (file) => {
  const res = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(file, Buffer.from(res.data, 'base64'));
};
await shot(SHOT_DEFAULT);

async function wheel(deltaY, n) {
  for (let i = 0; i < n; i++) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 480, deltaX: 0, deltaY });
    await sleep(60);
  }
  await sleep(1500);
}

await wheel(900, 28);
const farSamples = await samples();
await shot(SHOT_FAR);

await wheel(-900, 36);
const backSamples = await samples();
await shot(SHOT_BACK);

const selection = await cdp.eval(`(() => {
  const app = window.__CAMPUS3D_APP__;
  const ids = ['osm:way/300020024'];
  const places = app.searchPlaces ? app.searchPlaces('焦廷标馆', 5) : [];
  let chosen = ids[0];
  if (places && places.length) {
    const hit = places.find((p) => (p.name || '').includes('焦廷标')) || places[0];
    chosen = hit.buildingId || hit.id || chosen;
  }
  app.selectByFeatureId(chosen);
  return {
    chosen,
    places: (places || []).map((p) => ({ id: p.id, name: p.name, buildingId: p.buildingId })),
    partCount: app.getSelectedPartCount(),
    meshes: app.getMeshesByFeatureId(chosen).map((m) => m.name),
    metrics: app.getMetrics(),
    lod: app.getRuntimeLodStats(),
  };
})()`);
await sleep(1200);
const afterSelect = await readState();

const report = {
  viewport: '1440x900',
  url: URL,
  distAsset: 'index-CD466aSa.js',
  default: defaultSamples.map(summarize),
  far: farSamples.map(summarize),
  back: backSamples.map(summarize),
  selection: {
    chosen: selection.chosen,
    places: selection.places,
    partCount: selection.partCount,
    meshNames: selection.meshes,
    metrics: selection.metrics,
    lod: selection.lod ? { detailMeshes: selection.lod.detailMeshes, hidden: selection.lod.hidden } : null,
  },
  afterSelect: summarize(afterSelect),
  pageErrors: cdp.errors,
};
fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
chrome.kill('SIGTERM');
process.exit(0);
