import * as THREE from 'three';

export type PbrTextureSetId =
  | 'light_stone_facade'
  | 'red_brick_facade'
  | 'fair_faced_concrete_wall'
  | 'plaza_stone_paving'
  | 'asphalt_road'
  | 'campus_lawn_grass'
  | 'dark_metal_aluminum'
  | 'glass_curtain_procedural';

interface PbrSetDefinition {
  baseDir: string;
  tileMeters: number;
  diff: string;
  norGl: string;
  arm?: string;
  ao?: string;
  rough?: string;
  metal?: string;
  normalScale: number;
  aoIntensity: number;
  defaultRoughness: number;
  defaultMetalness: number;
  envMapIntensity: number;
}

const PBR_DEFINITIONS: Record<Exclude<PbrTextureSetId, 'glass_curtain_procedural'>, PbrSetDefinition> = {
  light_stone_facade: {
    baseDir: './data/textures/pbr/light_stone_facade/',
    tileMeters: 3.2,
    diff: 'stone_tile_wall_diff_1k.jpg',
    norGl: 'stone_tile_wall_nor_gl_1k.jpg',
    arm: 'stone_tile_wall_arm_1k.jpg',
    normalScale: 0.55,
    aoIntensity: 0.72,
    defaultRoughness: 0.92,
    defaultMetalness: 0.0,
    envMapIntensity: 0.75,
  },
  red_brick_facade: {
    baseDir: './data/textures/pbr/red_brick_facade/',
    tileMeters: 2.0,
    diff: 'red_brick_03_diff_1k.jpg',
    norGl: 'red_brick_03_nor_gl_1k.jpg',
    arm: 'red_brick_03_arm_1k.jpg',
    normalScale: 0.65,
    aoIntensity: 0.78,
    defaultRoughness: 0.95,
    defaultMetalness: 0.0,
    envMapIntensity: 0.68,
  },
  fair_faced_concrete_wall: {
    baseDir: './data/textures/pbr/fair_faced_concrete_wall/',
    tileMeters: 3.6,
    diff: 'concrete_wall_009_diff_1k.jpg',
    norGl: 'concrete_wall_009_nor_gl_1k.jpg',
    arm: 'concrete_wall_009_arm_1k.jpg',
    normalScale: 0.45,
    aoIntensity: 0.65,
    defaultRoughness: 0.9,
    defaultMetalness: 0.0,
    envMapIntensity: 0.72,
  },
  plaza_stone_paving: {
    baseDir: './data/textures/pbr/plaza_stone_paving/',
    tileMeters: 3.0,
    diff: 'concrete_pavement_diff_1k.jpg',
    norGl: 'concrete_pavement_nor_gl_1k.jpg',
    arm: 'concrete_pavement_arm_1k.jpg',
    normalScale: 0.45,
    aoIntensity: 0.68,
    defaultRoughness: 0.92,
    defaultMetalness: 0.0,
    envMapIntensity: 0.65,
  },
  asphalt_road: {
    baseDir: './data/textures/pbr/asphalt_road/',
    tileMeters: 4.2,
    diff: 'clean_asphalt_diff_1k.jpg',
    norGl: 'clean_asphalt_nor_gl_1k.jpg',
    arm: 'clean_asphalt_arm_1k.jpg',
    normalScale: 0.5,
    aoIntensity: 0.6,
    defaultRoughness: 0.95,
    defaultMetalness: 0.0,
    envMapIntensity: 0.55,
  },
  campus_lawn_grass: {
    baseDir: './data/textures/pbr/campus_lawn_grass/',
    tileMeters: 6.0,
    diff: 'grass005_diff_1k.jpg',
    norGl: 'grass005_nor_gl_1k.jpg',
    ao: 'grass005_ao_1k.jpg',
    rough: 'grass005_rough_1k.jpg',
    normalScale: 0.45,
    aoIntensity: 0.65,
    defaultRoughness: 0.95,
    defaultMetalness: 0.0,
    envMapIntensity: 0.48,
  },
  dark_metal_aluminum: {
    baseDir: './data/textures/pbr/dark_metal_aluminum/',
    tileMeters: 2.4,
    diff: 'metal046a_diff_1k.jpg',
    norGl: 'metal046a_nor_gl_1k.jpg',
    rough: 'metal046a_rough_1k.jpg',
    metal: 'metal046a_metal_1k.jpg',
    normalScale: 0.45,
    aoIntensity: 0.0,
    defaultRoughness: 0.42,
    defaultMetalness: 0.68,
    envMapIntensity: 1.35,
  },
};

export interface LoadedPbrTextures {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap?: THREE.Texture;
  metalnessMap?: THREE.Texture;
  aoMap?: THREE.Texture;
  normalScale: number;
  aoIntensity: number;
  defaultRoughness: number;
  defaultMetalness: number;
  envMapIntensity: number;
}

class PbrTextureLibrary {
  private readonly cache = new Map<PbrTextureSetId, LoadedPbrTextures>();
  private maxAnisotropy = 8;

  public setMaxAnisotropy(anisotropy: number): void {
    this.maxAnisotropy = Math.min(8, Math.max(1, anisotropy));
  }

  private readonly retryHooks = new Map<PbrTextureSetId, Array<() => void>>();

  public getSet(id: PbrTextureSetId): LoadedPbrTextures {
    const existing = this.cache.get(id);
    if (existing) {
      const hooks = this.retryHooks.get(id);
      if (hooks) {
        for (const ensure of hooks) ensure();
      }
      return existing;
    }

    if (id === 'glass_curtain_procedural') {
      const glass = this.createProceduralGlassCurtainSet();
      this.cache.set(id, glass);
      return glass;
    }

    const def = PBR_DEFINITIONS[id];
    const repeat = 1 / def.tileMeters;
    const hooks: Array<() => void> = [];

    const loadTex = (file: string, srgb: boolean): THREE.Texture => {
      const url = def.baseDir + file;
      const tex = new THREE.Texture();
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(repeat, repeat);
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.anisotropy = this.maxAnisotropy;

      let loaded = false;
      let loading = false;

      const fetchImg = (attempt: number): void => {
        if (loaded) return;
        loading = true;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          loaded = true;
          loading = false;
          tex.image = img;
          tex.needsUpdate = true;
        };
        img.onerror = () => {
          loading = false;
          if (attempt < 3) {
            setTimeout(() => fetchImg(attempt + 1), 150 * (attempt + 1));
          }
        };
        img.src = attempt === 0 ? url : `${url}?retry=${attempt}`;
      };

      hooks.push(() => {
        if (!loaded && !loading) fetchImg(1);
      });

      fetchImg(0);
      return tex;
    };

    const map = loadTex(def.diff, true);
    const normalMap = loadTex(def.norGl, false);

    let roughnessMap: THREE.Texture | undefined;
    let metalnessMap: THREE.Texture | undefined;
    let aoMap: THREE.Texture | undefined;

    if (def.arm) {
      const arm = loadTex(def.arm, false);
      arm.channel = 0;
      aoMap = arm;
      roughnessMap = arm;
      metalnessMap = arm;
    } else {
      if (def.ao) {
        aoMap = loadTex(def.ao, false);
        aoMap.channel = 0;
      }
      if (def.rough) roughnessMap = loadTex(def.rough, false);
      if (def.metal) metalnessMap = loadTex(def.metal, false);
    }

    const bundle: LoadedPbrTextures = {
      map,
      normalMap,
      roughnessMap,
      metalnessMap,
      aoMap,
      normalScale: def.normalScale,
      aoIntensity: def.aoIntensity,
      defaultRoughness: def.defaultRoughness,
      defaultMetalness: def.defaultMetalness,
      envMapIntensity: def.envMapIntensity,
    };

    this.retryHooks.set(id, hooks);
    this.cache.set(id, bundle);
    return bundle;
  }

  /**
   * 程序化生成建筑玻璃幕墙窗格 PBR 贴图（单张对应 3.6m 宽 × 3.8m 层高，含深灰铝型材竖挺/横梁与室内明暗变化）
   */
  private createProceduralGlassCurtainSet(): LoadedPbrTextures {
    const size = 512;
    const cols = 3;
    const rows = 2;
    const cellW = size / cols;
    const cellH = size / rows;

    const diffCanvas = document.createElement('canvas');
    diffCanvas.width = size;
    diffCanvas.height = size;
    const dCtx = diffCanvas.getContext('2d')!;

    const roughCanvas = document.createElement('canvas');
    roughCanvas.width = size;
    roughCanvas.height = size;
    const rCtx = roughCanvas.getContext('2d')!;

    const normalCanvas = document.createElement('canvas');
    normalCanvas.width = size;
    normalCanvas.height = size;
    const nCtx = normalCanvas.getContext('2d')!;

    // 背景：深灰铝合金窗框
    dCtx.fillStyle = '#333b44';
    dCtx.fillRect(0, 0, size, size);

    // 窗框偏粗糙（~0.55），玻璃极光滑（~0.10）
    rCtx.fillStyle = 'rgb(145,145,145)';
    rCtx.fillRect(0, 0, size, size);

    // 平坦法线基色 (128,128,255)
    nCtx.fillStyle = 'rgb(128,128,255)';
    nCtx.fillRect(0, 0, size, size);

    const frameX = 11;
    const frameY = 14;
    const spandrelH = 38; // 层间背板带

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const x0 = c * cellW;
        const y0 = r * cellH;
        const gx = x0 + frameX;
        const gy = y0 + frameY;
        const gw = cellW - frameX * 2;
        const gh = cellH - frameY * 2 - spandrelH;

        // 玻璃面板轻微渐变（模拟天空与室内纵深层次）
        const grad = dCtx.createLinearGradient(gx, gy, gx, gy + gh);
        const shade = ((r * 7 + c * 13) % 5) * 4;
        grad.addColorStop(0, `rgb(${95 + shade}, ${135 + shade}, ${168 + shade})`);
        grad.addColorStop(0.55, `rgb(${68 + shade}, ${102 + shade}, ${132 + shade})`);
        grad.addColorStop(1, `rgb(${54 + shade}, ${78 + shade}, ${102 + shade})`);
        dCtx.fillStyle = grad;
        dCtx.fillRect(gx, gy, gw, gh);

        // 玻璃窗格低粗糙度
        rCtx.fillStyle = 'rgb(28,28,28)';
        rCtx.fillRect(gx, gy, gw, gh);

        // 层间不透明铝板/深色背衬
        dCtx.fillStyle = '#3c4957';
        dCtx.fillRect(gx, gy + gh + 6, gw, spandrelH - 8);
        rCtx.fillStyle = 'rgb(105,105,105)';
        rCtx.fillRect(gx, gy + gh + 6, gw, spandrelH - 8);

        // 窗框内凹倒角法线高光
        nCtx.fillStyle = 'rgb(128,162,255)';
        nCtx.fillRect(gx, gy, gw, 5);
        nCtx.fillStyle = 'rgb(128,94,255)';
        nCtx.fillRect(gx, gy + gh - 5, gw, 5);
        nCtx.fillStyle = 'rgb(162,128,255)';
        nCtx.fillRect(gx, gy, 5, gh);
        nCtx.fillStyle = 'rgb(94,128,255)';
        nCtx.fillRect(gx + gw - 5, gy, 5, gh);
      }
    }

    const repeatU = 1 / 5.4;
    const repeatV = 1 / 7.2;

    const wrap = (canvas: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture => {
      const tex = new THREE.CanvasTexture(canvas);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(repeatU, repeatV);
      tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      tex.anisotropy = this.maxAnisotropy;
      tex.needsUpdate = true;
      return tex;
    };

    return {
      map: wrap(diffCanvas, true),
      normalMap: wrap(normalCanvas, false),
      roughnessMap: wrap(roughCanvas, false),
      normalScale: 0.65,
      aoIntensity: 0,
      defaultRoughness: 0.95, // 由 roughnessMap(玻璃~0.11, 窗框~0.57) 控制
      defaultMetalness: 0.38,
      envMapIntensity: 1.65,
    };
  }
}

export const pbrTextureLibrary = new PbrTextureLibrary();

/**
 * 为缺失 TEXCOORD_0 的 BufferGeometry 按世界米制尺寸生成盒式投影 UV（1.0 UV = 1.0 米）。
 * 若网格已由建模管线导出原生 UV，则直接保留，不做覆盖。
 */
export function ensureMetricUVs(geometry: THREE.BufferGeometry): void {
  if (geometry.attributes.uv) return;
  const pos = geometry.attributes.position;
  if (!pos || pos.count === 0) return;

  if (!geometry.attributes.normal) {
    geometry.computeVertexNormals();
  }
  const norm = geometry.attributes.normal;
  const uvArray = new Float32Array(pos.count * 2);

  for (let i = 0; i < pos.count; i += 1) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = norm ? Math.abs(norm.getX(i)) : 0;
    const ny = norm ? Math.abs(norm.getY(i)) : 1;
    const nz = norm ? Math.abs(norm.getZ(i)) : 0;

    if (ny >= nx && ny >= nz) {
      // 顶面/地面（水平投影）
      uvArray[i * 2] = x;
      uvArray[i * 2 + 1] = z;
    } else if (nx >= nz) {
      // 东西朝向立面
      uvArray[i * 2] = z;
      uvArray[i * 2 + 1] = y;
    } else {
      // 南北朝向立面
      uvArray[i * 2] = x;
      uvArray[i * 2 + 1] = y;
    }
  }

  geometry.setAttribute('uv', new THREE.BufferAttribute(uvArray, 2));
}

export interface ApplyPbrOptions {
  /** 是否保留原有 baseColor 作为微调色调（与白色混合，避免贴图过暗） */
  preserveTint?: boolean;
  tintStrength?: number;
  overrideColor?: THREE.Color;
  roughness?: number;
  metalness?: number;
  envMapIntensity?: number;
}

export function applyPbrSetToMaterial(
  mat: THREE.MeshStandardMaterial,
  setId: PbrTextureSetId,
  options: ApplyPbrOptions = {}
): THREE.MeshStandardMaterial {
  const bundle = pbrTextureLibrary.getSet(setId);

  mat.map = bundle.map;
  mat.normalMap = bundle.normalMap;
  mat.normalScale.set(bundle.normalScale, bundle.normalScale);
  mat.roughnessMap = bundle.roughnessMap ?? null;
  mat.metalnessMap = bundle.metalnessMap ?? null;
  mat.aoMap = bundle.aoMap ?? null;
  if (bundle.aoMap) {
    mat.aoMapIntensity = bundle.aoIntensity;
  }

  if (options.overrideColor) {
    mat.color.copy(options.overrideColor);
  } else if (options.preserveTint) {
    const strength = options.tintStrength ?? 0.35;
    mat.color.lerp(new THREE.Color(0xffffff), 1 - strength);
  } else {
    mat.color.setHex(0xffffff);
  }

  mat.roughness = options.roughness ?? bundle.defaultRoughness;
  mat.metalness = options.metalness ?? bundle.defaultMetalness;
  mat.envMapIntensity = options.envMapIntensity ?? bundle.envMapIntensity;
  mat.needsUpdate = true;
  return mat;
}
