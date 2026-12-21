import http from 'http';
import fs from 'fs';

const CDP_PORT = 9333;
function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}

const targets = await httpGetJson(`http://127.0.0.1:${CDP_PORT}/json`);
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));

let id = 1;
const pending = new Map();
const errors = [];
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    pending.get(m.id)(m.result);
    pending.delete(m.id);
  } else if (m.method === 'Runtime.exceptionThrown') {
    errors.push(JSON.stringify(m.params.exceptionDetails));
  } else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
    errors.push(m.params.entry.text);
  }
});
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const cur = id++;
    pending.set(cur, resolve);
    ws.send(JSON.stringify({ id: cur, method, params }));
  });
const evalJs = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  return r.result?.value;
};
const snap = async (filename) => {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(`/home/box/qa_explore/${filename}`, Buffer.from(data, 'base64'));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send('Page.enable');
await send('Runtime.enable');
await send('Log.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: 'http://127.0.0.1:4201/' });

for (let i = 0; i < 40; i++) {
  await sleep(500);
  const ok = await evalJs(`window.__CAMPUS3D_APP__?.getExploreState()?.active === true`);
  if (ok) break;
}
// Wait for vegetation textures to finish loading
await sleep(2500);

const spawnMetrics = await evalJs(`({
  metrics: window.__CAMPUS3D_APP__.getMetrics(),
  veg: window.__CAMPUS3D_APP__.getVegetationStats(),
  lod: window.__CAMPUS3D_APP__.getRuntimeLodStats(),
  batch: window.__CAMPUS3D_APP__.getStaticBatchStats(),
})`);
await snap('veg_01_spawn_lawn.png');

// Walk/teleport to roadside + near teaching buildings (east of central lawn, e.g. ENU 135, -120)
await evalJs(`window.__CAMPUS3D_APP__.teleportExplore(125, -110, -Math.PI * 0.25)`);
await sleep(1200);
const roadsideMetrics = await evalJs(`({
  metrics: window.__CAMPUS3D_APP__.getMetrics(),
  veg: window.__CAMPUS3D_APP__.getVegetationStats(),
})`);
await snap('veg_02_roadside_trees.png');

// Teleport to Jiulonghu lakeside promenade (west of Library, e.g. ENU -305, 85 looking north-west toward lake & trees)
await evalJs(`window.__CAMPUS3D_APP__.teleportExplore(-295, 65, 0.35)`);
await sleep(1200);
const lakesideMetrics = await evalJs(`({
  metrics: window.__CAMPUS3D_APP__.getMetrics(),
  veg: window.__CAMPUS3D_APP__.getVegetationStats(),
})`);
await snap('veg_03_waterfront.png');

// Return to spawn and open M-key big map overview
await evalJs(`window.__CAMPUS3D_APP__.teleportExplore(-144.5, -120.0, 0)`);
await sleep(400);
await evalJs(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', code: 'KeyM', bubbles: true }))`);
await sleep(1400);
const mapMetrics = await evalJs(`({
  metrics: window.__CAMPUS3D_APP__.getMetrics(),
  veg: window.__CAMPUS3D_APP__.getVegetationStats(),
})`);
await snap('veg_04_bigmap_overview.png');

console.log(JSON.stringify({ errors, spawnMetrics, roadsideMetrics, lakesideMetrics, mapMetrics }, null, 2));
ws.close();
