import * as THREE from 'three';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js';
import type { CampusSceneData } from '../types/scene';

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 克隆待导出场景并剥离临时选中高亮线框
 */
function cloneCleanRoot(root: THREE.Group): THREE.Group {
  // 合批网格只用于绘制，导出前先从场景摘下，避免克隆 BatchedMesh 时卡住主线程
  const detached: Array<{ batch: THREE.Object3D; parent: THREE.Object3D }> = [];
  root.traverse((obj) => {
    if (obj.name === '__batched__' && obj.parent) detached.push({ batch: obj, parent: obj.parent });
  });
  for (const item of detached) item.parent.remove(item.batch);
  let clone: THREE.Group;
  try {
    clone = root.clone(true);
  } finally {
    for (const item of detached) item.parent.add(item.batch);
  }
  const toRemove: THREE.Object3D[] = [];
  clone.traverse((obj) => {
    if (obj === clone) return;
    if (obj.name === '__selection_outline__' || obj.name === '__batched__' || obj.name === '__vegetation__' || obj.name === '__road_details__' || obj.name === '__campus_ground_infill__' || obj.visible === false) {
      toRemove.push(obj);
    }
  });
  toRemove.forEach((obj) => obj.parent?.remove(obj));
  clone.updateMatrixWorld(true);
  return clone;
}

export async function exportSceneToGlb(root: THREE.Group, baseName = 'campus_scene'): Promise<void> {
  const exporter = new GLTFExporter();
  const cleanRoot = cloneCleanRoot(root);

  const result = await new Promise<ArrayBuffer>((resolve, reject) => {
    exporter.parse(
      cleanRoot,
      (output) => {
        if (output instanceof ArrayBuffer) {
          resolve(output);
        } else {
          reject(new Error('GLB 导出未返回二进制数据'));
        }
      },
      (err) => reject(err),
      { binary: true, onlyVisible: true }
    );
  });

  triggerDownload(new Blob([result], { type: 'model/gltf-binary' }), `${baseName}.glb`);
}

export function exportSceneToObj(root: THREE.Group, baseName = 'campus_scene'): void {
  const exporter = new OBJExporter();
  const cleanRoot = cloneCleanRoot(root);
  const text = exporter.parse(cleanRoot);
  triggerDownload(new Blob([text], { type: 'text/plain;charset=utf-8' }), `${baseName}.obj`);
}

export function exportSceneJson(sceneData: CampusSceneData | null, baseName = 'campus_scene'): void {
  if (!sceneData) {
    throw new Error('当前场景来自 .glb/.gltf 文件，无原始 campus_scene.json 可导出，请使用 GLB 或 OBJ 导出。');
  }
  const text = JSON.stringify(sceneData, null, 2);
  triggerDownload(new Blob([text], { type: 'application/json;charset=utf-8' }), `${baseName}.json`);
}
