import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { CampusSceneData, Point2D, RoadFeature } from '../types/scene';
import { ensureMetricUVs, pbrTextureLibrary } from './textures';

export interface RoadDetailStats {
  motorRoads: number;
  footways: number;
  intersections: number;
  crosswalks: number;
  curbSegments: number;
  sidewalkSegments: number;
  markingSegments: number;
  hasCampusInfill: boolean;
}

const DEFAULT_WIDTHS: Record<string, number> = {
  motorway: 16,
  primary: 12,
  primary_link: 9,
  secondary: 10,
  tertiary: 8.5,
  unclassified: 7.0,
  residential: 6.5,
  living_street: 5.5,
  service: 4.8,
  cycleway: 2.8,
  footway: 2.4,
  path: 2.0,
  steps: 2.4,
  default: 5.0,
};

const MOTOR_TYPES = new Set([
  'motorway',
  'primary',
  'primary_link',
  'secondary',
  'tertiary',
  'unclassified',
  'residential',
  'living_street',
  'service',
]);

const FOOTWAY_TYPES = new Set(['footway', 'path', 'cycleway', 'steps', 'pedestrian']);

/**
 * 校园道路精细化渲染与地面空白消除系统：
 * - 机动车道标线（双黄/单黄中心线、虚线分道线、白色路边实线）
 * - 交叉口斑马线（自动识别道路交叉节点并退让布置）
 * - 3D 立体花岗岩路缘石（沿机动车道两侧连续布置并在路口自动收口）
 * - 人行道与步道地砖铺装（衔接路缘石与绿化/建筑，消除道路周边空白）
 * - 校园边界连续草地基底（消除非绿地地块与道路/湖岸之间的白色空洞）
 *
 * 所有同类几何合并为单个静态 Mesh，仅增加 5~6 个 Draw Calls，对漫游帧率零负担。
 */
export class CampusRoadDetailManager {
  public readonly root = new THREE.Group();
  private readonly roadGroup = new THREE.Group();
  private readonly infillGroup = new THREE.Group();
  private stats: RoadDetailStats = {
    motorRoads: 0,
    footways: 0,
    intersections: 0,
    crosswalks: 0,
    curbSegments: 0,
    sidewalkSegments: 0,
    markingSegments: 0,
    hasCampusInfill: false,
  };

  constructor() {
    this.root.name = '__road_details__';
    this.roadGroup.name = '__road_details_surface__';
    this.infillGroup.name = '__campus_ground_infill__';
    this.root.add(this.infillGroup);
    this.root.add(this.roadGroup);
  }

  private loadTiledTex(relPath: string, repeatPerMeter: number, isColor: boolean): THREE.Texture {
    const url = `./data/textures/${relPath}`;
    const tex = new THREE.Texture();
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeatPerMeter, repeatPerMeter);
    tex.anisotropy = 4;
    tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;

    const fetchImg = (attempt: number): void => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        tex.image = img;
        tex.needsUpdate = true;
      };
      img.onerror = () => {
        if (attempt < 3) {
          setTimeout(() => fetchImg(attempt + 1), 150 * (attempt + 1));
        }
      };
      img.src = attempt === 0 ? url : `${url}?retry=${attempt}`;
    };
    fetchImg(0);
    return tex;
  }

  /**
   * 优先加载数据与重建管线生成的 road_details.glb；若存在则按规范材质名绑定 CC0 PBR 贴图并返回 true。
   */
  public async tryLoadRoadDetailsGlb(url = './data/processed/road_details.glb'): Promise<boolean> {
    try {
      const head = await fetch(url, { method: 'HEAD' });
      if (!head.ok) return false;
      const loader = new GLTFLoader();
      const gltf = await loader.loadAsync(url);
      this.clear();

      const asphaltSet = pbrTextureLibrary.getSet('asphalt_road');
      const plazaSet = pbrTextureLibrary.getSet('plaza_stone_paving');
      const grassSet = pbrTextureLibrary.getSet('campus_lawn_grass');
      const swDiff = this.loadTiledTex('road/sidewalk_paver_diff.jpg', 0.55, true);
      const swNor = this.loadTiledTex('road/sidewalk_paver_nor.jpg', 0.55, false);
      const swArm = this.loadTiledTex('road/sidewalk_paver_arm.jpg', 0.55, false);
      const curbDiff = this.loadTiledTex('road/curb_stone_diff.jpg', 0.5, true);
      const curbNor = this.loadTiledTex('road/curb_stone_nor.jpg', 0.5, false);
      const curbArm = this.loadTiledTex('road/curb_stone_arm.jpg', 0.5, false);

      const meshes: THREE.Mesh[] = [];
      gltf.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh) meshes.push(obj);
      });
      if (meshes.length === 0) return false;

      for (const mesh of meshes) {
        mesh.removeFromParent();
        const hint = `${mesh.name} ${(Array.isArray(mesh.material) ? mesh.material[0]?.name : mesh.material?.name) ?? ''}`.toLowerCase();
        mesh.receiveShadow = true;
        mesh.castShadow = false;

        if (hint.includes('campus_ground_transition') || hint.includes('ground_transition')) {
          mesh.material = new THREE.MeshStandardMaterial({
            color: 0x9bb87c,
            map: grassSet.map,
            normalMap: grassSet.normalMap,
            normalScale: new THREE.Vector2(0.32, 0.32),
            roughness: 0.96,
            metalness: 0.0,
            envMapIntensity: 0.22,
          });
          this.infillGroup.add(mesh);
          this.stats.hasCampusInfill = true;
        } else if (hint.includes('road_paving_plaza') || hint.includes('paving_plaza')) {
          mesh.material = new THREE.MeshStandardMaterial({
            color: 0xd9d2c7,
            map: plazaSet.map,
            normalMap: plazaSet.normalMap,
            normalScale: new THREE.Vector2(0.4, 0.4),
            roughness: 0.92,
            metalness: 0.0,
            envMapIntensity: 0.28,
          });
          this.roadGroup.add(mesh);
        } else if (hint.includes('road_asphalt')) {
          mesh.material = new THREE.MeshStandardMaterial({
            color: 0x5c636d,
            map: asphaltSet.map,
            normalMap: asphaltSet.normalMap,
            normalScale: new THREE.Vector2(0.45, 0.45),
            roughness: 0.94,
            metalness: 0.0,
            envMapIntensity: 0.22,
          });
          this.roadGroup.add(mesh);
        } else if (hint.includes('road_sidewalk')) {
          mesh.material = new THREE.MeshStandardMaterial({
            color: 0xded6ca,
            map: swDiff,
            normalMap: swNor,
            aoMap: swArm,
            roughnessMap: swArm,
            normalScale: new THREE.Vector2(0.45, 0.45),
            roughness: 0.9,
            metalness: 0.0,
            envMapIntensity: 0.28,
          });
          this.roadGroup.add(mesh);
        } else if (hint.includes('road_curb')) {
          mesh.material = new THREE.MeshStandardMaterial({
            color: 0xcfd4da,
            map: curbDiff,
            normalMap: curbNor,
            aoMap: curbArm,
            roughnessMap: curbArm,
            normalScale: new THREE.Vector2(0.35, 0.35),
            roughness: 0.86,
            metalness: 0.0,
            envMapIntensity: 0.32,
          });
          this.roadGroup.add(mesh);
        } else if (hint.includes('road_marking_yellow')) {
          mesh.material = new THREE.MeshStandardMaterial({
            color: 0xe6b635,
            roughness: 0.72,
            metalness: 0.0,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
          });
          this.roadGroup.add(mesh);
        } else if (hint.includes('road_marking_white') || hint.includes('marking') || hint.includes('crosswalk')) {
          mesh.material = new THREE.MeshStandardMaterial({
            color: 0xf1f3f5,
            roughness: 0.72,
            metalness: 0.0,
            polygonOffset: true,
            polygonOffsetFactor: -1,
            polygonOffsetUnits: -1,
          });
          this.roadGroup.add(mesh);
        } else {
          this.roadGroup.add(mesh);
        }
      }
      return true;
    } catch {
      return false;
    }
  }

  public getStats(): RoadDetailStats {
    return { ...this.stats };
  }

  public setRoadsVisible(visible: boolean): void {
    this.roadGroup.visible = visible;
  }

  public setInfillVisible(visible: boolean): void {
    this.infillGroup.visible = visible;
  }

  public clear(): void {
    for (const grp of [this.roadGroup, this.infillGroup]) {
      while (grp.children.length > 0) {
        const child = grp.children[0];
        grp.remove(child);
        if (child instanceof THREE.Mesh) {
          child.geometry.dispose();
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          for (const m of mats) m.dispose();
        }
      }
    }
    this.stats = {
      motorRoads: 0,
      footways: 0,
      intersections: 0,
      crosswalks: 0,
      curbSegments: 0,
      sidewalkSegments: 0,
      markingSegments: 0,
      hasCampusInfill: false,
    };
  }

  public buildFromSceneData(sceneData: CampusSceneData | null | undefined): void {
    this.clear();
    if (!sceneData) return;

    // 1. 校园边界内连续草地基底（彻底消除道路周围与湖岸的不自然白色空洞）
    if (sceneData.campus_boundary?.polygon && sceneData.campus_boundary.polygon.length >= 3) {
      const infillMesh = this.buildCampusInfillMesh(sceneData.campus_boundary.polygon);
      if (infillMesh) {
        this.infillGroup.add(infillMesh);
        this.stats.hasCampusInfill = true;
      }
    }

    const roads = sceneData.roads ?? [];
    if (roads.length === 0) return;

    const defaultWidths = sceneData.defaults?.road_width ?? DEFAULT_WIDTHS;
    const getWidth = (r: RoadFeature): number => {
      if (typeof r.width === 'number' && r.width > 0) return r.width;
      return defaultWidths[r.type] ?? DEFAULT_WIDTHS[r.type] ?? DEFAULT_WIDTHS.default;
    };

    // 2. 统计道路交叉口节点（用于路口退让路缘石/人行道 + 自动生成斑马线）
    const nodeMap = new Map<string, { x: number; y: number; motorCount: number; maxWidth: number; roadIds: Set<string> }>();
    const keyOf = (x: number, y: number): string => `${Math.round(x * 0.5)}_${Math.round(y * 0.5)}`;

    const motorRoads: Array<{ road: RoadFeature; width: number }> = [];
    const footways: Array<{ road: RoadFeature; width: number }> = [];

    for (const r of roads) {
      if (!r.line || r.line.length < 2) continue;
      const w = getWidth(r);
      if (MOTOR_TYPES.has(r.type)) {
        motorRoads.push({ road: r, width: w });
        for (const [x, y] of r.line) {
          const k = keyOf(x, y);
          let entry = nodeMap.get(k);
          if (!entry) {
            entry = { x, y, motorCount: 0, maxWidth: w, roadIds: new Set() };
            nodeMap.set(k, entry);
          }
          if (!entry.roadIds.has(r.id)) {
            entry.roadIds.add(r.id);
            entry.motorCount += 1;
          }
          if (w > entry.maxWidth) entry.maxWidth = w;
        }
      } else if (FOOTWAY_TYPES.has(r.type)) {
        footways.push({ road: r, width: w });
      }
    }

    const intersections: Array<{ x: number; y: number; radius: number }> = [];
    for (const entry of nodeMap.values()) {
      if (entry.motorCount >= 2) {
        intersections.push({ x: entry.x, y: entry.y, radius: Math.max(4.5, entry.maxWidth * 0.68) });
      }
    }

    const nearIntersection = (x: number, y: number, extra = 0): number => {
      let best = 0;
      for (const inter of intersections) {
        const d = Math.hypot(x - inter.x, y - inter.y);
        if (d < inter.radius + extra) {
          best = Math.max(best, inter.radius + extra - d);
        }
      }
      return best;
    };

    const curbGeos: THREE.BufferGeometry[] = [];
    const sidewalkGeos: THREE.BufferGeometry[] = [];
    const footwayPaverGeos: THREE.BufferGeometry[] = [];
    const whiteMarkingGeos: THREE.BufferGeometry[] = [];
    const yellowMarkingGeos: THREE.BufferGeometry[] = [];

    let crosswalkCount = 0;
    const placedCrosswalks = new Set<string>();

    // 3. 机动车道精细化：路缘石、人行道地砖、车行道标线、路口斑马线
    for (const { road, width } of motorRoads) {
      const pts = road.line;
      const halfW = width * 0.5;
      const isMajor = road.type === 'primary' || road.type === 'secondary' || road.type === 'tertiary' || width >= 8.0;
      const isService = road.type === 'service';
      const sidewalkWidth = isMajor ? 2.4 : isService ? 1.3 : 1.9;
      const curbWidth = 0.18;
      const curbHeight = 0.14;
      const sidewalkTopY = 0.135;

      for (let i = 0; i < pts.length - 1; i++) {
        const [x1, y1] = pts[i];
        const [x2, y2] = pts[i + 1];
        const dx = x2 - x1;
        const dy = y2 - y1;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 1.2) continue;

        const ux = dx / segLen;
        const uy = dy / segLen;
        // ENU 左法向量 (-uy, ux)
        const nx = -uy;
        const ny = ux;

        // 路口端点退让，避免路缘石与人行道伸进交叉车道
        const trimStart = nearIntersection(x1, y1, 0.8) > 0 ? Math.min(segLen * 0.42, halfW + 1.8) : 0;
        const trimEnd = nearIntersection(x2, y2, 0.8) > 0 ? Math.min(segLen * 0.42, halfW + 1.8) : 0;
        const effLen = segLen - trimStart - trimEnd;

        if (effLen > 1.2) {
          const sx = x1 + ux * trimStart;
          const sy = y1 + uy * trimStart;
          const ex = x1 + ux * (segLen - trimEnd);
          const ey = y1 + uy * (segLen - trimEnd);

          // 两侧 3D 路缘石 + 人行道地砖带
          for (const side of [-1, 1]) {
            const curbOff = halfW + curbWidth * 0.5;
            curbGeos.push(
              makeBoxStrip(
                sx + nx * curbOff * side,
                sy + ny * curbOff * side,
                ex + nx * curbOff * side,
                ey + ny * curbOff * side,
                curbWidth,
                0.04,
                0.04 + curbHeight,
              ),
            );

            const swOff = halfW + curbWidth + sidewalkWidth * 0.5;
            sidewalkGeos.push(
              makeBoxStrip(
                sx + nx * swOff * side,
                sy + ny * swOff * side,
                ex + nx * swOff * side,
                ey + ny * swOff * side,
                sidewalkWidth,
                0.03,
                sidewalkTopY,
              ),
            );
          }

          // 白色边线（机动车道两侧）
          if (!isService && width >= 5.5) {
            const edgeOff = Math.max(1.5, halfW - 0.24);
            for (const side of [-1, 1]) {
              whiteMarkingGeos.push(
                makeFlatStrip(
                  sx + nx * edgeOff * side,
                  sy + ny * edgeOff * side,
                  ex + nx * edgeOff * side,
                  ey + ny * edgeOff * side,
                  0.13,
                  0.082,
                ),
              );
            }
          }

          // 中心标线：主干道双黄实线 / 次干道白色虚线
          if (isMajor && width >= 8.0) {
            for (const s of [-0.14, 0.14]) {
              yellowMarkingGeos.push(
                makeFlatStrip(
                  sx + nx * s,
                  sy + ny * s,
                  ex + nx * s,
                  ey + ny * s,
                  0.12,
                  0.084,
                ),
              );
            }
          } else if (!isService && width >= 5.5) {
            const dashLen = 3.6;
            const gapLen = 3.6;
            let d = 0.8;
            while (d + 1.0 < effLen) {
              const dEnd = Math.min(effLen - 0.4, d + dashLen);
              whiteMarkingGeos.push(
                makeFlatStrip(
                  sx + ux * d,
                  sy + uy * d,
                  sx + ux * dEnd,
                  sy + uy * dEnd,
                  0.14,
                  0.084,
                ),
              );
              d += dashLen + gapLen;
            }
          }
        }

        // 路口斑马线（在距交叉口中心一定退让距离处自动生成）
        if (!isService && width >= 6.0 && segLen >= halfW + 7.0) {
          const checkEndpoints: Array<{ atStart: boolean; px: number; py: number; dirX: number; dirY: number }> = [
            { atStart: true, px: x1, py: y1, dirX: ux, dirY: uy },
            { atStart: false, px: x2, py: y2, dirX: -ux, dirY: -uy },
          ];
          for (const ep of checkEndpoints) {
            if (nearIntersection(ep.px, ep.py, 0.5) <= 0) continue;
            const cwDist = halfW + 2.8;
            const cx = ep.px + ep.dirX * cwDist;
            const cy = ep.py + ep.dirY * cwDist;
            const cwKey = `${Math.round(cx * 0.25)}_${Math.round(cy * 0.25)}`;
            if (placedCrosswalks.has(cwKey)) continue;
            placedCrosswalks.add(cwKey);

            // 沿车道宽度横向排布白色斑马线条
            const stripeLen = 2.8;
            const stripeW = 0.42;
            const stripeStep = 0.86;
            const span = Math.max(2.0, width - 1.2);
            const count = Math.max(3, Math.floor(span / stripeStep));
            const startLat = -((count - 1) * stripeStep) * 0.5;
            for (let k = 0; k < count; k++) {
              const lat = startLat + k * stripeStep;
              const bx = cx + nx * lat;
              const by = cy + ny * lat;
              whiteMarkingGeos.push(
                makeFlatStrip(
                  bx - ep.dirX * (stripeLen * 0.5),
                  by - ep.dirY * (stripeLen * 0.5),
                  bx + ep.dirX * (stripeLen * 0.5),
                  by + ep.dirY * (stripeLen * 0.5),
                  stripeW,
                  0.086,
                ),
              );
            }
            // 停车线
            const stopDist = cwDist + stripeLen * 0.5 + 1.0;
            const stx = ep.px + ep.dirX * stopDist;
            const sty = ep.py + ep.dirY * stopDist;
            whiteMarkingGeos.push(
              makeFlatStrip(
                stx - nx * (halfW - 0.35),
                sty - ny * (halfW - 0.35),
                stx + nx * (halfW - 0.35),
                sty + ny * (halfW - 0.35),
                0.28,
                0.086,
              ),
            );
            crosswalkCount += 1;
          }
        }
      }
    }

    // 4. 校园人行步道与滨湖步道地砖铺装强化（带两侧细石镶边）
    for (const { road, width } of footways) {
      const pts = road.line;
      const effW = Math.max(2.0, Math.min(4.2, width));
      const halfW = effW * 0.5;
      for (let i = 0; i < pts.length - 1; i++) {
        const [x1, y1] = pts[i];
        const [x2, y2] = pts[i + 1];
        const dx = x2 - x1;
        const dy = y2 - y1;
        const segLen = Math.hypot(dx, dy);
        if (segLen < 0.8) continue;
        const nx = -dy / segLen;
        const ny = dx / segLen;
        footwayPaverGeos.push(makeBoxStrip(x1, y1, x2, y2, effW, 0.03, 0.095));
        for (const side of [-1, 1]) {
          const edgeOff = halfW + 0.07;
          curbGeos.push(
            makeBoxStrip(
              x1 + nx * edgeOff * side,
              y1 + ny * edgeOff * side,
              x2 + nx * edgeOff * side,
              y2 + ny * edgeOff * side,
              0.14,
              0.03,
              0.115,
            ),
          );
        }
      }
    }

    // 5. 合并同类几何为极少 Draw Calls 的静态 Mesh
    const pavingSet = pbrTextureLibrary.getSet('plaza_stone_paving');

    if (curbGeos.length > 0) {
      const merged = mergeSafe(curbGeos);
      if (merged) {
        ensureMetricUVs(merged);
        const mat = new THREE.MeshStandardMaterial({
          color: 0xcfd4da,
          map: this.loadTiledTex('road/curb_stone_diff.jpg', 0.5, true),
          normalMap: this.loadTiledTex('road/curb_stone_nor.jpg', 0.5, false),
          normalScale: new THREE.Vector2(0.35, 0.35),
          roughness: 0.86,
          metalness: 0.0,
          envMapIntensity: 0.32,
        });
        const mesh = new THREE.Mesh(merged, mat);
        mesh.name = '__road_curbs__';
        mesh.receiveShadow = true;
        mesh.castShadow = false;
        this.roadGroup.add(mesh);
      }
    }

    if (sidewalkGeos.length > 0) {
      const merged = mergeSafe(sidewalkGeos);
      if (merged) {
        ensureMetricUVs(merged);
        const mat = new THREE.MeshStandardMaterial({
          color: 0xded6ca,
          map: this.loadTiledTex('road/sidewalk_paver_diff.jpg', 0.55, true),
          normalMap: this.loadTiledTex('road/sidewalk_paver_nor.jpg', 0.55, false),
          normalScale: new THREE.Vector2(0.48, 0.48),
          roughness: 0.9,
          metalness: 0.0,
          envMapIntensity: 0.28,
        });
        const mesh = new THREE.Mesh(merged, mat);
        mesh.name = '__road_sidewalks__';
        mesh.receiveShadow = true;
        this.roadGroup.add(mesh);
      }
    }

    if (footwayPaverGeos.length > 0) {
      const merged = mergeSafe(footwayPaverGeos);
      if (merged) {
        ensureMetricUVs(merged);
        const mat = new THREE.MeshStandardMaterial({
          color: 0xd6c6b5,
          map: pavingSet.map,
          normalMap: pavingSet.normalMap,
          normalScale: new THREE.Vector2(0.48, 0.48),
          roughness: 0.91,
          metalness: 0.0,
          envMapIntensity: 0.28,
        });
        const mesh = new THREE.Mesh(merged, mat);
        mesh.name = '__road_footway_pavers__';
        mesh.receiveShadow = true;
        this.roadGroup.add(mesh);
      }
    }

    if (whiteMarkingGeos.length > 0) {
      const merged = mergeSafe(whiteMarkingGeos);
      if (merged) {
        const mat = new THREE.MeshStandardMaterial({
          color: 0xf1f3f5,
          roughness: 0.72,
          metalness: 0.0,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        });
        const mesh = new THREE.Mesh(merged, mat);
        mesh.name = '__road_markings_white__';
        mesh.receiveShadow = true;
        this.roadGroup.add(mesh);
      }
    }

    if (yellowMarkingGeos.length > 0) {
      const merged = mergeSafe(yellowMarkingGeos);
      if (merged) {
        const mat = new THREE.MeshStandardMaterial({
          color: 0xe6b635,
          roughness: 0.72,
          metalness: 0.0,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        });
        const mesh = new THREE.Mesh(merged, mat);
        mesh.name = '__road_markings_yellow__';
        mesh.receiveShadow = true;
        this.roadGroup.add(mesh);
      }
    }

    this.stats = {
      motorRoads: motorRoads.length,
      footways: footways.length,
      intersections: intersections.length,
      crosswalks: crosswalkCount,
      curbSegments: curbGeos.length,
      sidewalkSegments: sidewalkGeos.length + footwayPaverGeos.length,
      markingSegments: whiteMarkingGeos.length + yellowMarkingGeos.length,
      hasCampusInfill: this.stats.hasCampusInfill,
    };
  }

  private buildCampusInfillMesh(polygon: Point2D[]): THREE.Mesh | null {
    const shape = new THREE.Shape();
    polygon.forEach(([x, y], idx) => {
      if (idx === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    });
    shape.closePath();

    const geo = new THREE.ShapeGeometry(shape);
    // ENU (x, y, 0) -> glTF Y-up (x, 0, -y)
    geo.rotateX(-Math.PI / 2);
    geo.deleteAttribute('uv');
    ensureMetricUVs(geo);

    const grass = pbrTextureLibrary.getSet('campus_lawn_grass');
    const mat = new THREE.MeshStandardMaterial({
      color: 0x9bb87c,
      map: grass.map,
      normalMap: grass.normalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.22,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = -0.025;
    mesh.receiveShadow = true;
    mesh.name = '__campus_turf_infill__';
    return mesh;
  }
}

/** 构造 ENU 线段对应的贴地矩形片（Three.js Y-up，朝上） */
function makeFlatStrip(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  width: number,
  yHeight: number,
): THREE.BufferGeometry {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  const hw = width * 0.5;
  const nx = (-dy / len) * hw;
  const ny = (dx / len) * hw;

  // ENU (x, y) -> Three.js (x, yHeight, -y)
  const positions = new Float32Array([
    x1 - nx, yHeight, -(y1 - ny),
    x2 - nx, yHeight, -(y2 - ny),
    x2 + nx, yHeight, -(y2 + ny),
    x1 - nx, yHeight, -(y1 - ny),
    x2 + nx, yHeight, -(y2 + ny),
    x1 + nx, yHeight, -(y1 + ny),
  ]);
  const normals = new Float32Array([
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
    0, 1, 0,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return geo;
}

/** 构造 ENU 线段对应的 3D 立体条带（顶面 + 两侧立面，供路缘石与人行道使用） */
function makeBoxStrip(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  width: number,
  yBottom: number,
  yTop: number,
): THREE.BufferGeometry {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len = Math.hypot(dx, dy);
  const hw = width * 0.5;
  const nx = (-dy / len) * hw;
  const ny = (dx / len) * hw;

  // 4 corners in Three.js Y-up
  const ax = x1 - nx, az = -(y1 - ny);
  const bx = x2 - nx, bz = -(y2 - ny);
  const cx = x2 + nx, cz = -(y2 + ny);
  const ex = x1 + nx, ez = -(y1 + ny);

  const positions = new Float32Array([
    // 顶面 (yTop)
    ax, yTop, az,  bx, yTop, bz,  cx, yTop, cz,
    ax, yTop, az,  cx, yTop, cz,  ex, yTop, ez,
    // 左侧立面 (a -> b)
    ax, yBottom, az,  bx, yBottom, bz,  bx, yTop, bz,
    ax, yBottom, az,  bx, yTop, bz,  ax, yTop, az,
    // 右侧立面 (c -> e)
    cx, yBottom, cz,  ex, yBottom, ez,  ex, yTop, ez,
    cx, yBottom, cz,  ex, yTop, ez,  cx, yTop, cz,
  ]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  return geo;
}

function mergeSafe(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  const valid = geos.filter((g) => g.getAttribute('position')?.count > 0);
  if (valid.length === 0) return null;
  const merged = mergeGeometries(valid, false);
  for (const g of geos) g.dispose();
  return merged;
}
