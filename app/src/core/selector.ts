import * as THREE from 'three';
import type { FeatureMetadata } from '../types/scene';
import { applyPresetToMesh } from './materials';
import type { CampusSceneManager } from './sceneLoader';
import { getBatches, keepOutlineVisible, resolveBatchHit } from './staticBatch';

export class SelectionManager {
  private readonly camera: THREE.Camera;
  private readonly domElement: HTMLElement;
  private readonly sceneManager: CampusSceneManager;
  private readonly onSelect: (mesh: THREE.Mesh | null, meta: FeatureMetadata | null) => void;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private pointerDownPos = { x: 0, y: 0 };

  private selectedMesh: THREE.Mesh | null = null;
  private highlightOutlines: THREE.LineSegments[] = [];

  constructor(
    camera: THREE.Camera,
    domElement: HTMLElement,
    sceneManager: CampusSceneManager,
    onSelect: (mesh: THREE.Mesh | null, meta: FeatureMetadata | null) => void
  ) {
    this.camera = camera;
    this.domElement = domElement;
    this.sceneManager = sceneManager;
    this.onSelect = onSelect;

    this.domElement.addEventListener('pointerdown', this.handlePointerDown);
    this.domElement.addEventListener('pointerup', this.handlePointerUp);
  }

  public getSelectedMesh(): THREE.Mesh | null {
    return this.selectedMesh;
  }

  public getSelectedMeshes(): THREE.Mesh[] {
    if (!this.selectedMesh) return [];
    const meta = this.selectedMesh.userData?.campusMeta as FeatureMetadata | undefined;
    if (!meta) return [this.selectedMesh];
    const parts = this.sceneManager.getMeshesByFeatureId(meta.id);
    return parts.length > 0 ? parts : [this.selectedMesh];
  }

  public selectByFeatureId(featureId: string): boolean {
    const parts = this.sceneManager.getMeshesByFeatureId(featureId);
    if (parts.length === 0) return false;
    this.selectMesh(parts[0]);
    return true;
  }

  public clearSelection(): void {
    this.removeHighlight();
    this.selectedMesh = null;
    this.onSelect(null, null);
  }

  public selectMesh(mesh: THREE.Mesh | null): void {
    this.removeHighlight();
    this.selectedMesh = mesh;

    if (!mesh) {
      this.onSelect(null, null);
      return;
    }

    const meta = (mesh.userData?.campusMeta as FeatureMetadata | undefined) ?? {
      id: mesh.name || '未命名对象',
      name: mesh.name || '未命名对象',
      category: 'buildings',
    };
    const siblingMeshes = this.sceneManager.getMeshesByFeatureId(meta.id);
    const targetMeshes = siblingMeshes.length > 0 ? siblingMeshes : [mesh];

    // 线框高亮反馈（兼容 LOD2 多子网格整栋联动）
    for (const part of targetMeshes) {
      const edges = new THREE.EdgesGeometry(part.geometry, 28);
      const lineMat = new THREE.LineBasicMaterial({ color: 0x2563eb, linewidth: 2 });
      const outline = new THREE.LineSegments(edges, lineMat);
      outline.name = '__selection_outline__';
      outline.renderOrder = 999;
      keepOutlineVisible(outline);
      part.add(outline);
      this.highlightOutlines.push(outline);
    }
    this.onSelect(mesh, meta);
  }

  public updateSelectedHeight(newHeight: number): FeatureMetadata | null {
    const mesh = this.selectedMesh;
    if (!mesh) return null;
    const meta = mesh.userData?.campusMeta as FeatureMetadata | undefined;
    if (!meta || meta.category !== 'buildings') return null;

    const safeHeight = Math.max(1, Math.min(300, newHeight));
    const baseHeight = meta.baseHeight && meta.baseHeight > 0 ? meta.baseHeight : safeHeight;
    const parts = this.sceneManager.getMeshesByFeatureId(meta.id);
    const targetParts = parts.length > 0 ? parts : [mesh];
    const rounded = Number(safeHeight.toFixed(2));
    for (const part of targetParts) {
      part.scale.y = safeHeight / baseHeight;
      const partMeta = part.userData?.campusMeta as FeatureMetadata | undefined;
      if (partMeta) {
        partMeta.height = rounded;
      }
    }
    meta.height = rounded;

    // 同步回当前 campus_scene.json 便于导出编辑结果
    const bldg = this.sceneManager.currentSceneData?.buildings.find((b) => b.id === meta.id);
    if (bldg) {
      bldg.height = meta.height;
    }
    return meta;
  }

  public updateSelectedMaterial(presetId: string, customColor?: string): FeatureMetadata | null {
    const mesh = this.selectedMesh;
    if (!mesh) return null;
    const meta = mesh.userData?.campusMeta as FeatureMetadata | undefined;
    const parts = meta ? this.sceneManager.getMeshesByFeatureId(meta.id) : [];
    const targetParts = parts.length > 0 ? parts : [mesh];

    let resolvedHex: string | undefined;
    for (const part of targetParts) {
      applyPresetToMesh(part, presetId, customColor);
      if (!resolvedHex && part.material instanceof THREE.MeshStandardMaterial) {
        resolvedHex = `#${part.material.color.getHexString()}`;
      }
    }

    if (meta) {
      for (const part of targetParts) {
        const partMeta = part.userData?.campusMeta as FeatureMetadata | undefined;
        if (partMeta) {
          partMeta.materialPreset = presetId;
          if (resolvedHex) partMeta.colorHex = resolvedHex;
        }
      }
      meta.materialPreset = presetId;
      if (resolvedHex) meta.colorHex = resolvedHex;

      const bldg = this.sceneManager.currentSceneData?.buildings.find((b) => b.id === meta.id);
      if (bldg) {
        bldg.tags = {
          ...(bldg.tags ?? {}),
          material_preset: presetId,
          ...(resolvedHex ? { color_hex: resolvedHex } : {}),
        };
      }
      return meta;
    }
    return null;
  }

  public setSelectedVisible(visible: boolean): void {
    if (this.selectedMesh) {
      const meta = this.selectedMesh.userData?.campusMeta as FeatureMetadata | undefined;
      const parts = meta ? this.sceneManager.getMeshesByFeatureId(meta.id) : [];
      for (const part of parts.length > 0 ? parts : [this.selectedMesh]) {
        part.visible = visible;
      }
      if (meta) {
        const bldg = this.sceneManager.currentSceneData?.buildings.find((b) => b.id === meta.id);
        if (bldg) {
          bldg.tags = { ...(bldg.tags ?? {}), hidden: !visible };
        }
      }
    }
  }

  private removeHighlight(): void {
    for (const outline of this.highlightOutlines) {
      outline.removeFromParent();
      outline.geometry.dispose();
      (outline.material as THREE.Material).dispose();
    }
    this.highlightOutlines = [];
  }

  private enabled = true;

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  private readonly handlePointerDown = (e: PointerEvent): void => {
    this.pointerDownPos = { x: e.clientX, y: e.clientY };
  };

  private readonly handlePointerUp = (e: PointerEvent): void => {
    if (!this.enabled || e.button !== 0) return;
    const dist = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
    if (dist > 5) return; // 拖动相机时不触发拾取

    const rect = this.domElement.getBoundingClientRect();
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointer, this.camera);
    const isShown = (obj: THREE.Object3D): boolean => {
      let cur: THREE.Object3D | null = obj;
      while (cur) {
        if (!cur.visible) return false;
        cur = cur.parent;
      }
      return true;
    };
    const batches = getBatches().filter((b) => isShown(b));
    const looseMeshes = this.sceneManager
      .getPickableMeshes()
      .filter((m) => m.visible && m.parent?.visible !== false && m.layers.isEnabled(0));

    const hits = this.raycaster.intersectObjects([...batches, ...looseMeshes], false);
    let picked: THREE.Mesh | null = null;
    for (const hit of hits) {
      const resolved = resolveBatchHit(hit.object, (hit as THREE.Intersection & { batchId?: number }).batchId);
      if (!resolved || !resolved.visible || !isShown(resolved)) continue;
      picked = resolved;
      break;
    }
    if (picked) {
      this.selectMesh(picked);
    } else {
      this.clearSelection();
    }
  };

  public dispose(): void {
    this.removeHighlight();
    this.domElement.removeEventListener('pointerdown', this.handlePointerDown);
    this.domElement.removeEventListener('pointerup', this.handlePointerUp);
  }
}
