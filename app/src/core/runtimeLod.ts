import * as THREE from 'three';
import { SOURCE_LAYER, isBatchedSource } from './staticBatch';

/**
 * 运行时距离 LOD：相机离某个细部较远时，不再绘制柱廊、钢肋和装饰构件。
 * 只影响绘制，不改网格自身的 visible，因此图层开关、选中和导出仍按完整细节处理。
 * - 第三人称地面探索模式：超过 500m 隐藏远端细部、450m 内恢复（滞回防闪烁），近中景地标保持完整细节。
 * - 大地图/高空全景模式：沿用 main 分支阈值（4100m 隐藏 / 3950m 恢复），全景内保持完整细节。
 */
const DETAIL_PARTS = ['colonnade_cream', 'rib_steel', 'gold_accent', 'bronze_accent'];

export type RuntimeLodMode = 'explore' | 'overview';

const THRESHOLDS: Record<RuntimeLodMode, { hide: number; show: number }> = {
  explore: { hide: 500, show: 450 },
  overview: { hide: 4100, show: 3950 },
};

interface LodItem {
  mesh: THREE.Mesh;
  center: THREE.Vector3;
  hidden: boolean;
}

type LodUpdater = (camera: THREE.Camera, mode: RuntimeLodMode) => void;

const items: LodItem[] = [];
const hiddenMeshes = new WeakSet<THREE.Mesh>();
const worldCenter = new THREE.Vector3();
const customUpdaters = new Set<LodUpdater>();
let activeMode: RuntimeLodMode = 'explore';

function partOf(mesh: THREE.Mesh): string {
  const named = typeof mesh.userData?.partName === 'string' ? mesh.userData.partName : '';
  const name = named || mesh.name || '';
  const idx = name.lastIndexOf('__');
  return idx >= 0 ? name.slice(idx + 2) : name;
}

/** 预留每帧相机距离 LOD 扩展钩子（供后续大规模 InstancedMesh 植被与细部建筑复用） */
export function registerLodUpdater(updater: LodUpdater): () => void {
  customUpdaters.add(updater);
  return () => {
    customUpdaters.delete(updater);
  };
}

export function clearRuntimeLod(): void {
  for (const item of items) {
    if (item.hidden && !isBatchedSource(item.mesh)) item.mesh.layers.set(0);
    item.hidden = false;
  }
  items.length = 0;
}

export function registerRuntimeLod(meshes: THREE.Mesh[]): number {
  clearRuntimeLod();
  for (const mesh of meshes) {
    if (!DETAIL_PARTS.includes(partOf(mesh))) continue;
    if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
    const sphere = mesh.geometry.boundingSphere;
    if (!sphere) continue;
    mesh.updateMatrixWorld(true);
    const center = sphere.center.clone().applyMatrix4(mesh.matrixWorld);
    items.push({ mesh, center, hidden: false });
  }
  return items.length;
}

export function isLodHidden(mesh: THREE.Mesh): boolean {
  return hiddenMeshes.has(mesh);
}

export function updateRuntimeLod(camera: THREE.Camera, mode: RuntimeLodMode = 'explore'): void {
  activeMode = mode;
  camera.getWorldPosition(worldCenter);
  const { hide, show } = THRESHOLDS[mode];

  for (const item of items) {
    const distance = worldCenter.distanceTo(item.center);
    let hidden = item.hidden;
    if (!hidden && distance > hide) hidden = true;
    else if (hidden && distance < show) hidden = false;
    if (hidden === item.hidden) continue;
    item.hidden = hidden;
    if (hidden) hiddenMeshes.add(item.mesh);
    else hiddenMeshes.delete(item.mesh);
    // 已合批的细部由合批同步读取 isLodHidden；未合批的细部改绘制层
    if (!isBatchedSource(item.mesh)) {
      item.mesh.layers.set(hidden ? SOURCE_LAYER : 0);
    }
  }

  for (const updater of customUpdaters) {
    updater(camera, mode);
  }
}

export function getRuntimeLodStats(): {
  mode: RuntimeLodMode;
  hideDistance: number;
  showDistance: number;
  detailMeshes: number;
  hidden: number;
  distances: number[];
} {
  const { hide, show } = THRESHOLDS[activeMode];
  return {
    mode: activeMode,
    hideDistance: hide,
    showDistance: show,
    detailMeshes: items.length,
    hidden: items.filter((item) => item.hidden).length,
    distances: items.map((item) => Math.round(worldCenter.distanceTo(item.center))).sort((a, b) => b - a),
  };
}
