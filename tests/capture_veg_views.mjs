import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { spawn } from 'node:child_process';

const DIST_DIR = '/workspace/campus-3d-explore/app/dist';
const REPORT_DIR = '/workspace/campus-3d-explore/tests/reports';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIME = { '.html':'text/html; charset=utf-8', '.js':'application/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8', '.glb':'model/gltf-binary', '.png':'image/png', '.jpg':'image/jpeg', '.svg':'image/svg+xml' };
const srv = http.createServer((req, res) => {
  const u = decodeURIComponent((req.url || '/').split('?')[0]);
  const fp = path.join(DIST_DIR, u === '/' ? 'index.html' : u);
  if (!fp.startsWith(DIST_DIR) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
  fs.createReadStream(fp).pipe(res);
});
const httpPort = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const cdpPort = await new Promise((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); s.on('error', reject); });
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'explore-veg-views-'));
const chrome = spawn('/usr/bin/google-chrome', ['--headless=new', `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, '--window-size=1440,900', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox', '--disable-dev-shm-usage', 'about:blank'], { stdio: 'ignore' });
let target;
for (let i = 0; i < 40; i++) { try { target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((p) => p.type === 'page'); if (target) break; } catch {} await sleep(250); }
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const pending = new Map(); const errors = [];
ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params?.exceptionDetails?.text || 'exception'); });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const evalExpr = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
const shot = async (name) => { const data = (await send('Page.captureScreenshot', { format: 'png' })).result.data; fs.writeFileSync(path.join(REPORT_DIR, name), Buffer.from(data, 'base64')); };
function yawToward(x, y, tx, ty) { const fx = tx - x, fy = ty - y; const n = Math.hypot(fx, fy) || 1; return Math.atan2(-(fx / n), fy / n); }

await send('Runtime.enable'); await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
await send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/` });
for (let i = 0; i < 80; i++) { await sleep(700); if (await evalExpr(`Boolean(window.__CAMPUS3D_APP__ && window.__CAMPUS3D_APP__.getExploreState().active)`)) break; }
await sleep(2200);

const spots = [
  ['roadside_side', 58.0, -228.0, 78.0, -200.0],
  ['building_west', -258.0, 78.0, -224.5, 96.2],
  ['building_south', -180.0, 8.0, -150.0, 40.0],
  ['lakeside_shore', -334.11, 154.0, -320.0, 136.0],
];
const out = {};
for (const [name, x, y, tx, ty] of spots) {
  const yaw = yawToward(x, y, tx, ty);
  await evalExpr(`window.__CAMPUS3D_APP__.teleportExplore(${x}, ${y}, ${yaw})`);
  await sleep(1800);
  const st = JSON.parse(await evalExpr(`JSON.stringify({m: window.__CAMPUS3D_APP__.getMetrics(), v: window.__CAMPUS3D_APP__.getVegetationStats(), e: window.__CAMPUS3D_APP__.getExploreState()})`));
  out[name] = { drawCalls: st.m.drawCalls, triangles: st.m.triangles, veg: { high: st.v.activeHighDetail, low: st.v.activeLowDetail, shrubs: st.v.activeShrubs, culled: st.v.culled }, pos: { x: st.e.x, y: st.e.y, yawDeg: st.e.yawDeg } };
  await shot(`explore_veg_${name}.png`);
}
out.errors = errors;
console.log(JSON.stringify(out, null, 2));
chrome.kill('SIGTERM'); srv.close();
