import { defineConfig } from 'vite';
import path from 'node:path';
import fs from 'node:fs';

const processedDir = path.resolve(__dirname, '../data/processed');
const staticMounts: Array<{ prefix: string; dir: string }> = [
  { prefix: '/data/processed', dir: processedDir },
  { prefix: '/tests/fixtures', dir: path.resolve(__dirname, '../tests/fixtures') },
];

const MIME_MAP: Record<string, string> = {
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.json': 'application/json; charset=utf-8',
  '.obj': 'text/plain; charset=utf-8',
  '.mtl': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const RELEASE_ASSETS = ['active_scene.json', 'campus_scene.json', 'campus_scene.glb', 'road_graph.json'];

export default defineConfig({
  base: './',
  server: {
    port: 5173,
    fs: {
      allow: [path.resolve(__dirname, '..')],
    },
  },
  plugins: [
    {
      name: 'serve-and-bundle-campus-assets',
      configureServer(server) {
        for (const { prefix, dir } of staticMounts) {
          server.middlewares.use(prefix, (req, res, next) => {
            const reqPath = (req.url || '').split('?')[0];
            const target = path.join(dir, reqPath);
            if (target.startsWith(dir) && fs.existsSync(target) && fs.statSync(target).isFile()) {
              const ext = path.extname(target).toLowerCase();
              res.setHeader('Content-Type', MIME_MAP[ext] || 'application/octet-stream');
              fs.createReadStream(target).pipe(res);
              return;
            }
            next();
          });
        }
      },
      closeBundle() {
        const outDir = path.resolve(__dirname, 'dist/data/processed');
        fs.mkdirSync(outDir, { recursive: true });
        const batSrc = path.resolve(__dirname, '../启动校园3D.bat');
        if (fs.existsSync(batSrc)) {
          fs.copyFileSync(batSrc, path.resolve(__dirname, 'dist/启动校园3D.bat'));
        }
        for (const file of RELEASE_ASSETS) {
          const src = path.join(processedDir, file);
          if (fs.existsSync(src)) {
            fs.copyFileSync(src, path.join(outDir, file));
          }
        }
      },
    },
  ],
});
