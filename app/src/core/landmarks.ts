import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import {
  LANDMARK_CATEGORY_LABELS,
  type CampusGate,
  type FeatureMetadata,
  type LandmarkCategory,
  type LandmarkFeature,
  type LayerCategory,
} from '../types/scene';
import { getBuiltinAliases, getCanonicalGateKey } from './search';

export type LandmarkDisplayMode = 'major' | 'all' | 'hidden';

export interface LandmarkItem {
  id: string;
  name: string;
  aliases?: string[];
  categoryLabel: string;
  isMajor: boolean;
  isWater: boolean;
  isGate: boolean;
  isMetro?: boolean;
  metroLine?: string | null;
  metroColorHex?: string | null;
  buildingId?: string | null;
  description?: string | null;
  mesh: THREE.Mesh | null;
  anchorPosition: THREE.Vector3; // Three.js Y-up
}

const MAJOR_LANDMARK_KEYWORDS = [
  '图书馆',
  '焦廷标',
  '活动中心',
  '报告厅',
  '体育馆',
  '游泳馆',
  '田家炳',
  '金智楼',
  '纪忠楼',
  '实验楼',
  '教学楼',
  '食堂',
  '南门',
  '北门',
  '东门',
  '西门',
  '东北门',
  '九龙湖',
  '月牙湾',
  '学院',
  '地铁',
  '号线',
  '九龙湖南站',
  '东大九龙湖校区站',
];

const DORM_UNIT_PATTERN = /^(梅园|桃园|橘园)\d+[A-Z]?$/;

function isMajorByName(name: string, category: LayerCategory): boolean {
  if (category === 'water') return true;
  if (DORM_UNIT_PATTERN.test(name.trim())) return false;
  return MAJOR_LANDMARK_KEYWORDS.some((kw) => name.includes(kw));
}

function detectMetroLine(name: string, category?: string): { isMetro: boolean; line: string | null } {
  const cat = (category || "").toLowerCase();
  const isMetro =
    cat === "metro" ||
    cat === "subway" ||
    cat === "transit" ||
    name.includes("地铁") ||
    name.includes("号线") ||
    name.includes("九龙湖南站") ||
    name.includes("东大九龙湖校区站");
  if (!isMetro) return { isMetro: false, line: null };
  if (name.includes("3号线") || name.includes("三号线") || name.includes("东大九龙湖校区")) {
    return { isMetro: true, line: "3" };
  }
  if (name.includes("5号线") || name.includes("五号线") || name.includes("九龙湖南")) {
    return { isMetro: true, line: "5" };
  }
  return { isMetro: true, line: null };
}

/**
 * ENU Z-up [x, y, z] -> Three.js Y-up (x, z, -y)
 */
function enuToYUp(pos: [number, number, number]): THREE.Vector3 {
  return new THREE.Vector3(pos[0], pos[2], -pos[1]);
}

export class LandmarkManager {
  public readonly group: THREE.Group;
  private items: LandmarkItem[] = [];
  private labelObjects: Array<{ item: LandmarkItem; labelObj: CSS2DObject; stem: THREE.Line }> = [];
  private mode: LandmarkDisplayMode = 'major';
  private onPickLandmark?: (item: LandmarkItem) => void;

  constructor(parentScene: THREE.Scene, onPickLandmark?: (item: LandmarkItem) => void) {
    this.group = new THREE.Group();
    this.group.name = '__landmarks__';
    this.onPickLandmark = onPickLandmark;
    parentScene.add(this.group);
  }

  /**
   * 优先按 v0.2 契约 landmarks + gates 生成标注；若为空则自动回退到从网格属性提取命名建筑（兼容 v0.1）
   */
  public rebuild(
    meshes: THREE.Mesh[],
    contractLandmarks?: LandmarkFeature[],
    gates?: CampusGate[]
  ): LandmarkItem[] {
    if (contractLandmarks && contractLandmarks.length > 0) {
      return this.rebuildFromContract(contractLandmarks, meshes, gates);
    }
    this.rebuildFromMeshes(meshes);
    if (gates && gates.length > 0) {
      for (const gate of gates) {
        const base = enuToYUp(gate.position);
        const anchor = new THREE.Vector3(base.x, base.y + 12, base.z);
        this.addLandmarkPin({
          id: gate.id,
          name: gate.name,
          aliases: Array.from(new Set([...(gate.aliases ?? []), ...getBuiltinAliases(gate.name)])),
          categoryLabel: '校门',
          isMajor: true,
          isWater: false,
          isGate: true,
          mesh: null,
          anchorPosition: anchor,
        }, base.y + 0.5);
      }
      this.applyMode(this.mode);
    }
    return this.items;
  }

  private rebuildFromContract(
    contractLandmarks: LandmarkFeature[],
    meshes: THREE.Mesh[],
    gates?: CampusGate[]
  ): LandmarkItem[] {
    this.clear();

    const meshById = new Map<string, THREE.Mesh>();
    for (const mesh of meshes) {
      const meta = mesh.userData?.campusMeta as FeatureMetadata | undefined;
      if (meta?.id) meshById.set(meta.id, mesh);
      if (mesh.name) meshById.set(mesh.name, mesh);
    }

    const seenIds = new Set<string>();
    const seenGateKeys = new Set<string>();

    for (const lm of contractLandmarks) {
      seenIds.add(lm.id);
      const gateKey = getCanonicalGateKey(lm.name);
      if (gateKey) seenGateKeys.add(gateKey);
      const linkedMesh = lm.building_id ? meshById.get(lm.building_id) ?? null : null;
      const base = enuToYUp(lm.position);
      const metroInfo = detectMetroLine(lm.name, lm.category);
      const pinOffset = metroInfo.isMetro ? 18 : lm.category === 'lake' || lm.category === 'gate' ? 14 : 10;
      const anchor = new THREE.Vector3(base.x, base.y + pinOffset, base.z);

      const catKey = lm.category as LandmarkCategory;
      const metaLine = lm.meta?.line ? String(lm.meta.line) : null;
      const metaColor = lm.meta?.color ? String(lm.meta.color) : null;
      const categoryLabel = metroInfo.isMetro
        ? metaLine
          ? `地铁${metaLine}`
          : metroInfo.line
          ? `地铁${metroInfo.line}号线`
          : '地铁站'
        : LANDMARK_CATEGORY_LABELS[catKey] ?? lm.category ?? '地标';

      this.addLandmarkPin(
        {
          id: lm.id,
          name: lm.name,
          aliases: Array.from(new Set([...(lm.aliases ?? []), ...getBuiltinAliases(lm.name)])),
          categoryLabel,
          isMajor: metroInfo.isMetro || (lm.priority ?? 1) === 1,
          isWater: lm.category === 'lake',
          isGate: lm.category === 'gate',
          isMetro: metroInfo.isMetro,
          metroLine: metroInfo.line,
          metroColorHex: metaColor,
          buildingId: lm.building_id ?? null,
          description: lm.description ?? null,
          mesh: linkedMesh,
          anchorPosition: anchor,
        },
        base.y + 0.5
      );
    }

    // 补充未在 landmarks 中列出的校门
    for (const gate of gates ?? []) {
      const gKey = getCanonicalGateKey(gate.name);
      if (seenIds.has(gate.id) || (gKey && seenGateKeys.has(gKey))) continue;
      if (gKey) seenGateKeys.add(gKey);
      const base = enuToYUp(gate.position);
      const anchor = new THREE.Vector3(base.x, base.y + 12, base.z);
      this.addLandmarkPin(
        {
          id: gate.id,
          name: gate.name,
          categoryLabel: '校门',
          isMajor: true,
          isWater: false,
          isGate: true,
          mesh: null,
          anchorPosition: anchor,
        },
        base.y + 0.5
      );
    }

    this.items.sort((a, b) => {
      if (a.isMajor !== b.isMajor) return a.isMajor ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
    this.applyMode(this.mode);
    return this.items;
  }

  private rebuildFromMeshes(meshes: THREE.Mesh[]): LandmarkItem[] {
    this.clear();

    const bestByName = new Map<string, { mesh: THREE.Mesh; meta: FeatureMetadata; box: THREE.Box3; volume: number }>();

    for (const mesh of meshes) {
      const meta = mesh.userData?.campusMeta as FeatureMetadata | undefined;
      if (!meta) continue;
      if (meta.category !== 'buildings' && meta.category !== 'water') continue;

      const rawName = (meta.name || '').trim();
      if (!rawName || rawName === meta.id || rawName.startsWith('osm:') || rawName.startsWith('demo:')) continue;

      const box = new THREE.Box3().setFromObject(mesh);
      if (box.isEmpty()) continue;
      const size = box.getSize(new THREE.Vector3());
      const volume = Math.max(size.x * size.z, 1) * Math.max(size.y, 1);

      const existing = bestByName.get(rawName);
      if (!existing || volume > existing.volume) {
        bestByName.set(rawName, { mesh, meta, box, volume });
      }
    }

    for (const [name, entry] of bestByName.entries()) {
      const center = entry.box.getCenter(new THREE.Vector3());
      const topY = entry.box.max.y;
      const isMajor = isMajorByName(name, entry.meta.category);
      const pinHeight = entry.meta.category === 'water' ? 14 : 10;
      const anchor = new THREE.Vector3(center.x, topY + pinHeight, center.z);

      this.addLandmarkPin(
        {
          id: entry.meta.id,
          name,
          categoryLabel: entry.meta.category === 'water' ? '湖泊水体' : isMajor ? '主要地标' : '建筑',
          isMajor,
          isWater: entry.meta.category === 'water',
          isGate: name.includes('门'),
          buildingId: entry.meta.id,
          mesh: entry.mesh,
          anchorPosition: anchor,
        },
        topY + 0.5
      );
    }

    this.items.sort((a, b) => {
      if (a.isMajor !== b.isMajor) return a.isMajor ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });
    this.applyMode(this.mode);
    return this.items;
  }

  private addLandmarkPin(item: LandmarkItem, stemStartY: number): void {
    const stemGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(item.anchorPosition.x, stemStartY, item.anchorPosition.z),
      item.anchorPosition,
    ]);
    const parsedMetaColor = item.metroColorHex ? Number.parseInt(item.metroColorHex.replace(/^#/, ''), 16) : Number.NaN;
    const metroColor = !Number.isNaN(parsedMetaColor)
      ? parsedMetaColor
      : item.metroLine === '3'
      ? 0x009a44
      : item.metroLine === '5'
      ? 0xe6b422
      : 0x0d9488;
    const stemColor = item.isMetro
      ? metroColor
      : item.isGate
      ? 0xf59e0b
      : item.isWater
      ? 0x0ea5e9
      : item.isMajor
      ? 0x2563eb
      : 0x64748b;
    const stemMat = new THREE.LineBasicMaterial({
      color: stemColor,
      transparent: true,
      opacity: 0.78,
    });
    const stem = new THREE.Line(stemGeo, stemMat);

    const el = document.createElement('button');
    el.type = 'button';
    el.className = [
      'landmark-pin',
      item.isMajor ? 'landmark-major' : 'landmark-minor',
      item.isWater ? 'landmark-water' : '',
      item.isGate ? 'landmark-gate' : '',
      item.isMetro ? 'landmark-metro' : '',
      item.metroLine === '3' ? 'landmark-metro-line3' : '',
      item.metroLine === '5' ? 'landmark-metro-line5' : '',
    ]
      .filter(Boolean)
      .join(' ');
    el.textContent = item.name;
    if (item.isMetro && item.metroColorHex) {
      el.style.background = item.metroColorHex;
      el.style.borderColor = '#ffffff';
    }
    el.title = item.description ? `${item.name}：${item.description}` : `点击定位：${item.name}`;
    el.addEventListener('pointerdown', (e) => e.stopPropagation());
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onPickLandmark?.(item);
    });

    const labelObj = new CSS2DObject(el);
    labelObj.position.copy(item.anchorPosition);

    if (item.isMetro) {
      const beacon = new THREE.Mesh(
        new THREE.CylinderGeometry(5.5, 5.5, 1.4, 24),
        new THREE.MeshStandardMaterial({
          color: metroColor,
          emissive: metroColor,
          emissiveIntensity: 0.45,
          roughness: 0.35,
        })
      );
      beacon.position.set(item.anchorPosition.x, stemStartY + 0.7, item.anchorPosition.z);
      beacon.name = `metro_beacon_${item.id}`;
      this.group.add(beacon);
    }
    this.group.add(stem);
    this.group.add(labelObj);
    this.items.push(item);
    this.labelObjects.push({ item, labelObj, stem });
  }

  public applyMode(mode: LandmarkDisplayMode): void {
    this.mode = mode;
    for (const entry of this.labelObjects) {
      const visible = mode === 'all' || (mode === 'major' && entry.item.isMajor);
      entry.labelObj.visible = visible;
      entry.stem.visible = visible;
      entry.labelObj.element.style.display = visible ? '' : 'none';
    }
  }

  public setHighlighted(landmarkId: string | null): void {
    for (const entry of this.labelObjects) {
      entry.labelObj.element.classList.toggle('landmark-roam-highlight', landmarkId !== null && entry.item.id === landmarkId);
    }
  }

  public getItems(): LandmarkItem[] {
    return this.items;
  }

  public clear(): void {
    for (const entry of this.labelObjects) {
      entry.stem.geometry.dispose();
      (entry.stem.material as THREE.Material).dispose();
      entry.labelObj.element.remove();
    }
    this.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        (obj.material as THREE.Material).dispose();
      }
    });
    this.group.clear();
    this.labelObjects = [];
    this.items = [];
  }
}
