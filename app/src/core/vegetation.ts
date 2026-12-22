import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CampusSceneData, Point2D } from '../types/scene';
import type { RuntimeLodMode } from './runtimeLod';

export type VegetationKind = 'broadleaf' | 'woodland' | 'shrub';
export type VegetationSource = 'street' | 'forest' | 'wood' | 'scrub' | 'building_around' | 'waterfront';

export interface VegetationManifestItem {
  id: string;
  species: string;
  source: string;
  source_id?: string;
  position: [number, number, number];
  rotation_z?: number;
  height?: number;
  crown_scale?: number;
  color_tint?: string;
}

export interface VegetationManifest {
  schema_version?: string;
  instances: VegetationManifestItem[];
}

export interface VegetationInstance {
  kind: VegetationKind;
  source: VegetationSource;
  x: number; // ENU X (= glTF X)
  y: number; // ENU Y (= -glTF Z)
  yaw: number;
  tiltX: number;
  tiltZ: number;
  scaleY: number;
  scaleXZ: number;
  color: THREE.Color;
  matrix: THREE.Matrix4;
}

export interface TrunkCollider {
  x: number;
  y: number;
  radius: number;
}

export interface VegetationStats {
  totalInstances: number;
  trees: number;
  shrubs: number;
  bySource: Record<VegetationSource, number>;
  byKind: Record<VegetationKind, number>;
  activeHighDetail: number;
  activeLowDetail: number;
  activeShrubs: number;
  culled: number;
}

interface PolyBox {
  polygon: Point2D[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface RoadBox {
  line: Point2D[];
  halfWidth: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const DEFAULT_ROAD_WIDTHS: Record<string, number> = {
  motorway: 16,
  primary: 14,
  primary_link: 10,
  secondary: 11,
  tertiary: 9,
  unclassified: 7,
  residential: 6,
  living_street: 5,
  service: 4.5,
  cycleway: 3,
  footway: 2.5,
  path: 2,
  steps: 2.5,
};

const STREET_TREE_ROAD_TYPES = new Set([
  'primary',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
  'service',
]);

// 双模式 LOD 距离阈值（米）：第三人称地面探索优先流畅，大地图全景展示全校植被
const LOD_PRESETS: Record<RuntimeLodMode, { high: number; low: number; shrub: number }> = {
  explore: { high: 180, low: 780, shrub: 260 },
  overview: { high: 220, low: 4600, shrub: 900 },
};
const CAMERA_MOVE_THRESHOLD_SQ = 10 * 10;
const SPAWN_CLEAR_X = -144.5;
const SPAWN_CLEAR_Y = -120.0;
const SPAWN_CLEAR_RADIUS_SQ = 14 * 14;

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makePolyBox(polygon: Point2D[]): PolyBox | null {
  if (!polygon || polygon.length < 3) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of polygon) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { polygon, minX, minY, maxX, maxY };
}

function pointInPolygon(x: number, y: number, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0];
    const yi = poly[i][1];
    const xj = poly[j][0];
    const yj = poly[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distSqPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

function isNearOrInsidePoly(x: number, y: number, box: PolyBox, buffer: number): boolean {
  if (x < box.minX - buffer || x > box.maxX + buffer || y < box.minY - buffer || y > box.maxY + buffer) {
    return false;
  }
  if (pointInPolygon(x, y, box.polygon)) return true;
  if (buffer <= 0) return false;
  const bufSq = buffer * buffer;
  const poly = box.polygon;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if (distSqPointToSegment(x, y, poly[j][0], poly[j][1], poly[i][0], poly[i][1]) <= bufSq) {
      return true;
    }
  }
  return false;
}

function isNearRoad(x: number, y: number, road: RoadBox, extraBuffer: number): boolean {
  const pad = road.halfWidth + extraBuffer;
  if (x < road.minX - pad || x > road.maxX + pad || y < road.minY - pad || y > road.maxY + pad) {
    return false;
  }
  const padSq = pad * pad;
  const line = road.line;
  for (let i = 0; i < line.length - 1; i++) {
    if (distSqPointToSegment(x, y, line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]) <= padSq) {
      return true;
    }
  }
  return false;
}

class SpatialHash {
  private readonly cellSize: number;
  private readonly cells = new Map<string, Array<{ x: number; y: number; r: number }>>();

  constructor(cellSize = 10) {
    this.cellSize = cellSize;
  }

  private key(cx: number, cy: number): string {
    return `${cx},${cy}`;
  }

  public hasNeighborWithin(x: number, y: number, minDist: number): boolean {
    const cx = Math.floor(x / this.cellSize);
    const cy = Math.floor(y / this.cellSize);
    const span = Math.ceil(minDist / this.cellSize);
    for (let dx = -span; dx <= span; dx++) {
      for (let dy = -span; dy <= span; dy++) {
        const list = this.cells.get(this.key(cx + dx, cy + dy));
        if (!list) continue;
        for (const pt of list) {
          const d = Math.max(minDist, pt.r);
          const ex = x - pt.x;
          const ey = y - pt.y;
          if (ex * ex + ey * ey < d * d) return true;
        }
      }
    }
    return false;
  }

  public insert(x: number, y: number, r: number): void {
    const cx = Math.floor(x / this.cellSize);
    const cy = Math.floor(y / this.cellSize);
    const k = this.key(cx, cy);
    let list = this.cells.get(k);
    if (!list) {
      list = [];
      this.cells.set(k, list);
    }
    list.push({ x, y, r });
  }
}

/**
 * 程序化树皮贴图（纵裂纹 + 自然色差）
 */
function createBarkTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const rand = createRng(1024);

  ctx.fillStyle = '#5e4b3c';
  ctx.fillRect(0, 0, 256, 256);

  // 纵向树皮沟壑与亮脊
  for (let i = 0; i < 220; i++) {
    const x = rand() * 256;
    const w = 1.5 + rand() * 4.5;
    const y = rand() * 256;
    const h = 30 + rand() * 110;
    const dark = rand() > 0.45;
    ctx.fillStyle = dark
      ? `rgba(42, 31, 23, ${0.28 + rand() * 0.32})`
      : `rgba(132, 112, 92, ${0.18 + rand() * 0.22})`;
    ctx.fillRect(x, y, w, h);
    if (y + h > 256) ctx.fillRect(x, 0, w, y + h - 256);
  }

  // 细微横向节理与苔藓斑点
  for (let i = 0; i < 90; i++) {
    ctx.fillStyle = `rgba(74, 86, 56, ${0.08 + rand() * 0.1})`;
    ctx.fillRect(rand() * 256, rand() * 256, 6 + rand() * 14, 2 + rand() * 4);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * 程序化树叶簇 Alpha 透明贴图（枝条 + 多片尖卵形叶片 + 叶脉明暗）
 */
function createLeafClusterTexture(denseShrub = false): THREE.CanvasTexture {
  const size = denseShrub ? 256 : 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const rand = createRng(denseShrub ? 4099 : 2048);

  ctx.clearRect(0, 0, size, size);
  const cx = size * 0.5;
  const cy = size * 0.52;

  // 1. 绘制细枝骨架
  ctx.strokeStyle = '#4e3e2d';
  ctx.lineCap = 'round';
  const branchCount = denseShrub ? 5 : 7;
  for (let b = 0; b < branchCount; b++) {
    const angle = -Math.PI * 0.92 + (b / Math.max(1, branchCount - 1)) * Math.PI * 0.84 + (rand() - 0.5) * 0.18;
    const len = size * (0.28 + rand() * 0.16);
    ctx.lineWidth = Math.max(1.5, size * 0.008);
    ctx.beginPath();
    ctx.moveTo(cx + (rand() - 0.5) * size * 0.08, cy + size * 0.16);
    ctx.quadraticCurveTo(
      cx + Math.cos(angle) * len * 0.5,
      cy + Math.sin(angle) * len * 0.5,
      cx + Math.cos(angle) * len,
      cy + Math.sin(angle) * len
    );
    ctx.stroke();
  }

  // 2. 分层绘制单片阔叶（内层偏深，外层受光偏亮）
  const leafCount = denseShrub ? 110 : 155;
  const palette = denseShrub
    ? ['#346326', '#427831', '#538e3d', '#67a64d', '#2b5420']
    : ['#3c722c', '#4c8838', '#5e9d44', '#74b355', '#315e24', '#86be61'];

  for (let i = 0; i < leafCount; i++) {
    const ring = Math.sqrt(rand());
    const angle = rand() * Math.PI * 2;
    const rx = size * (denseShrub ? 0.37 : 0.39) * ring;
    const ry = size * (denseShrub ? 0.35 : 0.37) * ring;
    const lx = cx + Math.cos(angle) * rx;
    const ly = cy + Math.sin(angle) * ry;

    const leafLen = size * (denseShrub ? 0.105 + rand() * 0.06 : 0.10 + rand() * 0.065);
    const leafWid = leafLen * (0.44 + rand() * 0.18);
    const rot = angle + (rand() - 0.5) * 0.9;

    ctx.save();
    ctx.translate(lx, ly);
    ctx.rotate(rot);

    const baseColor = palette[Math.floor(rand() * palette.length)];
    ctx.fillStyle = baseColor;
    ctx.beginPath();
    ctx.moveTo(-leafLen * 0.45, 0);
    ctx.quadraticCurveTo(0, -leafWid, leafLen * 0.55, 0);
    ctx.quadraticCurveTo(0, leafWid, -leafLen * 0.45, 0);
    ctx.closePath();
    ctx.fill();

    // 叶脉高光，增强近景质感
    ctx.strokeStyle = 'rgba(220, 245, 180, 0.28)';
    ctx.lineWidth = Math.max(0.8, size * 0.0025);
    ctx.beginPath();
    ctx.moveTo(-leafLen * 0.35, 0);
    ctx.lineTo(leafLen * 0.42, 0);
    ctx.stroke();

    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function normalizeForMerge(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!g.attributes.normal) g.computeVertexNormals();
  if (!g.attributes.uv) {
    const count = g.attributes.position.count;
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  // 统一保留 position, normal, uv
  for (const attr of Object.keys(g.attributes)) {
    if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') {
      g.deleteAttribute(attr);
    }
  }
  return g;
}

function createCurvedLeafCard(width: number, height: number, bend: number): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(width, height, 2, 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const nx = x / (width * 0.5);
    const ny = y / (height * 0.5);
    pos.setZ(i, -(nx * nx + ny * ny) * bend);
  }
  geo.computeVertexNormals();
  return geo;
}

interface TreeArchetypeGeos {
  trunkHigh: THREE.BufferGeometry;
  canopyHigh: THREE.BufferGeometry;
  trunkLow: THREE.BufferGeometry;
  canopyLow: THREE.BufferGeometry;
}

/**
 * 构建真实分叉树干 + 多层叶片簇树冠（绝非圆球或圆锥体）
 */
function buildTreeArchetype(kind: 'broadleaf' | 'woodland'): TreeArchetypeGeos {
  const rand = createRng(kind === 'broadleaf' ? 777 : 999);
  const isTall = kind === 'woodland';
  const trunkHeight = isTall ? 5.2 : 3.9;
  const baseR = isTall ? 0.24 : 0.26;
  const topR = isTall ? 0.1 : 0.13;

  // 1. 高模分叉树干（主干 + 主枝 + 次级枝）
  const trunkParts: THREE.BufferGeometry[] = [];
  const mainTrunk = new THREE.CylinderGeometry(topR, baseR, trunkHeight, 6, 1);
  mainTrunk.translate(0, trunkHeight * 0.5, 0);
  trunkParts.push(normalizeForMerge(mainTrunk));

  const limbCount = isTall ? 6 : 5;
  const branchTips: THREE.Vector3[] = [];
  for (let i = 0; i < limbCount; i++) {
    const az = (i / limbCount) * Math.PI * 2 + (rand() - 0.5) * 0.45;
    const startY = trunkHeight * (isTall ? 0.52 + (i / limbCount) * 0.4 : 0.68 + rand() * 0.24);
    const limbLen = isTall ? 1.8 + rand() * 1.1 : 2.1 + rand() * 1.0;
    const pitch = isTall ? 0.52 + rand() * 0.35 : 0.62 + rand() * 0.35;

    const limb = new THREE.CylinderGeometry(0.045, 0.1, limbLen, 5, 1);
    limb.translate(0, limbLen * 0.5, 0);
    limb.rotateZ(pitch);
    limb.rotateY(az);
    limb.translate(0, startY, 0);
    trunkParts.push(normalizeForMerge(limb));

    const tipX = -Math.sin(pitch) * Math.cos(az) * limbLen;
    const tipY = startY + Math.cos(pitch) * limbLen;
    const tipZ = Math.sin(pitch) * Math.sin(az) * limbLen;
    branchTips.push(new THREE.Vector3(tipX, tipY, tipZ));
  }
  branchTips.push(new THREE.Vector3(0, trunkHeight + (isTall ? 2.1 : 1.5), 0));

  const trunkHigh = mergeGeometries(trunkParts, false)!;
  trunkParts.forEach((p) => p.dispose());

  // 2. 高模多层交叉叶片簇树冠
  const canopyParts: THREE.BufferGeometry[] = [];
  for (const tip of branchTips) {
    const clusterPairs = 2;
    for (let c = 0; c < clusterPairs; c++) {
      const cardW = (isTall ? 3.1 : 3.65) * (0.88 + rand() * 0.28);
      const cardH = cardW * (0.88 + rand() * 0.2);
      const card = createCurvedLeafCard(cardW, cardH, 0.28);
      card.rotateX((rand() - 0.5) * 0.55);
      card.rotateY((c / clusterPairs) * Math.PI * 0.5 + rand() * 0.9);
      card.rotateZ((rand() - 0.5) * 0.45);
      card.translate(
        tip.x + (rand() - 0.5) * 0.45,
        tip.y + (rand() - 0.5) * 0.4,
        tip.z + (rand() - 0.5) * 0.45
      );
      canopyParts.push(normalizeForMerge(card));
    }
  }
  // 顶部补充 2 张微倾叶冠片，俯视视角更饱满
  for (let t = 0; t < 2; t++) {
    const topCard = createCurvedLeafCard(isTall ? 3.9 : 4.6, isTall ? 3.9 : 4.6, 0.36);
    topCard.rotateX(-Math.PI * 0.42 + (rand() - 0.5) * 0.25);
    topCard.rotateY(t * Math.PI * 0.5 + rand() * 0.6);
    topCard.translate(0, trunkHeight + (isTall ? 2.0 : 1.7) + t * 0.45, 0);
    canopyParts.push(normalizeForMerge(topCard));
  }

  const canopyHigh = mergeGeometries(canopyParts, false)!;
  canopyParts.forEach((p) => p.dispose());

  // 3. 远距 LOD 极简树干 + 3 面星形叶片冠
  const trunkLow = new THREE.CylinderGeometry(topR, baseR, trunkHeight, 4, 1);
  trunkLow.translate(0, trunkHeight * 0.5, 0);

  const lodCards: THREE.BufferGeometry[] = [];
  const crownW = isTall ? 6.0 : 7.0;
  const crownH = isTall ? 6.6 : 5.8;
  const crownY = trunkHeight + (isTall ? 0.9 : 0.7);
  for (let k = 0; k < 3; k++) {
    const p = new THREE.PlaneGeometry(crownW, crownH, 1, 1);
    p.rotateY((k / 3) * Math.PI);
    p.translate(0, crownY, 0);
    lodCards.push(normalizeForMerge(p));
  }
  const cap = new THREE.PlaneGeometry(crownW * 0.95, crownW * 0.95, 1, 1);
  cap.rotateX(-Math.PI * 0.5);
  cap.translate(0, crownY + crownH * 0.22, 0);
  lodCards.push(normalizeForMerge(cap));
  const canopyLow = mergeGeometries(lodCards, false)!;
  lodCards.forEach((p) => p.dispose());

  return { trunkHigh, canopyHigh, trunkLow, canopyLow };
}

function buildShrubGeometry(): THREE.BufferGeometry {
  const rand = createRng(1337);
  const parts: THREE.BufferGeometry[] = [];
  const count = 6;
  for (let i = 0; i < count; i++) {
    const az = (i / count) * Math.PI * 2 + (rand() - 0.5) * 0.4;
    const card = createCurvedLeafCard(1.55 + rand() * 0.45, 1.25 + rand() * 0.35, 0.2);
    card.rotateX((rand() - 0.5) * 0.45);
    card.rotateY(az);
    card.translate(Math.cos(az) * 0.25, 0.65 + rand() * 0.22, Math.sin(az) * 0.25);
    parts.push(normalizeForMerge(card));
  }
  // 顶片防俯视穿帮
  const top = createCurvedLeafCard(1.75, 1.75, 0.18);
  top.rotateX(-Math.PI * 0.46);
  top.translate(0, 1.05, 0);
  parts.push(normalizeForMerge(top));

  const merged = mergeGeometries(parts, false)!;
  parts.forEach((p) => p.dispose());
  return merged;
}

export class CampusVegetationManager {
  public readonly group = new THREE.Group();
  private readonly scene: THREE.Scene;
  private readonly barkTex: THREE.CanvasTexture;
  private readonly leafTex: THREE.CanvasTexture;
  private readonly shrubTex: THREE.CanvasTexture;
  private readonly barkMat: THREE.MeshStandardMaterial;
  private readonly leafMat: THREE.MeshStandardMaterial;
  private readonly shrubMat: THREE.MeshStandardMaterial;

  private readonly broadleafGeos: TreeArchetypeGeos;
  private readonly woodlandGeos: TreeArchetypeGeos;
  private readonly shrubGeo: THREE.BufferGeometry;

  private instances: VegetationInstance[] = [];
  private broadleafList: VegetationInstance[] = [];
  private woodlandList: VegetationInstance[] = [];
  private shrubList: VegetationInstance[] = [];

  private broadleafHighTrunk: THREE.InstancedMesh | null = null;
  private broadleafHighCanopy: THREE.InstancedMesh | null = null;
  private broadleafLowTrunk: THREE.InstancedMesh | null = null;
  private broadleafLowCanopy: THREE.InstancedMesh | null = null;

  private woodlandHighTrunk: THREE.InstancedMesh | null = null;
  private woodlandHighCanopy: THREE.InstancedMesh | null = null;
  private woodlandLowTrunk: THREE.InstancedMesh | null = null;
  private woodlandLowCanopy: THREE.InstancedMesh | null = null;

  private shrubMesh: THREE.InstancedMesh | null = null;

  private readonly lastCamPos = new THREE.Vector3(Infinity, Infinity, Infinity);
  private lastMode: RuntimeLodMode | null = null;
  private stats: VegetationStats = {
    totalInstances: 0,
    trees: 0,
    shrubs: 0,
    bySource: { street: 0, forest: 0, wood: 0, scrub: 0, building_around: 0, waterfront: 0 },
    byKind: { broadleaf: 0, woodland: 0, shrub: 0 },
    activeHighDetail: 0,
    activeLowDetail: 0,
    activeShrubs: 0,
    culled: 0,
  };

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.group.name = '__vegetation__';
    this.scene.add(this.group);

    this.barkTex = createBarkTexture();
    this.leafTex = createLeafClusterTexture(false);
    this.shrubTex = createLeafClusterTexture(true);

    this.barkMat = new THREE.MeshStandardMaterial({
      name: 'veg_bark',
      map: this.barkTex,
      roughness: 0.92,
      metalness: 0.0,
    });
    this.leafMat = new THREE.MeshStandardMaterial({
      name: 'veg_leaf_canopy',
      map: this.leafTex,
      alphaTest: 0.42,
      side: THREE.DoubleSide,
      roughness: 0.78,
      metalness: 0.0,
    });
    this.shrubMat = new THREE.MeshStandardMaterial({
      name: 'veg_shrub_canopy',
      map: this.shrubTex,
      alphaTest: 0.42,
      side: THREE.DoubleSide,
      roughness: 0.82,
      metalness: 0.0,
    });

    this.broadleafGeos = buildTreeArchetype('broadleaf');
    this.woodlandGeos = buildTreeArchetype('woodland');
    this.shrubGeo = buildShrubGeometry();
    this.loadRealTextures();
  }

  private loadRealTextures(): void {
    const loader = new THREE.TextureLoader();
    const applyTex = (
      url: string,
      srgb: boolean,
      repeat: boolean,
      onLoad: (tex: THREE.Texture) => void
    ): void => {
      loader.load(
        url,
        (tex) => {
          tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
          tex.wrapS = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
          tex.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
          tex.anisotropy = 4;
          tex.needsUpdate = true;
          onLoad(tex);
        },
        undefined,
        () => {
          // 离线或缺失贴图时无缝保留程序化贴图
        }
      );
    };
    applyTex('./data/textures/vegetation/bark_color.jpg', true, true, (tex) => {
      tex.repeat.set(1, 2);
      this.barkMat.map = tex;
      this.barkMat.needsUpdate = true;
    });
    applyTex('./data/textures/vegetation/bark_normal.jpg', false, true, (tex) => {
      tex.repeat.set(1, 2);
      this.barkMat.normalMap = tex;
      this.barkMat.normalScale.set(0.65, 0.65);
      this.barkMat.needsUpdate = true;
    });
    applyTex('./data/textures/vegetation/foliage_broadleaf.png', true, false, (tex) => {
      this.leafMat.map = tex;
      this.leafMat.alphaTest = 0.36;
      this.leafMat.needsUpdate = true;
    });
    applyTex('./data/textures/vegetation/foliage_shrub.png', true, false, (tex) => {
      this.shrubMat.map = tex;
      this.shrubMat.alphaTest = 0.36;
      this.shrubMat.needsUpdate = true;
    });
  }

  public setVisible(visible: boolean): void {
    this.group.visible = visible;
  }

  public getTrunkColliders(): TrunkCollider[] {
    const out: TrunkCollider[] = [];
    for (const inst of this.instances) {
      if (inst.kind === 'shrub') continue;
      const radius = Math.max(0.16, Math.min(0.38, 0.22 * inst.scaleXZ));
      out.push({ x: inst.x, y: inst.y, radius });
    }
    return out;
  }

  public getStats(): VegetationStats {
    return {
      ...this.stats,
      bySource: { ...this.stats.bySource },
      byKind: { ...this.stats.byKind },
    };
  }

  public getInstances(): ReadonlyArray<VegetationInstance> {
    return this.instances;
  }

  public clear(): void {
    while (this.group.children.length > 0) {
      const child = this.group.children[0];
      this.group.remove(child);
      if (child instanceof THREE.InstancedMesh) {
        child.dispose();
      }
    }
    this.broadleafHighTrunk = null;
    this.broadleafHighCanopy = null;
    this.broadleafLowTrunk = null;
    this.broadleafLowCanopy = null;
    this.woodlandHighTrunk = null;
    this.woodlandHighCanopy = null;
    this.woodlandLowTrunk = null;
    this.woodlandLowCanopy = null;
    this.shrubMesh = null;
    this.instances = [];
    this.broadleafList = [];
    this.woodlandList = [];
    this.shrubList = [];
    this.lastCamPos.set(Infinity, Infinity, Infinity);
  }

  public buildFromManifest(manifest: VegetationManifest | null | undefined, camera?: THREE.Camera): void {
    this.clear();
    const raw = manifest?.instances;
    if (!raw || raw.length === 0) return;

    const rand = createRng(20261221);
    const results: VegetationInstance[] = [];
    const euler = new THREE.Euler(0, 0, 0, 'YXZ');
    const quat = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();

    for (const item of raw) {
      if (!item.position || item.position.length < 2) continue;
      const x = item.position[0];
      const y = item.position[1];
      const z = item.position[2] ?? 0;

      let kind: VegetationKind = 'woodland';
      if (item.species === 'shrub') kind = 'shrub';
      else if (item.species === 'street_tree') kind = 'broadleaf';
      else kind = 'woodland';

      let source: VegetationSource = 'wood';
      if (item.source === 'roadside' || item.source === 'street') source = 'street';
      else if (item.source === 'lakeside' || item.source === 'waterfront') source = 'waterfront';
      else if (item.source === 'building_around' || item.source === 'building_perimeter') source = 'building_around';
      else if (item.source === 'forest') source = 'forest';
      else if (item.source === 'scrub') source = 'scrub';
      else source = 'wood';

      const baseH = kind === 'shrub' ? 1.35 : kind === 'broadleaf' ? 8.0 : 8.4;
      const h = item.height ?? baseH;
      const crownScale = item.crown_scale ?? 1.0;
      const scaleY = Math.max(0.45, Math.min(2.2, h / baseH));
      const scaleXZ = Math.max(0.45, Math.min(2.2, scaleY * crownScale));
      const yaw = item.rotation_z ?? rand() * Math.PI * 2;
      const tiltX = (rand() - 0.5) * (kind === 'shrub' ? 0.08 : 0.06);
      const tiltZ = (rand() - 0.5) * (kind === 'shrub' ? 0.08 : 0.06);
      const color = new THREE.Color(item.color_tint ?? '#568642');

      euler.set(tiltX, yaw, tiltZ, 'YXZ');
      quat.setFromEuler(euler);
      pos.set(x, z, -y);
      scl.set(scaleXZ, scaleY, scaleXZ);
      const matrix = new THREE.Matrix4().compose(pos, quat, scl);

      results.push({ kind, source, x, y, yaw, tiltX, tiltZ, scaleY, scaleXZ, color, matrix });
    }

    this.finalizeInstances(results, camera);
  }

  public buildFromSceneData(sceneData: CampusSceneData | null | undefined, camera?: THREE.Camera): void {
    this.clear();
    if (!sceneData) return;

    const rand = createRng(20261221);

    // 1. 构建空间障碍物索引（建筑、道路、水体、操场与中央大草坪）
    const buildingBoxes: PolyBox[] = [];
    for (const b of sceneData.buildings ?? []) {
      const box = makePolyBox(b.polygon);
      if (box) buildingBoxes.push(box);
    }

    const waterBoxes: PolyBox[] = [];
    for (const w of sceneData.water ?? []) {
      const box = makePolyBox(w.polygon);
      if (box) waterBoxes.push(box);
    }

    const roadBoxes: RoadBox[] = [];
    const defaultWidths = sceneData.defaults?.road_width ?? DEFAULT_ROAD_WIDTHS;
    for (const r of sceneData.roads ?? []) {
      if (!r.line || r.line.length < 2) continue;
      const w = r.width ?? defaultWidths[r.type] ?? DEFAULT_ROAD_WIDTHS[r.type] ?? 5;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [x, y] of r.line) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      roadBoxes.push({ line: r.line, halfWidth: w * 0.5, minX, minY, maxX, maxY });
    }

    const openLawnAndPitchBoxes: PolyBox[] = [];
    for (const g of sceneData.green ?? []) {
      const kind = (g.kind ?? '').toLowerCase();
      const isCentralLawn = Boolean(g.name && g.name.includes('草坪'));
      if (kind === 'pitch' || kind === 'track' || kind === 'meadow' || isCentralLawn) {
        const box = makePolyBox(g.polygon);
        if (box) openLawnAndPitchBoxes.push(box);
      }
    }

    const campusPoly = sceneData.campus_boundary?.polygon
      ? makePolyBox(sceneData.campus_boundary.polygon)
      : null;

    const isInsideCampus = (x: number, y: number, margin = 12): boolean => {
      if (!campusPoly) return true;
      return isNearOrInsidePoly(x, y, campusPoly, margin);
    };

    const isBlocked = (x: number, y: number, isShrub: boolean): boolean => {
      const bBuf = isShrub ? 1.8 : 3.2;
      for (const b of buildingBoxes) {
        if (isNearOrInsidePoly(x, y, b, bBuf)) return true;
      }
      const rBuf = isShrub ? 1.0 : 1.5;
      for (const r of roadBoxes) {
        if (isNearRoad(x, y, r, rBuf)) return true;
      }
      const wBuf = isShrub ? 1.5 : 2.2;
      for (const w of waterBoxes) {
        if (isNearOrInsidePoly(x, y, w, wBuf)) return true;
      }
      const lawnBuf = isShrub ? 1.5 : 2.8;
      for (const lp of openLawnAndPitchBoxes) {
        if (isNearOrInsidePoly(x, y, lp, lawnBuf)) return true;
      }
      const sdx = x - SPAWN_CLEAR_X;
      const sdy = y - SPAWN_CLEAR_Y;
      if (sdx * sdx + sdy * sdy < SPAWN_CLEAR_RADIUS_SQ) return true;
      // 保留李文正图书馆南侧仪式广场与半月水池中轴视野开阔
      if (x >= -235 && x <= -55 && y >= -105 && y <= 32) return true;
      return false;
    };

    const treeHash = new SpatialHash(10);
    const shrubHash = new SpatialHash(6);
    const results: VegetationInstance[] = [];

    const treeColors = [
      new THREE.Color('#d8f0c8'),
      new THREE.Color('#c3e6b0'),
      new THREE.Color('#e6f5cc'),
      new THREE.Color('#b5dca4'),
      new THREE.Color('#eef2bf'),
      new THREE.Color('#a7d197'),
    ];
    const shrubColors = [
      new THREE.Color('#c9eba8'),
      new THREE.Color('#b3dc98'),
      new THREE.Color('#daf2ba'),
      new THREE.Color('#9fcb88'),
    ];

    const dummy = new THREE.Object3D();

    const tryAdd = (
      kind: VegetationKind,
      source: VegetationSource,
      x: number,
      y: number
    ): boolean => {
      const isShrub = kind === 'shrub';
      if (!isInsideCampus(x, y, source === 'street' ? 10 : 4)) return false;
      if (isBlocked(x, y, isShrub)) return false;

      if (isShrub) {
        if (shrubHash.hasNeighborWithin(x, y, 2.8) || treeHash.hasNeighborWithin(x, y, 2.6)) {
          return false;
        }
        shrubHash.insert(x, y, 2.8);
      } else {
        const minTreeDist = source === 'street' ? 9.5 : 7.0;
        if (treeHash.hasNeighborWithin(x, y, minTreeDist)) return false;
        treeHash.insert(x, y, 6.8);
      }

      const yaw = rand() * Math.PI * 2;
      const tiltX = (rand() - 0.5) * 0.08;
      const tiltZ = (rand() - 0.5) * 0.08;
      const scaleY = isShrub
        ? 0.72 + rand() * 0.65
        : source === 'street'
        ? 0.86 + rand() * 0.3
        : 0.78 + rand() * 0.56;
      const scaleXZ = isShrub
        ? 0.8 + rand() * 0.5
        : 0.85 + rand() * 0.35;

      const palette = isShrub ? shrubColors : treeColors;
      const color = palette[Math.floor(rand() * palette.length)].clone();
      color.offsetHSL((rand() - 0.5) * 0.03, (rand() - 0.5) * 0.06, (rand() - 0.5) * 0.06);

      dummy.position.set(x, 0, -y);
      dummy.rotation.set(tiltX, yaw, tiltZ);
      dummy.scale.set(scaleXZ, scaleY, scaleXZ);
      dummy.updateMatrix();

      results.push({
        kind,
        source,
        x,
        y,
        yaw,
        tiltX,
        tiltZ,
        scaleY,
        scaleXZ,
        color,
        matrix: dummy.matrix.clone(),
      });
      return true;
    };

    // 2. 校园主要道路两侧行道树
    for (let ri = 0; ri < (sceneData.roads?.length ?? 0); ri++) {
      const road = sceneData.roads[ri];
      if (!STREET_TREE_ROAD_TYPES.has(road.type)) continue;
      if (!road.line || road.line.length < 2) continue;
      const w = road.width ?? defaultWidths[road.type] ?? DEFAULT_ROAD_WIDTHS[road.type] ?? 6;
      if (road.type === 'service' && w < 4.5) continue;

      const sideOffset = w * 0.5 + 2.7;
      const spacing = road.type === 'primary' || road.type === 'secondary' ? 19 : 17;
      let carry = spacing * 0.45;

      for (let i = 0; i < road.line.length - 1; i++) {
        const [x1, y1] = road.line[i];
        const [x2, y2] = road.line[i + 1];
        const dx = x2 - x1;
        const dy = y2 - y1;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 1) continue;
        const nx = -dy / segLen;
        const ny = dx / segLen;

        let d = carry;
        while (d < segLen) {
          const t = d / segLen;
          const bx = x1 + dx * t;
          const by = y1 + dy * t;
          for (const sign of [-1, 1]) {
            const jitter = (rand() - 0.5) * 0.6;
            const px = bx + nx * (sideOffset + jitter) * sign;
            const py = by + ny * (sideOffset + jitter) * sign;
            tryAdd('broadleaf', 'street', px, py);
          }
          d += spacing;
        }
        carry = d - segLen;
      }
    }

    // 3. forest / wood / scrub 绿地区域自动生成树木和灌木
    for (const g of sceneData.green ?? []) {
      const kind = (g.kind ?? '').toLowerCase();
      if (kind !== 'forest' && kind !== 'wood' && kind !== 'scrub') continue;
      const box = makePolyBox(g.polygon);
      if (!box) continue;

      const isScrub = kind === 'scrub';
      const step = kind === 'forest' ? 13.5 : kind === 'wood' ? 15.5 : 6.8;
      const maxPerArea = isScrub ? 85 : 180;
      let placedInArea = 0;

      for (let gx = box.minX + step * 0.5; gx < box.maxX && placedInArea < maxPerArea; gx += step) {
        for (let gy = box.minY + step * 0.5; gy < box.maxY && placedInArea < maxPerArea; gy += step) {
          const px = gx + (rand() - 0.5) * step * 0.72;
          const py = gy + (rand() - 0.5) * step * 0.72;
          if (!pointInPolygon(px, py, box.polygon)) continue;

          if (isScrub) {
            const vegKind: VegetationKind = rand() < 0.14 ? 'broadleaf' : 'shrub';
            if (tryAdd(vegKind, 'scrub', px, py)) placedInArea += 1;
          } else {
            const vegKind: VegetationKind = rand() < 0.58 ? 'woodland' : 'broadleaf';
            if (tryAdd(vegKind, kind as 'forest' | 'wood', px, py)) {
              placedInArea += 1;
              // 林下偶发灌木点缀
              if (rand() < 0.25) {
                tryAdd('shrub', kind as 'forest' | 'wood', px + (rand() - 0.5) * 6, py + (rand() - 0.5) * 6);
              }
            }
          }
        }
      }
    }

    // 4. 九龙湖及校园水体沿岸树木与亲水灌木
    for (const w of sceneData.water ?? []) {
      const poly = w.polygon;
      if (!poly || poly.length < 3) continue;
      const box = makePolyBox(poly);
      if (!box) continue;
      let carryTree = 6.0;
      let carryShrub = 4.0;
      for (let i = 0; i < poly.length; i++) {
        const [x1, y1] = poly[i];
        const [x2, y2] = poly[(i + 1) % poly.length];
        const dx = x2 - x1;
        const dy = y2 - y1;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 2) continue;
        // 计算指向多边形外侧的单位法线
        let nx = -dy / segLen;
        let ny = dx / segLen;
        const mx = (x1 + x2) * 0.5;
        const my = (y1 + y2) * 0.5;
        if (pointInPolygon(mx + nx * 1.2, my + ny * 1.2, poly)) {
          nx = -nx;
          ny = -ny;
        }
        let d = carryTree;
        while (d < segLen) {
          const t = d / segLen;
          const off = 3.8 + rand() * 3.0;
          const px = x1 + dx * t + nx * off;
          const py = y1 + dy * t + ny * off;
          const vegKind: VegetationKind = rand() < 0.65 ? 'broadleaf' : 'woodland';
          tryAdd(vegKind, 'waterfront', px, py);
          d += 14 + rand() * 6;
        }
        carryTree = d - segLen;

        let ds = carryShrub;
        while (ds < segLen) {
          const t = ds / segLen;
          const off = 2.4 + rand() * 1.8;
          const px = x1 + dx * t + nx * off;
          const py = y1 + dy * t + ny * off;
          if (rand() < 0.72) {
            tryAdd('shrub', 'waterfront', px, py);
          }
          ds += 8.5 + rand() * 4.5;
        }
        carryShrub = ds - segLen;
      }
    }

    // 5. 建筑周围点缀乔木与基础灌木带（严格避让建筑、道路、水体与中央大草坪）
    for (const b of sceneData.buildings ?? []) {
      const poly = b.polygon;
      if (!poly || poly.length < 3) continue;
      let carryTree = 8.0 + rand() * 6.0;
      let carryShrub = 4.0 + rand() * 4.0;
      for (let i = 0; i < poly.length; i++) {
        const [x1, y1] = poly[i];
        const [x2, y2] = poly[(i + 1) % poly.length];
        const dx = x2 - x1;
        const dy = y2 - y1;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 6) continue;
        let nx = -dy / segLen;
        let ny = dx / segLen;
        const mx = (x1 + x2) * 0.5;
        const my = (y1 + y2) * 0.5;
        if (pointInPolygon(mx + nx * 1.0, my + ny * 1.0, poly)) {
          nx = -nx;
          ny = -ny;
        }
        let d = carryTree;
        while (d < segLen) {
          const t = d / segLen;
          const off = 4.6 + rand() * 2.4;
          const px = x1 + dx * t + nx * off;
          const py = y1 + dy * t + ny * off;
          if (rand() < 0.55) {
            const vegKind: VegetationKind = rand() < 0.6 ? 'broadleaf' : 'woodland';
            tryAdd(vegKind, 'building_around', px, py);
          }
          d += 20 + rand() * 10;
        }
        carryTree = d - segLen;

        let ds = carryShrub;
        while (ds < segLen) {
          const t = ds / segLen;
          const off = 2.6 + rand() * 1.4;
          const px = x1 + dx * t + nx * off;
          const py = y1 + dy * t + ny * off;
          if (rand() < 0.42) {
            tryAdd('shrub', 'building_around', px, py);
          }
          ds += 11 + rand() * 6;
        }
        carryShrub = ds - segLen;
      }
    }

    this.finalizeInstances(results, camera);
  }

  private finalizeInstances(results: VegetationInstance[], camera?: THREE.Camera): void {
    this.instances = results;
    this.broadleafList = results.filter((i) => i.kind === 'broadleaf');
    this.woodlandList = results.filter((i) => i.kind === 'woodland');
    this.shrubList = results.filter((i) => i.kind === 'shrub');

    this.stats = {
      totalInstances: results.length,
      trees: this.broadleafList.length + this.woodlandList.length,
      shrubs: this.shrubList.length,
      bySource: {
        street: results.filter((i) => i.source === 'street').length,
        forest: results.filter((i) => i.source === 'forest').length,
        wood: results.filter((i) => i.source === 'wood').length,
        scrub: results.filter((i) => i.source === 'scrub').length,
        building_around: results.filter((i) => i.source === 'building_around').length,
        waterfront: results.filter((i) => i.source === 'waterfront').length,
      },
      byKind: {
        broadleaf: this.broadleafList.length,
        woodland: this.woodlandList.length,
        shrub: this.shrubList.length,
      },
      activeHighDetail: 0,
      activeLowDetail: 0,
      activeShrubs: 0,
      culled: 0,
    };

    const createInstanced = (
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      capacity: number,
      castShadow: boolean,
      name: string
    ): THREE.InstancedMesh | null => {
      if (capacity <= 0) return null;
      const im = new THREE.InstancedMesh(geo, mat, capacity);
      im.name = name;
      im.count = 0;
      im.castShadow = castShadow;
      im.receiveShadow = true;
      im.frustumCulled = false; // 由动态 LOD 精确管理 count 与包围范围
      this.group.add(im);
      return im;
    };

    if (this.broadleafList.length > 0) {
      this.broadleafHighTrunk = createInstanced(
        this.broadleafGeos.trunkHigh,
        this.barkMat,
        this.broadleafList.length,
        true,
        'veg_broadleaf_high_trunk'
      );
      this.broadleafHighCanopy = createInstanced(
        this.broadleafGeos.canopyHigh,
        this.leafMat,
        this.broadleafList.length,
        true,
        'veg_broadleaf_high_canopy'
      );
      this.broadleafLowTrunk = createInstanced(
        this.broadleafGeos.trunkLow,
        this.barkMat,
        this.broadleafList.length,
        false,
        'veg_broadleaf_low_trunk'
      );
      this.broadleafLowCanopy = createInstanced(
        this.broadleafGeos.canopyLow,
        this.leafMat,
        this.broadleafList.length,
        false,
        'veg_broadleaf_low_canopy'
      );
    }

    if (this.woodlandList.length > 0) {
      this.woodlandHighTrunk = createInstanced(
        this.woodlandGeos.trunkHigh,
        this.barkMat,
        this.woodlandList.length,
        true,
        'veg_woodland_high_trunk'
      );
      this.woodlandHighCanopy = createInstanced(
        this.woodlandGeos.canopyHigh,
        this.leafMat,
        this.woodlandList.length,
        true,
        'veg_woodland_high_canopy'
      );
      this.woodlandLowTrunk = createInstanced(
        this.woodlandGeos.trunkLow,
        this.barkMat,
        this.woodlandList.length,
        false,
        'veg_woodland_low_trunk'
      );
      this.woodlandLowCanopy = createInstanced(
        this.woodlandGeos.canopyLow,
        this.leafMat,
        this.woodlandList.length,
        false,
        'veg_woodland_low_canopy'
      );
    }

    if (this.shrubList.length > 0) {
      this.shrubMesh = createInstanced(
        this.shrubGeo,
        this.shrubMat,
        this.shrubList.length,
        false,
        'veg_shrub_canopy'
      );
    }

    if (camera) {
      this.updateLod(camera, 'explore', true);
    }
  }

  public updateLod(camera: THREE.Camera, mode: RuntimeLodMode = 'explore', force = false): void {
    if (this.instances.length === 0 || !this.group.visible) return;
    const modeChanged = this.lastMode !== mode;
    if (!force && !modeChanged && camera.position.distanceToSquared(this.lastCamPos) < CAMERA_MOVE_THRESHOLD_SQ) {
      return;
    }
    this.lastCamPos.copy(camera.position);
    this.lastMode = mode;

    const preset = LOD_PRESETS[mode];
    const cx = camera.position.x;
    const cy = camera.position.y;
    const cz = camera.position.z;
    const highSq = preset.high * preset.high;
    const lowSq = preset.low * preset.low;
    const shrubSq = preset.shrub * preset.shrub;

    let activeHigh = 0;
    let activeLow = 0;
    let activeShrub = 0;
    let culled = 0;

    const fillTreeGroup = (
      list: VegetationInstance[],
      highTrunk: THREE.InstancedMesh | null,
      highCanopy: THREE.InstancedMesh | null,
      lowTrunk: THREE.InstancedMesh | null,
      lowCanopy: THREE.InstancedMesh | null
    ): void => {
      if (!highTrunk || !highCanopy || !lowTrunk || !lowCanopy) return;
      let hi = 0;
      let lo = 0;
      for (const inst of list) {
        const dx = inst.x - cx;
        const dy = 3.5 - cy;
        const dz = -inst.y - cz;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq <= highSq) {
          highTrunk.setMatrixAt(hi, inst.matrix);
          highCanopy.setMatrixAt(hi, inst.matrix);
          highCanopy.setColorAt(hi, inst.color);
          hi += 1;
        } else if (dSq <= lowSq) {
          lowTrunk.setMatrixAt(lo, inst.matrix);
          lowCanopy.setMatrixAt(lo, inst.matrix);
          lowCanopy.setColorAt(lo, inst.color);
          lo += 1;
        } else {
          culled += 1;
        }
      }
      highTrunk.count = hi;
      highCanopy.count = hi;
      lowTrunk.count = lo;
      lowCanopy.count = lo;
      highTrunk.visible = hi > 0;
      highCanopy.visible = hi > 0;
      lowTrunk.visible = lo > 0;
      lowCanopy.visible = lo > 0;
      highTrunk.instanceMatrix.needsUpdate = true;
      highCanopy.instanceMatrix.needsUpdate = true;
      if (highCanopy.instanceColor) highCanopy.instanceColor.needsUpdate = true;
      lowTrunk.instanceMatrix.needsUpdate = true;
      lowCanopy.instanceMatrix.needsUpdate = true;
      if (lowCanopy.instanceColor) lowCanopy.instanceColor.needsUpdate = true;
      activeHigh += hi;
      activeLow += lo;
    };

    fillTreeGroup(
      this.broadleafList,
      this.broadleafHighTrunk,
      this.broadleafHighCanopy,
      this.broadleafLowTrunk,
      this.broadleafLowCanopy
    );
    fillTreeGroup(
      this.woodlandList,
      this.woodlandHighTrunk,
      this.woodlandHighCanopy,
      this.woodlandLowTrunk,
      this.woodlandLowCanopy
    );

    if (this.shrubMesh) {
      let sh = 0;
      for (const inst of this.shrubList) {
        const dx = inst.x - cx;
        const dy = 0.8 - cy;
        const dz = -inst.y - cz;
        if (dx * dx + dy * dy + dz * dz <= shrubSq) {
          this.shrubMesh.setMatrixAt(sh, inst.matrix);
          this.shrubMesh.setColorAt(sh, inst.color);
          sh += 1;
        } else {
          culled += 1;
        }
      }
      this.shrubMesh.count = sh;
      this.shrubMesh.visible = sh > 0;
      this.shrubMesh.instanceMatrix.needsUpdate = true;
      if (this.shrubMesh.instanceColor) this.shrubMesh.instanceColor.needsUpdate = true;
      activeShrub = sh;
    }

    this.stats.activeHighDetail = activeHigh;
    this.stats.activeLowDetail = activeLow;
    this.stats.activeShrubs = activeShrub;
    this.stats.culled = culled;
  }

  public dispose(): void {
    this.clear();
    this.group.removeFromParent();
    this.barkTex.dispose();
    this.leafTex.dispose();
    this.shrubTex.dispose();
    this.barkMat.dispose();
    this.leafMat.dispose();
    this.shrubMat.dispose();
    this.broadleafGeos.trunkHigh.dispose();
    this.broadleafGeos.canopyHigh.dispose();
    this.broadleafGeos.trunkLow.dispose();
    this.broadleafGeos.canopyLow.dispose();
    this.woodlandGeos.trunkHigh.dispose();
    this.woodlandGeos.canopyHigh.dispose();
    this.woodlandGeos.trunkLow.dispose();
    this.woodlandGeos.canopyLow.dispose();
    this.shrubGeo.dispose();
  }
}
