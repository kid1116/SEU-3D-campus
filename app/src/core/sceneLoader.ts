import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  ALL_LAYERS,
  LAYER_LABELS,
  type AreaFeature,
  type BuildingFeature,
  type CampusBoundary,
  type CampusSceneData,
  type FeatureMetadata,
  type LayerCategory,
  type Point2D,
  type RoadFeature,
} from '../types/scene';
import { createMaterialFromPreset, DEFAULT_CATEGORY_PRESET } from './materials';
import { applyPbrSetToMaterial, ensureMetricUVs } from './textures';
import { buildBatches, clearBatches, shareMaterials } from './staticBatch';
import { clearRuntimeLod, registerRuntimeLod } from './runtimeLod';

export interface LoadedSceneSummary {
  sceneName: string;
  sourceType: 'glb' | 'json';
  schemaVersion?: string;
  /** 各图层实体数量（按建筑/要素 ID 去重，如 241 栋建筑） */
  counts: Record<LayerCategory, number>;
  /** 各图层实际渲染子网格数量（如 1033 个建筑子网格） */
  meshCounts: Record<LayerCategory, number>;
  totalEntities: number;
  totalMeshes: number;
  /** 向后兼容字段：等于 totalEntities */
  totalObjects: number;
  loadTimeMs: number;
}

export class CampusSceneManager {
  public readonly root: THREE.Group;
  public readonly layerGroups: Record<LayerCategory, THREE.Group>;
  public currentSceneData: CampusSceneData | null = null;
  public currentSceneName = '未加载场景';

  private readonly gltfLoader = new GLTFLoader();
  private pickableMeshes: THREE.Mesh[] = [];

  constructor(parentScene: THREE.Scene) {
    this.root = new THREE.Group();
    this.root.name = 'campus_scene_root';

    this.layerGroups = {
      buildings: new THREE.Group(),
      roads: new THREE.Group(),
      water: new THREE.Group(),
      green: new THREE.Group(),
      boundary: new THREE.Group(),
    };

    for (const cat of ALL_LAYERS) {
      this.layerGroups[cat].name = cat;
      this.root.add(this.layerGroups[cat]);
    }

    parentScene.add(this.root);
  }

  public getMeshesByFeatureId(id: string): THREE.Mesh[] {
    return this.pickableMeshes.filter((m) => (m.userData?.campusMeta as FeatureMetadata | undefined)?.id === id);
  }

  public getPickableMeshes(): THREE.Mesh[] {
    return this.pickableMeshes;
  }

  public setLayerVisible(category: LayerCategory, visible: boolean): void {
    this.layerGroups[category].visible = visible;
  }

  public isLayerVisible(category: LayerCategory): boolean {
    return this.layerGroups[category].visible;
  }

  public clearScene(): void {
    clearRuntimeLod();
    clearBatches(this.layerGroups);
    for (const cat of ALL_LAYERS) {
      const group = this.layerGroups[cat];
      group.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.geometry.dispose();
          if (Array.isArray(obj.material)) {
            obj.material.forEach((m) => m.dispose());
          } else {
            obj.material.dispose();
          }
        }
      });
      group.clear();
      group.visible = true;
    }
    this.pickableMeshes = [];
    this.currentSceneData = null;
  }

  public async loadFromUrl(url: string): Promise<LoadedSceneSummary> {
    const start = performance.now();
    const lower = url.toLowerCase();
    if (lower.endsWith('.json')) {
      const resp = await fetch(url);
      if (!resp.ok) {
        throw new Error(`无法读取场景文件（HTTP ${resp.status}）：${url}`);
      }
      const data = (await resp.json()) as CampusSceneData;
      return this.loadSceneJson(data, start);
    }

    return new Promise<LoadedSceneSummary>((resolve, reject) => {
      this.gltfLoader.load(
        url,
        (gltf) => {
          try {
            resolve(this.ingestGltfScene(gltf.scene, url.split('/').pop() || '校园模型.glb', start));
          } catch (err) {
            reject(err);
          }
        },
        undefined,
        (err) => {
          reject(new Error(`加载 glTF/GLB 失败：${err instanceof Error ? err.message : String(err)}`));
        }
      );
    });
  }

  public async loadFromFile(file: File): Promise<LoadedSceneSummary> {
    const start = performance.now();
    const lower = file.name.toLowerCase();

    if (lower.endsWith('.json')) {
      const text = await file.text();
      let parsed: CampusSceneData;
      try {
        parsed = JSON.parse(text) as CampusSceneData;
      } catch {
        throw new Error(`JSON 格式解析失败：${file.name}`);
      }
      return this.loadSceneJson(parsed, start);
    }

    if (lower.endsWith('.glb') || lower.endsWith('.gltf')) {
      const buffer = await file.arrayBuffer();
      return new Promise<LoadedSceneSummary>((resolve, reject) => {
        this.gltfLoader.parse(
          buffer,
          '',
          (gltf) => {
            try {
              resolve(this.ingestGltfScene(gltf.scene, file.name, start));
            } catch (err) {
              reject(err);
            }
          },
          (err) => {
            reject(new Error(`解析 glTF/GLB 失败：${err instanceof Error ? err.message : String(err)}`));
          }
        );
      });
    }

    throw new Error(`暂不支持的文件格式：${file.name}（请导入 .glb、.gltf 或 campus_scene.json）`);
  }

  public loadSceneJson(data: CampusSceneData, startTime = performance.now()): LoadedSceneSummary {
    if (!data || !data.schema_version) {
      throw new Error('场景 JSON 缺少 schema_version 字段，不符合 03-data-contracts.md 契约。');
    }

    this.clearScene();
    this.currentSceneData = structuredClone(data);
    this.currentSceneName = data.name || '未命名校园场景';

    const defaults = data.defaults ?? {
      building_height: 12.0,
      level_height: 3.2,
      road_width: { primary: 12.0, secondary: 8.0, residential: 6.0, footway: 2.0, default: 4.0 },
      roof: 'flat',
    };

    const counts: Record<LayerCategory, number> = {
      buildings: 0,
      roads: 0,
      water: 0,
      green: 0,
      boundary: 0,
    };

    // 1. 绿地（y = 0.01）
    for (const item of data.green ?? []) {
      const mesh = this.buildAreaMesh(item, 'green', 0.01);
      if (mesh) {
        this.layerGroups.green.add(mesh);
        this.pickableMeshes.push(mesh);
        counts.green += 1;
      }
    }

    // 2. 水体（y = 0.03）
    for (const item of data.water ?? []) {
      const mesh = this.buildAreaMesh(item, 'water', 0.03);
      if (mesh) {
        this.layerGroups.water.add(mesh);
        this.pickableMeshes.push(mesh);
        counts.water += 1;
      }
    }

    // 3. 道路（y = 0.06）
    for (const road of data.roads ?? []) {
      const mesh = this.buildRoadMesh(road, defaults.road_width, 0.06);
      if (mesh) {
        this.layerGroups.roads.add(mesh);
        this.pickableMeshes.push(mesh);
        counts.roads += 1;
      }
    }

    // 4. 建筑（挤出高度）
    for (const bldg of data.buildings ?? []) {
      const mesh = this.buildBuildingMesh(bldg, defaults.building_height, defaults.level_height);
      if (mesh) {
        this.layerGroups.buildings.add(mesh);
        this.pickableMeshes.push(mesh);
        counts.buildings += 1;
      }
    }

    if (data.campus_boundary) {
      counts.boundary = this.renderCampusBoundary(data.campus_boundary);
    }
    shareMaterials(this.pickableMeshes);
    buildBatches(this.pickableMeshes);
    registerRuntimeLod(this.pickableMeshes);
    const totalEntities = counts.buildings + counts.roads + counts.water + counts.green + counts.boundary;
    return {
      sceneName: this.currentSceneName,
      sourceType: 'json',
      schemaVersion: data.schema_version,
      counts,
      meshCounts: { ...counts },
      totalEntities,
      totalMeshes: totalEntities,
      totalObjects: totalEntities,
      loadTimeMs: performance.now() - startTime,
    };
  }

  private ingestGltfScene(gltfRoot: THREE.Object3D, fileName: string, startTime: number): LoadedSceneSummary {
    this.clearScene();
    this.currentSceneName = fileName;

    const meshCounts: Record<LayerCategory, number> = {
      buildings: 0,
      roads: 0,
      water: 0,
      green: 0,
      boundary: 0,
    };
    const entityIds: Record<LayerCategory, Set<string>> = {
      buildings: new Set<string>(),
      roads: new Set<string>(),
      water: new Set<string>(),
      green: new Set<string>(),
      boundary: new Set<string>(),
    };

    gltfRoot.updateMatrixWorld(true);
    const meshesToMove: Array<{ mesh: THREE.Mesh; category: LayerCategory; meta: FeatureMetadata; origName: string }> = [];

    gltfRoot.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;

      const category = this.resolveCategoryFromObject(obj);
      const mergedExtras = this.collectFeatureExtras(obj);
      const id =
        (typeof mergedExtras.entity_id === 'string' && mergedExtras.entity_id) ||
        (typeof mergedExtras.parent_id === 'string' && mergedExtras.parent_id) ||
        (typeof mergedExtras.id === 'string' && mergedExtras.id) ||
        (typeof mergedExtras.building_id === 'string' && mergedExtras.building_id) ||
        this.resolveParentFeatureName(obj) ||
        obj.name ||
        `${category}_${meshesToMove.length + 1}`;
      const displayName =
        (typeof mergedExtras.name === 'string' && mergedExtras.name) ||
        this.resolveParentFeatureName(obj) ||
        obj.name ||
        `${LAYER_LABELS[category]} #${meshesToMove.length + 1}`;
      const extras = mergedExtras;

      // 计算包围盒高度供属性面板显示
      obj.geometry.computeBoundingBox();
      const bbox = obj.geometry.boundingBox;
      const measuredHeight = bbox ? Number((bbox.max.y - bbox.min.y).toFixed(2)) : undefined;
      const height = typeof extras.height === 'number' ? extras.height : measuredHeight;

      const meta: FeatureMetadata = {
        id,
        name: displayName,
        category,
        height,
        baseHeight: height,
        levels: typeof extras.levels === 'number' ? extras.levels : null,
        minHeight: typeof extras.min_height === 'number' ? extras.min_height : 0,
        roadType: typeof extras.type === 'string' ? extras.type : undefined,
        roadWidth: typeof extras.width === 'number' ? extras.width : undefined,
        kind: typeof extras.kind === 'string' ? extras.kind : undefined,
        materialPreset: DEFAULT_CATEGORY_PRESET[category],
        partName: obj.name || undefined,
        tags: extras,
      };

      meshesToMove.push({ mesh: obj, category, meta, origName: obj.name || '' });
    });

    // 统计每个实体的子网格数量，确保多子网格建筑（LOD2）展示与整栋联动一致
    const partCountById = new Map<string, number>();
    const maxHeightById = new Map<string, number>();
    for (const entry of meshesToMove) {
      partCountById.set(entry.meta.id, (partCountById.get(entry.meta.id) ?? 0) + 1);
      if (typeof entry.meta.height === 'number' && entry.meta.height > 0) {
        maxHeightById.set(entry.meta.id, Math.max(maxHeightById.get(entry.meta.id) ?? 0, entry.meta.height));
      }
    }

    for (const { mesh, category, meta, origName } of meshesToMove) {
      meta.partCount = partCountById.get(meta.id) ?? 1;
      const unifiedHeight = maxHeightById.get(meta.id);
      if (unifiedHeight && (!meta.height || meta.height < unifiedHeight)) {
        meta.height = unifiedHeight;
        meta.baseHeight = unifiedHeight;
      }
      // 保留世界变换并挂载到对应图层组
      mesh.applyMatrix4(mesh.matrixWorld);
      mesh.position.set(0, 0, 0);
      mesh.rotation.set(0, 0, 0);
      mesh.scale.set(1, 1, 1);
      mesh.updateMatrix();
      if (!mesh.geometry.attributes.normal) {
        mesh.geometry.computeVertexNormals();
      }
      // 兼容尚未导出 TEXCOORD_0 的 GLB：缺失 UV 时按世界米制自动生成盒式 UV；已有原生 UV 则直接保留
      ensureMetricUVs(mesh.geometry);

      if (category === 'buildings') {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      } else {
        mesh.receiveShadow = true;
      }

      // 克隆独立材质并绑定 CC0 PBR 贴图与 HDRI 环境反射（已有内置贴图的外部精模直接保留原贴图）
      if (mesh.material instanceof THREE.Material) {
        mesh.material = this.enhancePbrMaterial(mesh.material.clone(), mesh.name, category);
      } else if (Array.isArray(mesh.material)) {
        mesh.material = mesh.material.map((m) => this.enhancePbrMaterial(m.clone(), mesh.name, category));
      } else {
        mesh.material = createMaterialFromPreset(DEFAULT_CATEGORY_PRESET[category]);
      }

      if (mesh.material instanceof THREE.MeshStandardMaterial) {
        meta.colorHex = `#${mesh.material.color.getHexString()}`;
        if (mesh.material.map && (mesh.material.transparent || mesh.material.alphaTest > 0)) {
          mesh.castShadow = false;
        }
      }
      mesh.name = origName || meta.id;
      mesh.userData = { ...mesh.userData, parentId: meta.id, partName: origName || meta.id, campusMeta: meta };

      this.layerGroups[category].add(mesh);
      this.pickableMeshes.push(mesh);
      meshCounts[category] += 1;
      entityIds[category].add(meta.id);
    }

    shareMaterials(this.pickableMeshes);
    buildBatches(this.pickableMeshes);
    registerRuntimeLod(this.pickableMeshes);
    const counts: Record<LayerCategory, number> = {
      buildings: entityIds.buildings.size,
      roads: entityIds.roads.size,
      water: entityIds.water.size,
      green: entityIds.green.size,
      boundary: entityIds.boundary.size,
    };
    const totalEntities = counts.buildings + counts.roads + counts.water + counts.green + counts.boundary;
    const totalMeshes = meshCounts.buildings + meshCounts.roads + meshCounts.water + meshCounts.green + meshCounts.boundary;
    return {
      sceneName: this.currentSceneName,
      sourceType: 'glb',
      counts,
      meshCounts,
      totalEntities,
      totalMeshes,
      totalObjects: totalEntities,
      loadTimeMs: performance.now() - startTime,
    };
  }

  private collectFeatureExtras(obj: THREE.Object3D): Record<string, unknown> {
    const merged: Record<string, unknown> = {};
    const chain: THREE.Object3D[] = [];
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      const lower = (cur.name || '').toLowerCase();
      if (['buildings', 'roads', 'water', 'green', 'boundary', 'scene'].includes(lower)) break;
      chain.push(cur);
      cur = cur.parent;
    }
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      const ud = chain[i].userData as Record<string, unknown> | undefined;
      if (ud) Object.assign(merged, ud);
    }
    return merged;
  }

  private resolveParentFeatureName(obj: THREE.Object3D): string | null {
    let cur: THREE.Object3D | null = obj.parent;
    while (cur) {
      const name = (cur.name || '').trim();
      const lower = name.toLowerCase();
      if (!name || ['buildings', 'roads', 'water', 'green', 'boundary', 'scene'].includes(lower)) {
        break;
      }
      if (name.startsWith('osm:') || name.startsWith('bldg:') || cur.userData?.id) {
        return (typeof cur.userData?.id === 'string' && cur.userData.id) || name;
      }
      cur = cur.parent;
    }
    return null;
  }

  private enhancePbrMaterial(
    mat: THREE.Material,
    meshName: string,
    category: LayerCategory
  ): THREE.Material {
    if (!(mat instanceof THREE.MeshStandardMaterial)) {
      return mat;
    }

    // 外部精模若自带贴图（如 data/custom_models/），保留其原生贴图与色彩，仅确保单套 UV 时 aoMap 通道正确
    if (mat.map) {
      mat.map.anisotropy = Math.max(mat.map.anisotropy || 1, 8);
      if (mat.aoMap) {
        mat.aoMap.channel = 0;
      }
      mat.envMapIntensity = Math.max(mat.envMapIntensity || 0.8, 0.85);
      return mat;
    }

    const hint = `${mat.name || ''} ${meshName || ''}`.toLowerCase();

    if (hint.includes('gold')) {
      mat.roughness = Math.min(mat.roughness, 0.24);
      mat.metalness = Math.max(mat.metalness, 0.88);
      mat.envMapIntensity = 1.75;
      mat.needsUpdate = true;
      return mat;
    }

    if (hint.includes('bronze') || hint.includes('caisson') || hint.includes('藻井')) {
      mat.roughness = Math.min(mat.roughness, 0.36);
      mat.metalness = Math.max(mat.metalness, 0.72);
      mat.envMapIntensity = 1.5;
      mat.needsUpdate = true;
      return mat;
    }

    if (hint.includes('plaque') || hint.includes('sign_plaque')) {
      mat.roughness = Math.min(mat.roughness, 0.42);
      mat.metalness = Math.max(mat.metalness, 0.18);
      mat.envMapIntensity = 0.75;
      mat.needsUpdate = true;
      return mat;
    }

    if (hint.includes('glass') || hint.includes('curtain') || hint.includes('window') || hint.includes('玻璃')) {
      return applyPbrSetToMaterial(mat, 'glass_curtain_procedural', {
        preserveTint: true,
        tintStrength: 0.22,
        roughness: 0.95,
        metalness: 0.38,
        envMapIntensity: 1.65,
      });
    }

    if (hint.includes('silver') || hint.includes('steel') || hint.includes('rib') || hint.includes('metal') || hint.includes('dome')) {
      return applyPbrSetToMaterial(mat, 'dark_metal_aluminum', {
        preserveTint: true,
        tintStrength: 0.58,
        roughness: 0.36,
        metalness: 0.65,
        envMapIntensity: 1.45,
      });
    }

    if (hint.includes('slate') || hint.includes('roof') || hint.includes('屋顶')) {
      return applyPbrSetToMaterial(mat, 'dark_metal_aluminum', {
        preserveTint: true,
        tintStrength: 0.55,
        roughness: 0.52,
        metalness: 0.45,
        envMapIntensity: 1.15,
      });
    }

    if (hint.includes('brick') || hint.includes('红砖')) {
      return applyPbrSetToMaterial(mat, 'red_brick_facade', {
        preserveTint: true,
        tintStrength: 0.25,
      });
    }

    if (
      hint.includes('stone') ||
      hint.includes('plinth') ||
      hint.includes('granite') ||
      hint.includes('colonnade') ||
      hint.includes('step') ||
      hint.includes('podium') ||
      hint.includes('arch')
    ) {
      return applyPbrSetToMaterial(mat, 'light_stone_facade', {
        preserveTint: true,
        tintStrength: 0.45,
      });
    }

    if (hint.includes('plaza') || hint.includes('paving') || hint.includes('footway') || hint.includes('square')) {
      return applyPbrSetToMaterial(mat, 'plaza_stone_paving', {
        preserveTint: true,
        tintStrength: 0.35,
      });
    }

    if (hint.includes('asphalt') || category === 'roads') {
      return applyPbrSetToMaterial(mat, 'asphalt_road', {
        preserveTint: true,
        tintStrength: 0.3,
      });
    }

    if (hint.includes('grass') || hint.includes('lawn') || category === 'green') {
      return applyPbrSetToMaterial(mat, 'campus_lawn_grass', {
        preserveTint: true,
        tintStrength: 0.32,
      });
    }

    if (category === 'water') {
      mat.roughness = 0.12;
      mat.metalness = 0.18;
      mat.envMapIntensity = 1.55;
      return mat;
    }

    return applyPbrSetToMaterial(mat, 'fair_faced_concrete_wall', {
      preserveTint: true,
      tintStrength: 0.42,
    });
  }

  private resolveCategoryFromObject(obj: THREE.Object3D): LayerCategory {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      const lower = (cur.name || '').toLowerCase();
      const extraCat = String(cur.userData?.category ?? cur.userData?.layer ?? '').toLowerCase();
      for (const candidate of [extraCat, lower]) {
        if (candidate.includes('building')) return 'buildings';
        if (candidate.includes('road') || candidate.includes('highway')) return 'roads';
        if (candidate.includes('water') || candidate.includes('lake')) return 'water';
        if (candidate.includes('green') || candidate.includes('grass') || candidate.includes('park')) return 'green';
        if (candidate.includes('boundary') || candidate.includes('fence') || candidate.includes('border')) return 'boundary';
      }
      cur = cur.parent;
    }
    return 'buildings';
  }

  private createShapeFromPolygon(polygon: Point2D[], holes?: Point2D[][]): THREE.Shape | null {
    if (!polygon || polygon.length < 3) return null;
    const shape = new THREE.Shape();
    shape.moveTo(polygon[0][0], polygon[0][1]);
    for (let i = 1; i < polygon.length; i += 1) {
      shape.lineTo(polygon[i][0], polygon[i][1]);
    }
    shape.closePath();

    if (holes && holes.length > 0) {
      for (const hole of holes) {
        if (hole.length < 3) continue;
        const path = new THREE.Path();
        path.moveTo(hole[0][0], hole[0][1]);
        for (let i = 1; i < hole.length; i += 1) {
          path.lineTo(hole[i][0], hole[i][1]);
        }
        path.closePath();
        shape.holes.push(path);
      }
    }
    return shape;
  }

  private buildBuildingMesh(
    bldg: BuildingFeature,
    defaultHeight: number,
    levelHeight: number
  ): THREE.Mesh | null {
    const shape = this.createShapeFromPolygon(bldg.polygon, bldg.holes);
    if (!shape) return null;

    const resolvedHeight =
      typeof bldg.height === 'number' && bldg.height > 0
        ? bldg.height
        : typeof bldg.levels === 'number' && bldg.levels > 0
          ? Number((bldg.levels * levelHeight).toFixed(2))
          : defaultHeight;

    const minHeight = typeof bldg.min_height === 'number' ? bldg.min_height : 0;

    // ENU (x, y) 平面挤出 +Z 高度后绕 X 轴旋转 -90° => (x_enu, z_enu, -y_enu) 严格对齐 03-data-contracts.md 2.2 节
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: resolvedHeight,
      bevelEnabled: false,
      curveSegments: 1,
    });
    geo.rotateX(-Math.PI / 2);
    geo.computeVertexNormals();

    const savedPreset = typeof bldg.tags?.material_preset === 'string' ? bldg.tags.material_preset : null;
    const savedColor = typeof bldg.tags?.color_hex === 'string' ? bldg.tags.color_hex : undefined;
    const presetId =
      savedPreset ||
      (bldg.tags && String(bldg.tags.building) === 'library'
        ? 'stone'
        : bldg.tags && String(bldg.tags.building) === 'university'
          ? 'warm-brick'
          : 'concrete');

    const mat = createMaterialFromPreset(presetId, savedColor);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = minHeight;
    mesh.visible = bldg.tags?.hidden === true ? false : true;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.name = bldg.id;

    const meta: FeatureMetadata = {
      id: bldg.id,
      name: bldg.name || bldg.id,
      category: 'buildings',
      height: resolvedHeight,
      baseHeight: resolvedHeight,
      levels: bldg.levels ?? null,
      minHeight,
      materialPreset: presetId,
      colorHex: `#${mat.color.getHexString()}`,
      tags: bldg.tags,
    };
    mesh.userData = { ...bldg.tags, id: bldg.id, name: meta.name, category: 'buildings', campusMeta: meta };
    return mesh;
  }

  private buildAreaMesh(area: AreaFeature, category: 'water' | 'green', yOffset: number): THREE.Mesh | null {
    const shape = this.createShapeFromPolygon(area.polygon, area.holes);
    if (!shape) return null;

    const geo = new THREE.ShapeGeometry(shape);
    geo.rotateX(-Math.PI / 2);
    geo.computeVertexNormals();

    const presetId =
      category === 'water' ? 'water' : area.kind === 'forest' ? 'forest' : 'grass';
    const mat = createMaterialFromPreset(presetId);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = yOffset;
    mesh.receiveShadow = true;
    mesh.name = area.id;

    const meta: FeatureMetadata = {
      id: area.id,
      name: area.name || area.id,
      category,
      kind: area.kind,
      materialPreset: presetId,
      colorHex: `#${mat.color.getHexString()}`,
      tags: area.tags,
    };
    mesh.userData = { ...area.tags, id: area.id, name: meta.name, category, campusMeta: meta };
    return mesh;
  }

  private buildRoadMesh(
    road: RoadFeature,
    defaultWidths: Record<string, number>,
    yOffset: number
  ): THREE.Mesh | null {
    const pts = road.line;
    if (!pts || pts.length < 2) return null;

    const width =
      typeof road.width === 'number' && road.width > 0
        ? road.width
        : defaultWidths[road.type] ?? defaultWidths.default ?? 4.0;
    const halfW = width / 2;

    const positions: number[] = [];
    const indices: number[] = [];
    let vertexCount = 0;

    for (let i = 0; i < pts.length - 1; i += 1) {
      const [x1, y1] = pts[i];
      const [x2, y2] = pts[i + 1];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) continue;

      const nx = (-dy / len) * halfW;
      const ny = (dx / len) * halfW;

      // ENU (x, y) -> Three.js Y-up (x, yOffset, -y)
      const p0: [number, number, number] = [x1 + nx, yOffset, -(y1 + ny)];
      const p1: [number, number, number] = [x1 - nx, yOffset, -(y1 - ny)];
      const p2: [number, number, number] = [x2 - nx, yOffset, -(y2 - ny)];
      const p3: [number, number, number] = [x2 + nx, yOffset, -(y2 + ny)];

      positions.push(...p0, ...p1, ...p2, ...p3);
      indices.push(
        vertexCount,
        vertexCount + 1,
        vertexCount + 2,
        vertexCount,
        vertexCount + 2,
        vertexCount + 3
      );
      vertexCount += 4;
    }

    if (vertexCount === 0) return null;

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const presetId = road.type === 'footway' ? 'footway' : 'asphalt';
    const mat = createMaterialFromPreset(presetId);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    mesh.name = road.id;

    const meta: FeatureMetadata = {
      id: road.id,
      name: road.name || road.id,
      category: 'roads',
      roadType: road.type,
      roadWidth: width,
      materialPreset: presetId,
      colorHex: `#${mat.color.getHexString()}`,
      tags: road.tags,
    };
    mesh.userData = { ...road.tags, id: road.id, name: meta.name, category: 'roads', campusMeta: meta };
    return mesh;
  }

  /**
   * 加载与 .glb 配套的 campus_scene.json（补充 v0.2 campus_boundary 与 landmarks 元数据）
   */
  public attachCompanionSceneData(data: CampusSceneData): number {
    this.currentSceneData = structuredClone(data);
    if (data.name) {
      this.currentSceneName = data.name;
    }
    if (data.campus_boundary && this.layerGroups.boundary.children.length === 0) {
      return this.renderCampusBoundary(data.campus_boundary);
    }
    return this.layerGroups.boundary.children.length;
  }

  /**
   * 按 v0.2 契约渲染校区整体外围轮廓（ENU [x, y] -> Y-up (x, y, -y_enu)）与校门标记
   */
  public renderCampusBoundary(boundary: CampusBoundary): number {
    this.layerGroups.boundary.clear();
    let count = 0;

    if (boundary.polygon && boundary.polygon.length >= 3) {
      const pts = boundary.polygon.map(([x, y]) => new THREE.Vector3(x, 0.35, -y));
      const lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      const lineMat = new THREE.LineBasicMaterial({ color: 0xf59e0b, linewidth: 2 });
      const loop = new THREE.LineLoop(lineGeo, lineMat);
      loop.name = boundary.name || 'campus_boundary_outline';
      this.layerGroups.boundary.add(loop);
      count += 1;

      // 外围半透明围界光带（高度 3.5m），方便远景一眼识别全校区范围
      const wallPositions: number[] = [];
      const wallIndices: number[] = [];
      const n = boundary.polygon.length;
      for (let i = 0; i < n; i += 1) {
        const [x1, y1] = boundary.polygon[i];
        const [x2, y2] = boundary.polygon[(i + 1) % n];
        if (Math.hypot(x2 - x1, y2 - y1) < 1e-4) continue;
        const base = wallPositions.length / 3;
        wallPositions.push(x1, 0.1, -y1, x2, 0.1, -y2, x2, 3.6, -y2, x1, 3.6, -y1);
        wallIndices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
      if (wallPositions.length > 0) {
        const wallGeo = new THREE.BufferGeometry();
        wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(wallPositions, 3));
        wallGeo.setIndex(wallIndices);
        wallGeo.computeVertexNormals();
        const wallMat = new THREE.MeshBasicMaterial({
          color: 0xf59e0b,
          transparent: true,
          opacity: 0.22,
          side: THREE.DoubleSide,
          depthWrite: false,
        });
        const wallMesh = new THREE.Mesh(wallGeo, wallMat);
        wallMesh.name = 'campus_boundary_ribbon';
        this.layerGroups.boundary.add(wallMesh);
      }
    }

    // 校门已由实景 3D 门楼模型与地标标注呈现，不再叠加黄色占位圆柱避免穿模

    return count;
  }
}
