import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';

const DIST_DIR = '/workspace/campus-3d/app/dist';
const OUT_DIR = '/workspace/campus-3d/tests/visual_qa_explore';
fs.mkdirSync(OUT_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.glb': 'model/gltf-binary',
  '.hdr': 'application/octet-stream',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function startStaticServer(rootDir, port) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      let filePath = path.join(rootDir, urlPath === '/' ? 'index.html' : urlPath);
      if (!filePath.startsWith(rootDir)) { res.writeHead(403); res.end(); return; }
      fs.readFile(filePath, (err, data) => {
        if (err) { res.writeHead(404); res.end('not found'); return; }
        res.writeHead(200, { 'content-type': MIME[path.extname(filePath)] || 'application/octet-stream' });
        res.end(data);
      });
    });
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDPClient {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); }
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
  close() { this.ws.close(); }
}

async function capture(cdp, filename) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const outPath = path.join(OUT_DIR, filename);
  fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
  console.log('Saved:', outPath);
}

async function evalJS(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || JSON.stringify(res.exceptionDetails));
  return res.result?.value;
}

async function key(cdp, type, keyName, code, vk) {
  await cdp.send('Input.dispatchKeyEvent', {
    type, key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
  });
}

async function tap(cdp, keyName, code, vk) {
  await key(cdp, 'keyDown', keyName, code, vk);
  await key(cdp, 'keyUp', keyName, code, vk);
  await sleep(200);
}

async function hold(cdp, keyName, code, vk, ms, extra = null) {
  if (extra) await key(cdp, 'keyDown', extra.key, extra.code, extra.vk);
  await key(cdp, 'keyDown', keyName, code, vk);
  await sleep(ms);
  await key(cdp, 'keyUp', keyName, code, vk);
  if (extra) await key(cdp, 'keyUp', extra.key, extra.code, extra.vk);
  await sleep(250);
}

const stateExpr = `(() => {
  const app = window.__CAMPUS3D_APP__;
  if (!app) return null;
  return {
    mode: app.mode,
    player: app.player,
    speed_mps: app.speed_mps,
    explore: app.getExploreState ? app.getExploreState() : null,
    metrics: app.getMetrics ? app.getMetrics() : null,
  };
})()`;

async function state(cdp) {
  return evalJS(cdp, stateExpr);
}

async function main() {
  const httpPort = await getFreePort();
  const cdpPort = await getFreePort();
  const server = await startStaticServer(DIST_DIR, httpPort);
  const chrome = spawn('/usr/bin/google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist',
    '--window-size=1440,900', `--remote-debugging-port=${cdpPort}`,
    '--user-data-dir=/tmp/campus3d-qa-explore-' + cdpPort, 'about:blank',
  ], { stdio: 'ignore' });
  const report = { steps: [] };
  const note = (name, value) => { report.steps.push({ name, value }); console.log(name, JSON.stringify(value)); };
  try {
    let target;
    for (let i = 0; i < 40; i++) {
      try {
        const resp = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
        const list = await resp.json();
        target = list.find((t) => t.type === 'page');
        if (target?.webSocketDebuggerUrl) break;
      } catch {}
      await sleep(250);
    }
    if (!target) throw new Error('Chrome CDP failed');
    const cdp = new CDPClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    const errors = [];
    // console errors via Runtime
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });
    let st = null;
    for (let i = 0; i < 80; i++) {
      await sleep(400);
      st = await state(cdp);
      if (st?.metrics && st.metrics.triangles > 20000 && st.explore) break;
    }
    await sleep(2000);
    note('initial', st);
    await capture(cdp, '01_explore_spawn.png');

    // Walk forward (north) for ~2.5s and measure speed
    const before = await state(cdp);
    const t0 = Date.now();
    await key(cdp, 'keyDown', 'w', 'KeyW', 87);
    await sleep(2500);
    const mid = await state(cdp);
    await key(cdp, 'keyUp', 'w', 'KeyW', 87);
    await sleep(200);
    const afterWalk = await state(cdp);
    const dt = (Date.now() - t0) / 1000;
    const dist = Math.hypot(afterWalk.player.x - before.player.x, afterWalk.player.y - before.player.y);
    note('walk_north', { dt_s: Number(dt.toFixed(3)), dist_m: Number(dist.toFixed(3)), implied_mps: Number((dist / dt).toFixed(3)), before: before.player, during: mid, after: afterWalk.player, speed_during: mid.speed_mps });
    await capture(cdp, '02_explore_after_walk.png');

    // Shift run
    const beforeRun = await state(cdp);
    const t1 = Date.now();
    await key(cdp, 'keyDown', 'Shift', 'ShiftLeft', 16);
    await key(cdp, 'keyDown', 'w', 'KeyW', 87);
    await sleep(1800);
    const midRun = await state(cdp);
    await key(cdp, 'keyUp', 'w', 'KeyW', 87);
    await key(cdp, 'keyUp', 'Shift', 'ShiftLeft', 16);
    await sleep(200);
    const afterRun = await state(cdp);
    const dtRun = (Date.now() - t1) / 1000;
    const distRun = Math.hypot(afterRun.player.x - beforeRun.player.x, afterRun.player.y - beforeRun.player.y);
    note('run_shift', { dt_s: Number(dtRun.toFixed(3)), dist_m: Number(distRun.toFixed(3)), implied_mps: Number((distRun / dtRun).toFixed(3)), speed_during: midRun.speed_mps, after: afterRun.player });

    // Turn around with... no yaw API. Walk south with S.
    const beforeBack = await state(cdp);
    await hold(cdp, 's', 'KeyS', 83, 12000);
    const afterBack = await state(cdp);
    note('walk_south_toward_gate', { before: beforeBack.player, after: afterBack.player, moved: Number(Math.hypot(afterBack.player.x - beforeBack.player.x, afterBack.player.y - beforeBack.player.y).toFixed(2)) });
    await capture(cdp, '03_explore_south_gate.png');

    // Keep pushing south to see if we pass the gate or get stuck / leave campus
    await hold(cdp, 's', 'KeyS', 83, 8000);
    const afterBack2 = await state(cdp);
    note('walk_south_more', { after: afterBack2.player, moved: Number(Math.hypot(afterBack2.player.x - afterBack.player.x, afterBack2.player.y - afterBack.player.y).toFixed(2)) });

    // Open big map with M
    const beforeMap = await state(cdp);
    await tap(cdp, 'm', 'KeyM', 77);
    await sleep(800);
    const mapState = await state(cdp);
    note('map_open', { before: beforeMap.player, map: mapState });
    await capture(cdp, '04_bigmap.png');

    // WASD should not move while map open
    await hold(cdp, 'w', 'KeyW', 87, 1500);
    const mapAfterW = await state(cdp);
    note('map_wasd_ignored', { before: mapState.player, after: mapAfterW.player, mode: mapAfterW.mode });

    // Plan route while map is open
    const route = await evalJS(cdp, `(() => {
      const app = window.__CAMPUS3D_APP__;
      const r = app.planRoute('南门', '李文正图书馆');
      return { ok: !!r, keys: r ? Object.keys(r) : [], distance: r?.distance ?? r?.length_m ?? r?.totalDistance ?? null, points: r?.points?.length ?? r?.pointsYUp?.length ?? null, summary: r };
    })()`);
    note('route', { ok: route.ok, keys: route.keys, distance: route.distance, points: route.points });
    await sleep(800);
    await capture(cdp, '05_bigmap_route.png');

    // Return with M
    await tap(cdp, 'm', 'KeyM', 77);
    await sleep(600);
    const back = await state(cdp);
    note('return_explore', { beforeMap: beforeMap.player, after: back.player, mode: back.mode, delta_m: Number(Math.hypot(back.player.x - beforeMap.player.x, back.player.y - beforeMap.player.y).toFixed(3)), heading_delta: Number((back.player.heading_deg - beforeMap.player.heading_deg).toFixed(2)) });
    await capture(cdp, '06_return_explore.png');

    // Esc closes map?
    await tap(cdp, 'm', 'KeyM', 77);
    await sleep(400);
    const opened = await state(cdp);
    await tap(cdp, 'Escape', 'Escape', 27);
    await sleep(400);
    const esc = await state(cdp);
    note('esc_close_map', { opened_mode: opened.mode, after_esc_mode: esc.mode });

    fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
    cdp.close();
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
