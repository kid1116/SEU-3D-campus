# 校园 3D 外部 CC0 贴图与 HDRI 素材库

> 目录：`data/textures/`　 生成日期：2026-12-20（PT）　结构化清单元数据见 [`manifest.json`](manifest.json)，植物/小品与图生 3D 工作流见 [`external_assets_and_workflows.md`](external_assets_and_workflows.md)。

## 1. 目录结构

```
data/textures/
├── README.md
├── manifest.json
├── external_assets_and_workflows.md
├── hdri/
│   ├── noon_grass_1k.hdr
│   └── kloofendal_43d_clear_puresky_1k.hdr
└── pbr/
    ├── light_stone_facade/
    ├── red_brick_facade/
    ├── fair_faced_concrete_wall/
    ├── plaza_stone_paving/
    ├── asphalt_road/
    ├── campus_lawn_grass/
    └── dark_metal_aluminum/
```

## 2. PBR 贴图集清单（全部 1K = 1024×1024，CC0-1.0）

| id | 用途 | 来源资产 | 文件 | 体积 | 平均基色 | 建议对应材质 |
|---|---|---|---|---|---|---|
| `light_stone_facade` | 浅色石材/花岗岩砖立面 | [Poly Haven · stone_tile_wall](https://polyhaven.com/a/stone_tile_wall) | 5（ao, arm, diff, nor_gl, rough） | 2.11 MB | `#a9a4a0` | `mat_stone_wall`, `mat_plinth_granite`, `mat_colonnade_cream`, `preset:stone` |
| `red_brick_facade` | 红砖/暖色砖墙立面 | [Poly Haven · red_brick_03](https://polyhaven.com/a/red_brick_03) | 5（ao, arm, diff, nor_gl, rough） | 2.50 MB | `#6a534b` | `preset:red-brick`, `preset:warm-brick` |
| `fair_faced_concrete_wall` | 清水混凝土/灰白建筑外墙 | [Poly Haven · concrete_wall_009](https://polyhaven.com/a/concrete_wall_009) | 5（ao, arm, diff, nor_gl, rough） | 3.22 MB | `#a0988b` | `mat_buildings`, `preset:concrete` |
| `plaza_stone_paving` | 广场石材铺装/人行地砖 | [Poly Haven · concrete_pavement](https://polyhaven.com/a/concrete_pavement) | 5（ao, arm, diff, nor_gl, rough） | 4.26 MB | `#7f7466` | `preset:footway` |
| `asphalt_road` | 沥青路面 | [Poly Haven · clean_asphalt](https://polyhaven.com/a/clean_asphalt) | 5（ao, arm, diff, nor_gl, rough） | 3.57 MB | `#444646` | `mat_roads`, `preset:asphalt` |
| `campus_lawn_grass` | 校园草坪/绿地 | [ambientCG · Grass005](https://ambientcg.com/view?id=Grass005) | 4（ao, diff, nor_gl, rough） | 5.85 MB | `#65832b` | `mat_green`, `preset:grass`, `preset:forest` |
| `dark_metal_aluminum` | 深色金属/铝合金 | [ambientCG · Metal046A](https://ambientcg.com/view?id=Metal046A) | 4（diff, metal, nor_gl, rough） | 2.11 MB | `#5c5c5e` | `mat_rib_steel`, `mat_roof_slate` |

通道说明：`diff` = 基色/albedo（sRGB）；`nor_gl` = OpenGL 法线（Three.js 默认约定）；`rough` = 粗糙度；`ao` = 环境光遮蔽；`arm` = 合并贴图（R=AO，G=Roughness，B=Metalness，glTF ORM 排列）；`metal` = 金属度。

## 3. 晴天 HDRI 清单（CC0-1.0）

| id | 文件 | 分辨率 | 体积 | 说明 |
|---|---|---|---|---|
| `noon_grass` | [`hdri/noon_grass_1k.hdr`](https://polyhaven.com/a/noon_grass) | 1K (1024x512) | 1.56 MB | 首选：晴朗正午户外草地，蓝天少云，地面为绿色草地，光照自然。推荐作为白天预设的 IBL 环境光；若用作可见天空盒，地平线以下是草地 |
| `kloofendal_43d_clear_puresky` | [`hdri/kloofendal_43d_clear_puresky_1k.hdr`](https://polyhaven.com/a/kloofendal_43d_clear_puresky) | 1K (1024x512) | 1.18 MB | 备选：正午晴空（pure sky），天空干净、几乎无前景遮挡。适合只做天空/环境光；原图太阳附近有薄云与强光晕，色调偏亮，接入时建议适当降低 environmentIntensity 或曝光 |

## 4. 体积汇总

- PBR 贴图集 7 套：23,607,927 bytes（23.61 MB）
- HDRI 2 个：2,741,663 bytes（2.74 MB）
- 素材合计：26,349,590 bytes（26.35 MB），不含本文档与清单文件
- 如需进一步减小体积，可以不加载 `arm` 合并贴图（它与单独的 ao/rough 内容重复），或在打包时转成 WebP/KTX2。

## 5. 核验结果

- 所有 `.jpg` 均用 Python PIL 打开并完整解码（`verify()` + `load()`），尺寸均为 1024×1024，无损坏。
- 两个 `.hdr` 文件头均为 `#?RADIANCE`，格式 `32-bit_rle_rgbe`，分辨率行 `-Y 512 +X 1024`，并用 RGBE 解码器完整解码，无 NaN。
- 已查看每套贴图的基色图与 HDRI 预览，确认内容与用途相符（浅灰石砖、红砖、清水混凝土、方形铺装、干净沥青、绿色草坪、深色金属、晴朗白天）。
- `manifest.json` 记录了每个文件的 bytes 与 sha256，便于后续校验。

## 6. 协议说明

- Poly Haven 全部资产为 **CC0-1.0**（https://polyhaven.com/license）：可免费商用、修改、再分发，无需署名。
- ambientCG 全部资产为 **CC0-1.0**（https://docs.ambientcg.com/license/）。
- CC0 法律文本：https://creativecommons.org/publicdomain/zero/1.0/

## 7. 项目渲染管线对齐

- 引擎：Three.js ^0.170 (WebGL) + Vite + Electron；材质：THREE.MeshStandardMaterial（金属-粗糙度 PBR）。
- 当前环境光：viewport.ts 使用 RoomEnvironment + PMREMGenerator 生成环境贴图，environmentIntensity=0.55；尚未加载 HDRI。
- 色调映射：ACESFilmicToneMapping, exposure 1.05。
- HDRI：Three.js 原生支持 .hdr（RGBELoader）与 .exr（EXRLoader）；本目录提供 .hdr。
- **注意（UV）**：当前导出的 campus_scene.glb 仅含 POSITION/NORMAL，没有 TEXCOORD_0，直接贴图不会生效；需在导出阶段生成米制 UV，或在渲染端用三平面(triplanar)投影/按世界坐标生成 UV。

## 8. 给渲染与交互 Bot 的接入示例（Three.js r170）

### 8.1 加载一套 PBR 材质

```ts
import * as THREE from 'three';

const loader = new THREE.TextureLoader();
const BASE = '/data/textures/pbr/light_stone_facade/'; // 按实际静态资源路径调整

function loadTex(url: string, srgb = false) {
  const t = loader.load(url);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  return t;
}

export function createStoneMaterial() {
  const mat = new THREE.MeshStandardMaterial({
    map: loadTex(BASE + 'stone_tile_wall_diff_1k.jpg', true),
    normalMap: loadTex(BASE + 'stone_tile_wall_nor_gl_1k.jpg'),
    roughnessMap: loadTex(BASE + 'stone_tile_wall_rough_1k.jpg'),
    aoMap: loadTex(BASE + 'stone_tile_wall_ao_1k.jpg'),
    roughness: 1.0,   // 由 roughnessMap 调制；不使用贴图时可直接用 manifest 中的建议值
    metalness: 0.0,
    envMapIntensity: 0.72,
  });
  mat.normalScale.set(0.6, 0.6);
  mat.aoMapIntensity = 0.8;
  // 只有一套 UV 时，aoMap 需要改读 uv0（Three 默认读 uv1）
  mat.aoMap!.channel = 0;
  return mat;
}
```

也可以只加载 `arm` 合并贴图，同时赋给 `aoMap`、`roughnessMap`、`metalnessMap`（Three.js 分别读取 R、G、B 通道），少下载两张图。

### 8.2 金属材质

```ts
const metal = new THREE.MeshStandardMaterial({
  map: loadTex('/data/textures/pbr/dark_metal_aluminum/metal046a_diff_1k.jpg', true),
  normalMap: loadTex('/data/textures/pbr/dark_metal_aluminum/metal046a_nor_gl_1k.jpg'),
  roughnessMap: loadTex('/data/textures/pbr/dark_metal_aluminum/metal046a_rough_1k.jpg'),
  metalnessMap: loadTex('/data/textures/pbr/dark_metal_aluminum/metal046a_metal_1k.jpg'),
  roughness: 0.36,
  metalness: 0.65,
  envMapIntensity: 1.35,
});
```

### 8.3 加载晴天 HDRI 作为 IBL 环境光 / 天空盒

```ts
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';

new RGBELoader().load('/data/textures/hdri/noon_grass_1k.hdr', (hdr) => {
  hdr.mapping = THREE.EquirectangularReflectionMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromEquirectangular(hdr).texture; // 替换当前 RoomEnvironment
  scene.environmentIntensity = 0.55;
  // 可选：作为可见天空盒（会覆盖光照预设设置的纯色背景与雾色）
  // scene.background = hdr;
  pmrem.dispose();
});
```

### 8.4 平铺（repeat）建议

| 材质 | 源贴图实际覆盖尺寸 | 建议 |
|---|---|---|
| `light_stone_facade` | 2.0 m × 2.0 m | 源贴图一张覆盖约 2.0 m × 2.0 m；按米制 UV 时 repeat = 表面尺寸(m) / 2.0 |
| `red_brick_facade` | 1.0 m × 1.0 m | 源贴图一张覆盖约 1.0 m × 1.0 m；按米制 UV 时 repeat = 表面尺寸(m) / 1.0 |
| `fair_faced_concrete_wall` | 1.805 m × 1.805 m | 源贴图一张覆盖约 1.805 m × 1.805 m；按米制 UV 时 repeat = 表面尺寸(m) / 1.805 |
| `plaza_stone_paving` | 1.8 m × 1.8 m | 源贴图一张覆盖约 1.8 m × 1.8 m；按米制 UV 时 repeat = 表面尺寸(m) / 1.8 |
| `asphalt_road` | 2.1 m × 2.1 m | 源贴图一张覆盖约 2.1 m × 2.1 m；按米制 UV 时 repeat = 表面尺寸(m) / 2.1 |
| `campus_lawn_grass` | 来源未提供 | ambientCG 未提供物理尺寸；建议草坪按约 2–4 m/张、金属按约 1 m/张试调 repeat |
| `dark_metal_aluminum` | 来源未提供 | ambientCG 未提供物理尺寸；建议草坪按约 2–4 m/张、金属按约 1 m/张试调 repeat |

### 8.5 接入注意

1. **UV 缺失**：当前 `campus_scene.glb` 只有 `POSITION` 与 `NORMAL`，没有 `TEXCOORD_0`。需要数据与重建侧在导出时按米制生成 UV（墙面用水平距离与高度，地面用 X/Z 平面投影），或渲染端用三平面投影。
2. 贴图会增加显存占用：每张 1024×1024 RGBA 约 5.3 MB（含 mipmap）。建议按需加载，远处或低配模式可只用基色或纯色预设。
3. 全校 GLB ≤ 5 MB 的预算针对几何资产；建议贴图作为外部文件按需加载，不要全部嵌入 GLB。
4. 开发服务器默认只公开 `app/public/`，如需通过 URL 访问 `data/textures/`，需要由渲染侧配置静态资源路径或复制到公开目录（本次未改动任何项目代码）。
5. 切换黄昏、夜晚等光照预设时，纯色背景会被 HDRI 背景覆盖，建议只在白天预设使用 HDRI 作为背景，其他预设仅用作环境光或关闭。
