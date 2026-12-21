import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';

const APP_DIR = '/workspace/campus-3d/app';
const REPORT_DIR = '/workspace/campus-3d/tests/reports';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VIEWER_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>html,body{margin:0;padding:0;overflow:hidden;width:1440px;height:900px;background:#87c2ff;}</style>
<script type="importmap">
{
  "imports": {
    "three": "/node_modules/three/build/three.module.js",
    "three/addons/": "/node_modules/three/examples/jsm/"
  }
}
</script>
</head>
<body>
<script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(1440, 900);
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x88c4ff);

const hemi = new THREE.HemisphereLight(0xdff0ff, 0x7c8678, 1.05);
scene.add(hemi);
const sun1 = new THREE.DirectionalLight(0xfff5e4, 1.6);
sun1.position.set(220, 320, 260);
scene.add(sun1);
const sun2 = new THREE.DirectionalLight(0xdbeafe, 0.9);
sun2.position.set(-220, 220, -240);
scene.add(sun2);

const camera = new THREE.PerspectiveCamera(45, 1440 / 900, 0.2, 6000);

const loader = new GLTFLoader();
loader.load('/dist/data/processed/campus_scene.glb', (gltf) => {
  scene.add(gltf.scene);
  window.__SIGNAGE_READY__ = true;
  window.__SHOT__ = (pos, target) => {
    camera.position.set(pos[0], pos[1], pos[2]);
    camera.lookAt(target[0], target[1], target[2]);
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    return true;
  };
  renderer.render(scene, camera);
});
</script>
</body>
</html>`;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.glb': 'model/gltf-binary',
};

const srv = http.createServer((req, res) => {
  const u = decodeURIComponent((req.url || '/').split('?')[0]);
  if (u === '/' || u === '/index.html') {
    res.writeHead(200, { 'Content-Type': MIME['.html'] });
    res.end(VIEWER_HTML);
    return;
  }
  const fp = path.join(APP_DIR, u);
  if (!fp.startsWith(APP_DIR) || !fs.existsSync(fp)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const ext = path.extname(fp);
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(res);
});

const httpPort = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const cdpPort = await new Promise((resolve, reject) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  s.on('error', reject);
});

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'signage-prof-'));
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
ws.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
});
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalExpr = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;

await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });

for (let i = 0; i < 60; i++) {
  await sleep(500);
  if (await evalExpr('Boolean(window.__SIGNAGE_READY__)')) break;
}

const shots = [
  { name: 'signage_library', pos: [-141.45, 11.5, -15.0], target: [-141.45, 9.5, -35.1] },
  { name: 'signage_west_gate', pos: [-860.0, 9.0, 92.84], target: [-841.1, 8.2, 92.84] },
  { name: 'signage_south_gate', pos: [-103.55, 8.0, 678.0], target: [-103.55, 6.2, 654.8] },
  { name: 'signage_east_gate', pos: [900.0, 7.0, -15.78], target: [879.0, 5.5, -15.78] },
  { name: 'signage_north_gate', pos: [237.94, 9.0, -745.0], target: [237.94, 7.8, -720.0] },
];

for (const s of shots) {
  await evalExpr(`window.__SHOT__(${JSON.stringify(s.pos)}, ${JSON.stringify(s.target)})`);
  await sleep(300);
  const cap = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(REPORT_DIR, `${s.name}.png`), Buffer.from(cap.result.data, 'base64'));
  console.log('saved', s.name);
}

chrome.kill('SIGTERM');
srv.close();
