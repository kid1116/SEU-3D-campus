import { defineConfig } from 'vite';
import path from 'node:path';
import fs from 'node:fs';

const processedDir = path.resolve(__dirname, '../data/processed');
const texturesDir = path.resolve(__dirname, '../data/textures');
const staticMounts: Array<{ prefix: string; dir: string }> = [
  { prefix: '/data/processed', dir: processedDir },
  { prefix: '/data/textures', dir: texturesDir },
  { prefix: '/tests/fixtures', dir: path.resolve(__dirname, '../tests/fixtures') },
];

const MIME_MAP: Record<string, string> = {
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.json': 'application/json; charset=utf-8',
  '.obj': 'text/plain; charset=utf-8',
  '.mtl': 'text/plain; charset=utf-8',
  '.hdr': 'application/octet-stream',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

const RELEASE_ASSETS = ['active_scene.json', 'campus_scene.json', 'campus_scene.glb', 'road_graph.json', 'collision_walkable.json', 'vegetation.json', 'road_details.glb'];

// 仅打包运行时实际引用的 HDRI 与 PBR 贴图（Poly Haven 使用合并 arm 图，避免冗余 ao/rough 增大体积）
const RUNTIME_TEXTURES = [
  'hdri/noon_grass_1k.hdr',
  'pbr/light_stone_facade/stone_tile_wall_diff_1k.jpg',
  'pbr/light_stone_facade/stone_tile_wall_nor_gl_1k.jpg',
  'pbr/light_stone_facade/stone_tile_wall_arm_1k.jpg',
  'pbr/red_brick_facade/red_brick_03_diff_1k.jpg',
  'pbr/red_brick_facade/red_brick_03_nor_gl_1k.jpg',
  'pbr/red_brick_facade/red_brick_03_arm_1k.jpg',
  'pbr/fair_faced_concrete_wall/concrete_wall_009_diff_1k.jpg',
  'pbr/fair_faced_concrete_wall/concrete_wall_009_nor_gl_1k.jpg',
  'pbr/fair_faced_concrete_wall/concrete_wall_009_arm_1k.jpg',
  'pbr/plaza_stone_paving/concrete_pavement_diff_1k.jpg',
  'pbr/plaza_stone_paving/concrete_pavement_nor_gl_1k.jpg',
  'pbr/plaza_stone_paving/concrete_pavement_arm_1k.jpg',
  'pbr/asphalt_road/clean_asphalt_diff_1k.jpg',
  'pbr/asphalt_road/clean_asphalt_nor_gl_1k.jpg',
  'pbr/asphalt_road/clean_asphalt_arm_1k.jpg',
  'pbr/campus_lawn_grass/grass005_diff_1k.jpg',
  'pbr/campus_lawn_grass/grass005_nor_gl_1k.jpg',
  'pbr/campus_lawn_grass/grass005_ao_1k.jpg',
  'pbr/campus_lawn_grass/grass005_rough_1k.jpg',
  'pbr/dark_metal_aluminum/metal046a_diff_1k.jpg',
  'pbr/dark_metal_aluminum/metal046a_nor_gl_1k.jpg',
  'pbr/dark_metal_aluminum/metal046a_rough_1k.jpg',
  'pbr/dark_metal_aluminum/metal046a_metal_1k.jpg',
  'road/sidewalk_paver_diff.jpg',
  'road/sidewalk_paver_nor.jpg',
  'road/sidewalk_paver_arm.jpg',
  'road/curb_stone_diff.jpg',
  'road/curb_stone_nor.jpg',
  'road/curb_stone_arm.jpg',
  'vegetation/bark_color.jpg',
  'vegetation/bark_camphor_color.jpg',
  'vegetation/bark_normal.jpg',
  'vegetation/foliage_broadleaf.png',
  'vegetation/foliage_shrub.png',
];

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
        const texOutRoot = path.resolve(__dirname, 'dist/data/textures');
        for (const rel of RUNTIME_TEXTURES) {
          const src = path.join(texturesDir, rel);
          if (fs.existsSync(src)) {
            const dest = path.join(texOutRoot, rel);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(src, dest);
          }
        }
      },
    },
  ],
});
