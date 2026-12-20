import { defineConfig } from 'vite';
import path from 'node:path';
import fs from 'node:fs';

const staticMounts: Array<{ prefix: string; dir: string }> = [
  { prefix: '/data/processed', dir: path.resolve(__dirname, '../data/processed') },
  { prefix: '/tests/fixtures', dir: path.resolve(__dirname, '../tests/fixtures') },
];

const MIME_MAP: Record<string, string> = {
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.json': 'application/json; charset=utf-8',
  '.obj': 'text/plain; charset=utf-8',
  '.mtl': 'text/plain; charset=utf-8',
};

export default defineConfig({
  server: {
    port: 5173,
    fs: {
      allow: [path.resolve(__dirname, '..')],
    },
  },
  plugins: [
    {
      name: 'serve-campus-shared-assets',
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
    },
  ],
});
