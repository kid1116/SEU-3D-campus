import * as THREE from 'three';
import { isLodHidden } from './runtimeLod';

/**
 * 静态合批：把同一图层、同一材质的网格合并进 BatchedMesh 绘制，
 * 原始网格保留在场景中作为“逻辑对象”，负责选中、编辑、图层开关与导出。
 * 原始网格放到 SOURCE_LAYER，主相机不渲染该层，因此不会重复绘制。
 */
export const SOURCE_LAYER = 2;
export const BATCH_NAME = '__batched__';

interface BatchEntry {
  batch: THREE.BatchedMesh;
  instanceId: number;
  material: THREE.Material | THREE.Material[];
  detached: boolean;
}

const entries = new WeakMap<THREE.Mesh, BatchEntry>();
const batches: THREE.BatchedMesh[] = [];

function materialKey(mat: THREE.Material): string {
  const m = mat as THREE.MeshStandardMaterial;
  return [
    mat.type,
    m.color?.getHexString() ?? '',
    m.roughness ?? '',
    m.metalness ?? '',
    m.opacity,
    mat.transparent ? 1 : 0,
    mat.side,
    m.map?.uuid ?? '',
    m.normalMap?.uuid ?? '',
    m.roughnessMap?.uuid ?? '',
    m.metalnessMap?.uuid ?? '',
    m.aoMap?.uuid ?? '',
    m.envMapIntensity ?? '',
    m.emissive?.getHexString() ?? '',
    m.alphaMap?.uuid ?? '',
    m.emissiveMap?.uuid ?? '',
    m.alphaTest,
    mat.depthWrite ? 1 : 0,
    mat.polygonOffset ? 1 : 0,
  ].join('|');
}

/** 合并外观完全一致的材质实例，减少材质切换与内存占用 */
export function shareMaterials(meshes: THREE.Mesh[]): number {
  const cache = new Map<string, THREE.Material>();
  let shared = 0;
  for (const mesh of meshes) {
    if (Array.isArray(mesh.material)) continue;
    const key = materialKey(mesh.material);
    const existing = cache.get(key);
    if (existing && existing !== mesh.material) {
      mesh.material.dispose();
      mesh.material = existing;
      shared += 1;
    } else if (!existing) {
      cache.set(key, mesh.material);
    }
  }
  return shared;
}

export function clearBatches(layerGroups: Record<string, THREE.Group>): void {
  for (const batch of batches) {
    batch.removeFromParent();
    batch.dispose();
  }
  batches.length = 0;
  for (const group of Object.values(layerGroups)) {
    for (const child of [...group.children]) {
      if (child.name === BATCH_NAME) group.remove(child);
    }
  }
}

export function buildBatches(meshes: THREE.Mesh[]): { batchCount: number; batchedMeshes: number } {
  const groups = new Map<string, { parent: THREE.Object3D; material: THREE.Material; meshes: THREE.Mesh[] }>();
  for (const mesh of meshes) {
    if (Array.isArray(mesh.material) || !mesh.parent) continue;
    if (mesh.geometry.morphAttributes && Object.keys(mesh.geometry.morphAttributes).length > 0) continue;
    const key = `${mesh.parent.uuid}:${mesh.material.uuid}`;
    let group = groups.get(key);
    if (!group) {
      group = { parent: mesh.parent, material: mesh.material, meshes: [] };
      groups.set(key, group);
    }
    group.meshes.push(mesh);
  }

  let batchedMeshes = 0;
  for (const group of groups.values()) {
    if (group.meshes.length <= 1) continue;
    let vertices = 0;
    let indices = 0;
    for (const mesh of group.meshes) {
      const count = mesh.geometry.attributes.position.count;
      vertices += count;
      indices += mesh.geometry.index ? mesh.geometry.index.count : count;
    }
    const batch = new THREE.BatchedMesh(group.meshes.length, vertices, Math.max(indices, 1), group.material);
    batch.name = BATCH_NAME;
    batch.castShadow = group.meshes.some((m) => m.castShadow);
    batch.receiveShadow = true;
    batch.frustumCulled = true;
    const sources: THREE.Mesh[] = [];
    const byInstance: Record<number, THREE.Mesh> = {};
    for (const mesh of group.meshes) {
      try {
        const geometryId = batch.addGeometry(mesh.geometry);
        const instanceId = batch.addInstance(geometryId);
        mesh.updateMatrix();
        batch.setMatrixAt(instanceId, mesh.matrix);
        batch.setVisibleAt(instanceId, mesh.visible && !isLodHidden(mesh));
        entries.set(mesh, { batch, instanceId, material: mesh.material, detached: false });
        mesh.layers.set(SOURCE_LAYER);
        sources.push(mesh);
        byInstance[instanceId] = mesh;
        batchedMeshes += 1;
      } catch (err) {
        console.warn('合批失败，保留单独绘制：', mesh.name, err);
      }
    }
    batch.userData.sources = sources;
    batch.userData.byInstance = byInstance;
    // 不能覆盖 BatchedMesh 自带的 onBeforeRender（它负责逐实例裁剪与绘制列表），只在其之前同步
    const prepareDrawList = batch.onBeforeRender;
    batch.onBeforeRender = function (...args: Parameters<THREE.Object3D['onBeforeRender']>) {
      syncBatch(batch);
      prepareDrawList.apply(this, args);
    };
    group.parent.add(batch);
    batches.push(batch);
  }
  return { batchCount: batches.length, batchedMeshes };
}

function syncBatch(batch: THREE.BatchedMesh): void {
  const sources = batch.userData.sources as THREE.Mesh[];
  for (const mesh of sources) {
    const entry = entries.get(mesh);
    if (!entry) continue;
    if (!entry.detached && mesh.material !== entry.material) {
      // 材质被单独修改：退出合批，恢复该网格自身绘制
      entry.detached = true;
      batch.setVisibleAt(entry.instanceId, false);
      mesh.layers.set(0);
      continue;
    }
    if (entry.detached) continue;
    mesh.updateMatrix();
    batch.setMatrixAt(entry.instanceId, mesh.matrix);
    batch.setVisibleAt(entry.instanceId, mesh.visible && !isLodHidden(mesh));
  }
}

export function syncAllBatches(): void {
  for (const batch of batches) syncBatch(batch);
}

/** 选中高亮线框跟随源网格，但必须留在主相机可见层 */
export function keepOutlineVisible(outline: THREE.Object3D): void {
  outline.layers.set(0);
}

export function getBatches(): THREE.BatchedMesh[] {
  return batches;
}

export function resolveBatchHit(object: THREE.Object3D, batchId: number | undefined): THREE.Mesh | null {
  if (object.name !== BATCH_NAME || batchId === undefined) return object instanceof THREE.Mesh ? object : null;
  const byInstance = object.userData.byInstance as Record<number, THREE.Mesh> | undefined;
  return byInstance?.[batchId] ?? null;
}

/** 该网格是否仍由合批实例绘制 */
export function isBatchedSource(mesh: THREE.Mesh): boolean {
  const entry = entries.get(mesh);
  return !!entry && !entry.detached;
}

export function getStaticBatchStats(): { batchCount: number; batchedMeshes: number } {
  let batchedMeshes = 0;
  for (const batch of batches) {
    const sources = batch.userData.sources as THREE.Mesh[] | undefined;
    batchedMeshes += sources ? sources.length : 0;
  }
  return { batchCount: batches.length, batchedMeshes };
}
