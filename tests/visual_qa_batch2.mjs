
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';

const DIST_DIR = '/workspace/campus-3d/app/dist';
const OUT_DIR = '/workspace/campus-3d/tests/visual_qa_batch2';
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
      if (!filePath.startsWith(rootDir)) { res.writeHead(403); res.end('Forbidden'); return; }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) { res.writeHead(404); res.end('Not found'); return; }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDPClient {
  constructor(wsUrl) { this.ws = new WebSocket(wsUrl); this.id = 0; this.pending = new Map(); this.listeners = new Map(); }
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

async function ctrlDrag(cdp, x1, y1, x2, y2, steps = 12) {
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, modifiers: 2 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1, modifiers: 2 });
  for (let i = 1; i <= steps; i++) {
    const x = x1 + ((x2 - x1) * i) / steps;
    const y = y1 + ((y2 - y1) * i) / steps;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1, modifiers: 2 });
    await sleep(30);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1, modifiers: 2 });
  await sleep(250);
}

async function wheelZoom(cdp, x, y, deltaY, times = 5) {
  for (let i = 0; i < times; i++) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
    await sleep(90);
  }
  await sleep(300);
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

async function focus(cdp, name) {
  const ok = await evalJS(cdp, `(() => {
    const items = Array.from(document.querySelectorAll('.landmark-list-item'));
    const btn = items.find(el => el.textContent.includes(${JSON.stringify(name)}));
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  console.log('focus', name, ok);
  await sleep(1600);
  return ok;
}

async function main() {
  const httpPort = await getFreePort();
  const cdpPort = await getFreePort();
  const server = await startStaticServer(DIST_DIR, httpPort);
  const chrome = spawn('/usr/bin/google-chrome', [
    '--headless=new', '--no-sandbox', '--disable-dev-shm-usage',
    '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist',
    '--window-size=1440,900', `--remote-debugging-port=${cdpPort}`,
    '--user-data-dir=/tmp/campus3d-qa-batch2-' + cdpPort, 'about:blank',
  ], { stdio: 'ignore' });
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
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });
    let metrics = null;
    for (let i = 0; i < 80; i++) {
      await sleep(400);
      metrics = await evalJS(cdp, 'window.__CAMPUS3D_APP__ ? window.__CAMPUS3D_APP__.getMetrics() : null');
      if (metrics && metrics.triangles > 20000) break;
    }
    await sleep(2500);
    await capture(cdp, '00_overview.png');
    await evalJS(cdp, `(() => {
      const sel = document.getElementById('landmark-mode');
      if (sel) { sel.value = 'none'; sel.dispatchEvent(new Event('change')); }
    })()`);

    const shots = [
      ['至善亭', '01_zhishan'],
      ['九龙湖校区南门', '02_south_gate'],
      ['九龙湖校区北门', '03_north_gate'],
      ['九龙湖校区西门', '04_west_gate'],
      ['九龙湖校区东门', '05_east_gate'],
      ['九龙湖校区东北门', '06_northeast_gate'],
      ['焦廷标馆', '07_jiao'],
      ['圆形报告厅', '08_auditorium'],
      ['李文正图书馆', '09_library'],
      ['九龙湖体育馆', '10_gym'],
    ];
    for (const [name, prefix] of shots) {
      await focus(cdp, name);
      await capture(cdp, `${prefix}_aerial.png`);
      await ctrlDrag(cdp, 880, 430, 860, 560, 12);
      await wheelZoom(cdp, 880, 450, -280, 4);
      await capture(cdp, `${prefix}_close.png`);
      // zoom back a bit so next focus isn't stuck too close? landmark click should refit
    }
    metrics = await evalJS(cdp, 'window.__CAMPUS3D_APP__.getMetrics()');
    fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify({ metrics }, null, 2));
    console.log('METRICS', JSON.stringify(metrics));
    cdp.close();
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
