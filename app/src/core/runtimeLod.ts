import * as THREE from 'three';
import { SOURCE_LAYER, isBatchedSource } from './staticBatch';

/**
 * 运行时距离 LOD：相机离某个细部较远时，不再绘制柱廊、钢肋和装饰构件。
 * 只影响绘制，不改网格自身的 visible，因此图层开关、选中和导出仍按完整细节处理。
 * 默认全景距离内保持完整细节。
 */
const DETAIL_PARTS = ['colonnade_cream', 'rib_steel', 'gold_accent', 'bronze_accent'];

/** 超过该距离（米）隐藏细部 */
const HIDE_DISTANCE = 4100;
/** 回到该距离以内再显示，避免在阈值附近来回闪烁 */
const SHOW_DISTANCE = 3950;

interface LodItem {
  mesh: THREE.Mesh;
  center: THREE.Vector3;
  hidden: boolean;
}

const items: LodItem[] = [];
const hiddenMeshes = new WeakSet<THREE.Mesh>();
const worldCenter = new THREE.Vector3();

function partOf(mesh: THREE.Mesh): string {
  const named = typeof mesh.userData?.partName === 'string' ? mesh.userData.partName : '';
  const name = named || mesh.name || '';
  const idx = name.lastIndexOf('__');
  return idx >= 0 ? name.slice(idx + 2) : name;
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

export function updateRuntimeLod(camera: THREE.Camera): void {
  if (items.length === 0) return;
  camera.getWorldPosition(worldCenter);
  for (const item of items) {
    const distance = worldCenter.distanceTo(item.center);
    let hidden = item.hidden;
    if (!hidden && distance > HIDE_DISTANCE) hidden = true;
    else if (hidden && distance < SHOW_DISTANCE) hidden = false;
    if (hidden === item.hidden) continue;
    item.hidden = hidden;
    if (hidden) hiddenMeshes.add(item.mesh);
    else hiddenMeshes.delete(item.mesh);
    // 已合批的细部由合批同步读取 isLodHidden；未合批的细部改绘制层
    if (!isBatchedSource(item.mesh)) {
      item.mesh.layers.set(hidden ? SOURCE_LAYER : 0);
    }
  }
}

export function getRuntimeLodStats(): { detailMeshes: number; hidden: number; distances: number[] } {
  return {
    detailMeshes: items.length,
    hidden: items.filter((item) => item.hidden).length,
    distances: items.map((item) => Math.round(worldCenter.distanceTo(item.center))).sort((a, b) => b - a),
  };
}
