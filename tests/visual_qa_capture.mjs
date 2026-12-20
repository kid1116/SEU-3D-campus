import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import net from 'node:net';

const DIST_DIR = '/workspace/campus-3d/app/dist';
const OUT_DIR = '/workspace/campus-3d/tests/visual_qa';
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
      if (!filePath.startsWith(rootDir)) {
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
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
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
      } else if (msg.method && this.listeners.has(msg.method)) {
        for (const fn of this.listeners.get(msg.method)) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() {
    this.ws.close();
  }
}

async function ctrlDrag(cdp, x1, y1, x2, y2, steps = 12) {
  // modifiers: 2 = Ctrl
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x1, y: y1, modifiers: 2 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: x1, y: y1, button: 'left', clickCount: 1, modifiers: 2 });
  for (let i = 1; i <= steps; i++) {
    const x = x1 + ((x2 - x1) * i) / steps;
    const y = y1 + ((y2 - y1) * i) / steps;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1, modifiers: 2 });
    await sleep(35);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x2, y: y2, button: 'left', clickCount: 1, modifiers: 2 });
  await sleep(300);
}

async function wheelZoom(cdp, x, y, deltaY, times = 5) {
  for (let i = 0; i < times; i++) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
    await sleep(120);
  }
  await sleep(400);
}

async function capture(cdp, filename) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const outPath = path.join(OUT_DIR, filename);
  fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
  console.log('Saved:', outPath);
}

async function evalJS(cdp, expression) {
  const res = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.text || JSON.stringify(res.exceptionDetails));
  }
  return res.result?.value;
}

async function main() {
  const httpPort = await getFreePort();
  const cdpPort = await getFreePort();
  const server = await startStaticServer(DIST_DIR, httpPort);

  const chrome = spawn('/usr/bin/google-chrome', [
    '--headless=new',
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--window-size=1440,900',
    `--remote-debugging-port=${cdpPort}`,
    '--user-data-dir=/tmp/campus3d-qa-chrome-' + cdpPort,
    'about:blank',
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
    if (!target) throw new Error('Chrome CDP failed to start');

    const cdp = new CDPClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

    const consoleErrors = [];
    const failedRequests = [];
    const loadedTextures = [];

    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        consoleErrors.push(p.args.map((a) => a.value ?? a.description).join(' '));
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      consoleErrors.push(p.exceptionDetails?.text || 'exception');
    });
    cdp.on('Network.responseReceived', (p) => {
      const url = p.response.url;
      if (p.response.status >= 400) {
        failedRequests.push({ url, status: p.response.status });
      } else if (url.includes('/data/textures/')) {
        loadedTextures.push(url.split('/data/textures/')[1]);
      }
    });
    cdp.on('Network.loadingFailed', (p) => {
      failedRequests.push({ url: p.requestId, error: p.errorText });
    });

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });

    // Wait for scene + textures to load
    let metrics = null;
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      metrics = await evalJS(cdp, 'window.__CAMPUS3D_APP__ ? window.__CAMPUS3D_APP__.getMetrics() : null');
      if (metrics && metrics.triangles > 10000) break;
    }
    // Wait extra 3s for HDRI + PBR textures to finish decoding & rendering
    await sleep(3000);
    metrics = await evalJS(cdp, 'window.__CAMPUS3D_APP__.getMetrics()');

    // Switch landmark mode to 'major' or 'off' for cleaner building inspection? Keep default on overview
    await capture(cdp, '01_overview.png');

    // Collapse or keep panel? Let's focus Library first
    const clickedLib = await evalJS(cdp, `(() => {
      const items = Array.from(document.querySelectorAll('.landmark-list-item'));
      const btn = items.find(el => el.textContent.includes('李文正图书馆'));
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    console.log('Clicked Library:', clickedLib);
    await sleep(2000);
    // Hide landmark pins so they don't block the facade
    await evalJS(cdp, `(() => {
      const sel = document.getElementById('landmark-mode');
      if (sel) { sel.value = 'none'; sel.dispatchEvent(new Event('change')); }
    })()`);
    await sleep(600);
    await capture(cdp, '02_library_aerial.png');

    // Orbit lower & zoom in for south front colonnade + steps closeup
    await ctrlDrag(cdp, 900, 450, 900, 560, 14);
    await wheelZoom(cdp, 900, 450, -300, 6);
    await sleep(800);
    await capture(cdp, '03_library_closeup.png');

    // Focus Gymnasium
    const clickedGym = await evalJS(cdp, `(() => {
      const items = Array.from(document.querySelectorAll('.landmark-list-item'));
      const btn = items.find(el => el.textContent.includes('九龙湖体育馆'));
      if (!btn) return false;
      btn.click();
      return true;
    })()`);
    console.log('Clicked Gym:', clickedGym);
    await sleep(2000);
    await capture(cdp, '04_gym_aerial.png');

    // Orbit lower & zoom in for bowl shell + 4 auxiliary halls closeup
    await ctrlDrag(cdp, 900, 450, 820, 540, 14);
    await wheelZoom(cdp, 900, 450, -300, 5);
    await sleep(800);
    await capture(cdp, '05_gym_closeup.png');

    const report = {
      metrics,
      loadedTexturesCount: loadedTextures.length,
      loadedTextures: [...new Set(loadedTextures)].sort(),
      consoleErrors,
      failedRequests,
    };
    fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify(report, null, 2));
    console.log('REPORT:', JSON.stringify(report, null, 2));
    cdp.close();
  } finally {
    chrome.kill('SIGKILL');
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
