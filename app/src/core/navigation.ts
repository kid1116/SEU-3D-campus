import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { CampusSceneData, Point2D } from '../types/scene';

export interface NavPlaceOption {
  id: string;
  name: string;
  category: string;
  enu: [number, number, number]; // [x, y, z] ENU Z-up
}

export interface RouteResult {
  start: NavPlaceOption;
  end: NavPlaceOption;
  totalDistanceM: number;
  walkMinutes: number;
  bikeMinutes: number;
  roadNames: string[];
  pointsYUp: THREE.Vector3[];
}

interface GraphNode {
  key: string;
  x: number;
  y: number;
  edges: Array<{ to: string; dist: number; roadName: string }>;
}

function snapKey(x: number, y: number, grid = 1.0): string {
  return `${Math.round(x / grid)},${Math.round(y / grid)}`;
}

function polygonCenter(poly: Point2D[]): [number, number] {
  let sx = 0;
  let sy = 0;
  for (const [x, y] of poly) {
    sx += x;
    sy += y;
  }
  return [sx / poly.length, sy / poly.length];
}

export class CampusNavigationManager {
  public readonly routeGroup: THREE.Group;
  private nodes = new Map<string, GraphNode>();
  private mainComponentKeys: string[] = [];
  private places: NavPlaceOption[] = [];
  private routeLabels: CSS2DObject[] = [];

  constructor(parentScene: THREE.Scene) {
    this.routeGroup = new THREE.Group();
    this.routeGroup.name = '__navigation_route__';
    parentScene.add(this.routeGroup);
  }

  public loadFromSceneData(data: CampusSceneData | null): NavPlaceOption[] {
    this.clearRoute();
    this.nodes.clear();
    this.mainComponentKeys = [];
    this.places = [];

    if (!data) return [];

    // 1. 构建校园路网无向加权图（ENU 平面，1m 端点吸附）
    for (const road of data.roads ?? []) {
      const line = road.line;
      if (!line || line.length < 2) continue;
      const roadName = (road.name || '').trim();

      for (let i = 0; i < line.length; i += 1) {
        const [x, y] = line[i];
        const key = snapKey(x, y, 1.0);
        if (!this.nodes.has(key)) {
          this.nodes.set(key, { key, x, y, edges: [] });
        }
        if (i > 0) {
          const [px, py] = line[i - 1];
          const prevKey = snapKey(px, py, 1.0);
          if (prevKey !== key) {
            const dist = Math.hypot(x - px, y - py);
            this.nodes.get(prevKey)!.edges.push({ to: key, dist, roadName });
            this.nodes.get(key)!.edges.push({ to: prevKey, dist, roadName });
          }
        }
      }
    }

    // 2. 提取最大连通分量，确保校园内任意起终点均可找到连通道路路径
    const visited = new Set<string>();
    let bestComp: string[] = [];
    for (const key of this.nodes.keys()) {
      if (visited.has(key)) continue;
      const comp: string[] = [];
      const queue: string[] = [key];
      visited.add(key);
      for (let head = 0; head < queue.length; head += 1) {
        const cur = queue[head];
        comp.push(cur);
        const node = this.nodes.get(cur);
        if (!node) continue;
        for (const e of node.edges) {
          if (!visited.has(e.to)) {
            visited.add(e.to);
            queue.push(e.to);
          }
        }
      }
      if (comp.length > bestComp.length) {
        bestComp = comp;
      }
    }
    this.mainComponentKeys = bestComp;

    // 3. 汇总可检索的起终点（地标 + 校门 + 命名建筑，按名称去重）
    const byName = new Map<string, NavPlaceOption>();

    for (const lm of data.landmarks ?? []) {
      const name = lm.name.trim();
      if (!name || byName.has(name)) continue;
      byName.set(name, {
        id: lm.id,
        name,
        category: '地标',
        enu: [lm.position[0], lm.position[1], lm.position[2] ?? 0],
      });
    }

    for (const gate of data.campus_boundary?.gates ?? []) {
      const name = gate.name.trim();
      if (!name || byName.has(name)) continue;
      byName.set(name, {
        id: gate.id,
        name,
        category: '校门',
        enu: [gate.position[0], gate.position[1], gate.position[2] ?? 0],
      });
    }

    for (const b of data.buildings ?? []) {
      const name = (b.name || '').trim();
      if (!name || byName.has(name) || !b.polygon?.length) continue;
      const [cx, cy] = polygonCenter(b.polygon);
      const h = b.height ?? (b.levels ? b.levels * (data.defaults?.level_height ?? 3.2) : data.defaults?.building_height ?? 12);
      byName.set(name, {
        id: b.id,
        name,
        category: '建筑',
        enu: [cx, cy, h],
      });
    }

    this.places = Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    return this.places;
  }

  public getPlaces(): NavPlaceOption[] {
    return this.places;
  }

  public findPlace(query: string): NavPlaceOption | null {
    const q = query.trim();
    if (!q) return null;
    const exact = this.places.find((p) => p.name === q || p.id === q);
    if (exact) return exact;
    const lower = q.toLowerCase();
    return this.places.find((p) => p.name.toLowerCase().includes(lower)) ?? null;
  }

  public planRoute(startQuery: string, endQuery: string): RouteResult {
    if (this.mainComponentKeys.length === 0) {
      throw new Error('当前场景缺少路网数据（campus_scene.json 的 roads 字段），暂无法规划路径。');
    }

    const start = this.findPlace(startQuery);
    if (!start) {
      throw new Error(`未找到起点「${startQuery}」，请从候选地标/建筑中选择。`);
    }
    const end = this.findPlace(endQuery);
    if (!end) {
      throw new Error(`未找到终点「${endQuery}」，请从候选地标/建筑中选择。`);
    }
    if (start.name === end.name) {
      throw new Error('起点与终点相同，请选择不同的目的地。');
    }

    const startNode = this.findNearestMainNode(start.enu[0], start.enu[1]);
    const endNode = this.findNearestMainNode(end.enu[0], end.enu[1]);

    const pathKeys = this.runAStar(startNode.key, endNode.key);
    if (!pathKeys || pathKeys.length === 0) {
      throw new Error('未能在校园路网中找到连通路径。');
    }

    // 汇总路径距离与途经道路名
    let roadDist = 0;
    const roadNames: string[] = [];
    for (let i = 0; i < pathKeys.length - 1; i += 1) {
      const u = this.nodes.get(pathKeys[i])!;
      const vKey = pathKeys[i + 1];
      const edge = u.edges.find((e) => e.to === vKey);
      if (edge) {
        roadDist += edge.dist;
        if (edge.roadName && roadNames[roadNames.length - 1] !== edge.roadName) {
          roadNames.push(edge.roadName);
        }
      }
    }

    const startAccess = Math.hypot(start.enu[0] - startNode.x, start.enu[1] - startNode.y);
    const endAccess = Math.hypot(end.enu[0] - endNode.x, end.enu[1] - endNode.y);
    const totalDistanceM = Math.round(roadDist + startAccess + endAccess);
    const walkMinutes = Math.max(1, Math.round(totalDistanceM / 80));
    const bikeMinutes = Math.max(1, Math.round(totalDistanceM / 250));

    // ENU (x, y) -> Three.js Y-up (x, 1.8, -y)
    const routeY = 1.8;
    const roadPointsYUp = pathKeys.map((k) => {
      const n = this.nodes.get(k)!;
      return new THREE.Vector3(n.x, routeY, -n.y);
    });
    const startPointYUp = new THREE.Vector3(start.enu[0], routeY, -start.enu[1]);
    const endPointYUp = new THREE.Vector3(end.enu[0], routeY, -end.enu[1]);

    this.renderRoute3D(start, end, startPointYUp, endPointYUp, roadPointsYUp);

    return {
      start,
      end,
      totalDistanceM,
      walkMinutes,
      bikeMinutes,
      roadNames,
      pointsYUp: [startPointYUp, ...roadPointsYUp, endPointYUp],
    };
  }

  public clearRoute(): void {
    for (const label of this.routeLabels) {
      label.element.remove();
    }
    this.routeLabels = [];
    this.routeGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) {
          obj.material.forEach((m) => m.dispose());
        } else {
          obj.material.dispose();
        }
      }
    });
    this.routeGroup.clear();
  }

  private findNearestMainNode(x: number, y: number): GraphNode {
    let best = this.nodes.get(this.mainComponentKeys[0])!;
    let bestD2 = Infinity;
    for (const key of this.mainComponentKeys) {
      const n = this.nodes.get(key)!;
      const d2 = (n.x - x) ** 2 + (n.y - y) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = n;
      }
    }
    return best;
  }

  private runAStar(startKey: string, goalKey: string): string[] | null {
    if (startKey === goalKey) return [startKey];

    const goal = this.nodes.get(goalKey)!;
    const open = new Set<string>([startKey]);
    const cameFrom = new Map<string, string>();
    const gScore = new Map<string, number>([[startKey, 0]]);
    const fScore = new Map<string, number>([
      [startKey, Math.hypot(this.nodes.get(startKey)!.x - goal.x, this.nodes.get(startKey)!.y - goal.y)],
    ]);

    while (open.size > 0) {
      let current = '';
      let bestF = Infinity;
      for (const k of open) {
        const f = fScore.get(k) ?? Infinity;
        if (f < bestF) {
          bestF = f;
          current = k;
        }
      }

      if (current === goalKey) {
        const path: string[] = [current];
        while (cameFrom.has(current)) {
          current = cameFrom.get(current)!;
          path.push(current);
        }
        path.reverse();
        return path;
      }

      open.delete(current);
      const curNode = this.nodes.get(current);
      if (!curNode) continue;

      const curG = gScore.get(current) ?? Infinity;
      for (const edge of curNode.edges) {
        const tentativeG = curG + edge.dist;
        if (tentativeG < (gScore.get(edge.to) ?? Infinity)) {
          cameFrom.set(edge.to, current);
          gScore.set(edge.to, tentativeG);
          const nextNode = this.nodes.get(edge.to)!;
          const h = Math.hypot(nextNode.x - goal.x, nextNode.y - goal.y);
          fScore.set(edge.to, tentativeG + h);
          open.add(edge.to);
        }
      }
    }

    return null;
  }

  private renderRoute3D(
    start: NavPlaceOption,
    end: NavPlaceOption,
    startPt: THREE.Vector3,
    endPt: THREE.Vector3,
    roadPts: THREE.Vector3[]
  ): void {
    this.clearRoute();

    // 1. 道路主路径（亮青绿色 3D 管道）
    const dedupPts: THREE.Vector3[] = [];
    for (const p of roadPts) {
      if (dedupPts.length === 0 || dedupPts[dedupPts.length - 1].distanceTo(p) > 0.2) {
        dedupPts.push(p);
      }
    }

    if (dedupPts.length >= 2) {
      const curve = new THREE.CatmullRomCurve3(dedupPts, false, 'centripetal', 0.15);
      const tubularSegments = Math.min(Math.max(dedupPts.length * 4, 32), 600);
      const tubeGeo = new THREE.TubeGeometry(curve, tubularSegments, 1.8, 8, false);
      const tubeMat = new THREE.MeshStandardMaterial({
        color: 0x10b981,
        emissive: 0x059669,
        emissiveIntensity: 0.45,
        roughness: 0.3,
        metalness: 0.1,
      });
      const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
      tubeMesh.name = 'nav_route_tube';
      this.routeGroup.add(tubeMesh);
    }

    // 2. 起终点到最近道路节点的引导虚线
    const drawConnector = (from: THREE.Vector3, to: THREE.Vector3, color: number): void => {
      if (from.distanceTo(to) < 1) return;
      const geo = new THREE.BufferGeometry().setFromPoints([from, to]);
      const mat = new THREE.LineDashedMaterial({ color, dashSize: 4, gapSize: 3 });
      const line = new THREE.Line(geo, mat);
      line.computeLineDistances();
      this.routeGroup.add(line);
    };
    if (dedupPts.length > 0) {
      drawConnector(startPt, dedupPts[0], 0x22c55e);
      drawConnector(endPt, dedupPts[dedupPts.length - 1], 0xef4444);
    }

    // 3. 起终点立柱 + 浮动中文标牌
    const addEndpointMarker = (pt: THREE.Vector3, labelText: string, colorHex: number, cssClass: string): void => {
      const sphere = new THREE.Mesh(
        new THREE.SphereGeometry(4.2, 16, 16),
        new THREE.MeshStandardMaterial({ color: colorHex, emissive: colorHex, emissiveIntensity: 0.35 })
      );
      sphere.position.set(pt.x, 5, pt.z);
      this.routeGroup.add(sphere);

      const el = document.createElement('div');
      el.className = `nav-pin ${cssClass}`;
      el.textContent = labelText;
      const label = new CSS2DObject(el);
      label.position.set(pt.x, 20, pt.z);
      this.routeGroup.add(label);
      this.routeLabels.push(label);
    };

    addEndpointMarker(startPt, `起 · ${start.name}`, 0x22c55e, 'nav-pin-start');
    addEndpointMarker(endPt, `终 · ${end.name}`, 0xef4444, 'nav-pin-end');
  }
}
