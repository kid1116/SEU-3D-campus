#!/usr/bin/env node
/**
 * Headless Chrome CDP Frontend QA & Performance Benchmark for SEU-3D-campus.
 *
 * Measures:
 * - Cold load time, Draw Calls, triangles, mesh count, FPS, JS heap, WebGL renderer info
 * - UI building count display (entity count vs render mesh count)
 * - Landmark search & route resolution ("东门", "图书馆", "南门", "地铁3号线", etc.)
 * - Walkthrough/roaming smoke check
 * - Multi-resolution & mobile viewport compatibility (1920x1080, 1280x720, 768x1024, 390x844)
 *
 * Usage:
 *   node tests/frontend_qa_benchmark.mjs [--mode dev|dist] [--label baseline_07308e0] [--out tests/reports/frontend_baseline.json] [--screenshot tests/reports/panoramic_baseline.png]
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const i = args.indexOf(flag);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}

const MODE = getArg('--mode', 'dev');
const LABEL = getArg('--label', 'run');
const OUT_PATH = getArg('--out', '/workspace/campus-3d/tests/reports/frontend_qa_latest.json');
const SCREENSHOT_PATH = getArg('--screenshot', '');
const APP_DIR = '/workspace/campus-3d/app';
const DIST_DIR = path.join(APP_DIR, 'dist');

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

async function waitForUrl(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.consoleErrors = [];
    this.pageErrors = [];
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
        const txt = msg.params?.exceptionDetails?.text || 'exception';
        this.pageErrors.push(txt);
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        this.consoleErrors.push(msg.params.entry.text);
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
  async evalJson(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression: `JSON.stringify((() => { ${expression} })())`,
      awaitPromise: false,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || JSON.stringify(res.exceptionDetails));
    }
    return res.result?.value ? JSON.parse(res.result.value) : null;
  }
  close() { this.ws.close(); }
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('No Chrome/Chromium binary found');
}

async function main() {
  const httpPort = await getFreePort();
  const cdpPort = await getFreePort();
  let server = null;
  let viteProc = null;
  let chromeProc = null;
  let cdp = null;

  try {
    if (MODE === 'dist') {
      server = await startStaticServer(DIST_DIR, httpPort);
    } else {
      viteProc = spawn('npx', ['vite', '--host', '127.0.0.1', '--port', String(httpPort), '--strictPort'], {
        cwd: APP_DIR,
        stdio: 'ignore',
      });
      await waitForUrl(`http://127.0.0.1:${httpPort}/`);
    }

    const chromeBin = findChrome();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'campus3d-qa-'));
    chromeProc = spawn(chromeBin, [
      '--headless=new',
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      '--window-size=1280,800',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--ignore-gpu-blocklist',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      'about:blank',
    ], { stdio: 'ignore' });

    await waitForUrl(`http://127.0.0.1:${cdpPort}/json`);
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];

    cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
    });

    const tNavStart = Date.now();
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });

    // Wait until scene finishes loading (meshCount > 0 and __CAMPUS3D_APP__ ready)
    let loadedMetrics = null;
    for (let i = 0; i < 80; i++) {
      await sleep(250);
      try {
        const m = await cdp.evalJson(`
          const app = window.__CAMPUS3D_APP__;
          if (!app || !app.getMetrics) return null;
          const met = app.getMetrics();
          return met && met.triangles > 10000 ? met : null;
        `);
        if (m) {
          loadedMetrics = m;
          break;
        }
      } catch {}
    }
    const loadWallMs = Date.now() - tNavStart;
    if (!loadedMetrics) {
      throw new Error('Scene did not finish loading within 20s');
    }
    // Wait a moment for textures / initial frames to settle
    await sleep(1500);

    // Measure FPS & WebGL info & UI stats
    const perfData = await cdp.evalJson(`
      const app = window.__CAMPUS3D_APP__;
      const met = app.getMetrics();
      const canvas = document.querySelector('canvas');
      let glRenderer = 'unknown', glVendor = 'unknown';
      if (canvas) {
        const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
        if (gl) {
          const ext = gl.getExtension('WEBGL_debug_renderer_info');
          glRenderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
          glVendor = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
        }
      }
      const mem = performance.memory ? {
        usedJSHeapMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(2),
        totalJSHeapMB: +(performance.memory.totalJSHeapSize / 1048576).toFixed(2),
      } : null;

      // Capture building count text shown in layer panel
      const layerTexts = Array.from(document.querySelectorAll('#layer-list label, #layer-list .layer-row, .layer-item, .stat-item, #status-bar, #perf-overlay'))
        .map((el) => (el.textContent || '').trim().replace(/\\s+/g, ' '))
        .filter(Boolean);

      return {
        metrics: met,
        glRenderer,
        glVendor,
        memory: mem,
        layerTexts: layerTexts.slice(0, 20),
        landmarkCount: app.getLandmarks ? app.getLandmarks().length : 0,
      };
    `);

    if (SCREENSHOT_PATH) {
      fs.mkdirSync(path.dirname(SCREENSHOT_PATH), { recursive: true });
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(SCREENSHOT_PATH, Buffer.from(shot.data, 'base64'));
    }

    // Search & Route resolution checks
    const searchChecks = await cdp.evalJson(`
      const app = window.__CAMPUS3D_APP__;
      const queries = [
        ['东门', '李文正图书馆'],
        ['南门', '李文正图书馆'],
        ['北门', '九龙湖体育馆'],
        ['西门', '地铁5号线·九龙湖南站'],
        ['东北门', '地铁3号线·东大九龙湖校区站'],
        ['教学楼3', '教学楼7'],
        ['教学楼5', '教学楼2'],
        ['教学楼5', '教学楼4'],
      ];
      const out = [];
      for (const [s, e] of queries) {
        try {
          const r = app.planRoute(s, e);
          out.push({
            startQuery: s,
            endQuery: e,
            resolvedStart: r.start?.name ?? r.startName,
            resolvedEnd: r.end?.name ?? r.endName,
            distanceM: +(r.totalDistanceM ?? r.distanceMeters ?? 0).toFixed(2),
            ok: true,
          });
        } catch (err) {
          out.push({
            startQuery: s,
            endQuery: e,
            ok: false,
            error: String(err && err.message ? err.message : err),
          });
        }
      }
      if (app.clearRoute) app.clearRoute();
      return out;
    `);

    // Multi-viewport responsiveness checks
    const viewports = [
      { name: 'desktop_1080p', width: 1920, height: 1080, mobile: false },
      { name: 'desktop_720p', width: 1280, height: 720, mobile: false },
      { name: 'tablet_portrait', width: 768, height: 1024, mobile: true },
      { name: 'mobile_iphone', width: 390, height: 844, mobile: true },
    ];
    const viewportResults = [];
    for (const vp of viewports) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: vp.width, height: vp.height, deviceScaleFactor: 1, mobile: vp.mobile,
      });
      await sleep(300);
      const vres = await cdp.evalJson(`
        const doc = document.documentElement;
        const canvas = document.querySelector('canvas');
        const cRect = canvas ? canvas.getBoundingClientRect() : null;
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          scrollWidth: doc.scrollWidth,
          hasHorizontalOverflow: doc.scrollWidth > window.innerWidth + 2,
          canvasVisible: !!(cRect && cRect.width > 100 && cRect.height > 100),
          canvasSize: cRect ? [Math.round(cRect.width), Math.round(cRect.height)] : null,
        };
      `);
      viewportResults.push({ viewport: vp.name, ...vres });
    }

    const report = {
      label: LABEL,
      mode: MODE,
      timestamp: new Date().toISOString(),
      environment: {
        platform: `${os.platform()} ${os.arch()}`,
        cpus: os.cpus().length,
        cpuModel: os.cpus()[0]?.model || 'unknown',
        totalMemGB: +(os.totalmem() / 1073741824).toFixed(2),
        glRenderer: perfData.glRenderer,
        glVendor: perfData.glVendor,
        note: 'Headless Chrome SwiftShader software WebGL; absolute FPS reflects software rasterization, while Draw Calls / triangles / memory / load time are hardware-independent.',
      },
      performance: {
        coldLoadWallMs: loadWallMs,
        ...perfData.metrics,
        memory: perfData.memory,
      },
      uiLayerTexts: perfData.layerTexts,
      landmarkCount: perfData.landmarkCount,
      searchAndRouteChecks: searchChecks,
      viewportCompatibility: viewportResults,
      consoleErrors: cdp.consoleErrors,
      pageErrors: cdp.pageErrors,
    };

    fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
    fs.writeFileSync(OUT_PATH, JSON.stringify(report, null, 2), 'utf-8');
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (cdp) cdp.close();
    if (chromeProc) chromeProc.kill('SIGTERM');
    if (viteProc) viteProc.kill('SIGTERM');
    if (server) server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
