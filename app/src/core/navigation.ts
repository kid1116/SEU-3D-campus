import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { CampusSceneData, Point2D, RoutingGraph } from '../types/scene';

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

interface GraphEdge {
  to: string;
  dist: number;
  roadName: string;
  coords: Point2D[]; // 从当前节点到 to 的有序 ENU 折线
}

interface GraphNode {
  key: string;
  x: number;
  y: number;
  edges: GraphEdge[];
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

    // 1. 优先使用 v0.3 预构建拓扑路网 routing_graph（已含 shapely 路口打断与全连通保障），否则回退到 raw roads
    if (data.routing_graph && data.routing_graph.nodes?.length && data.routing_graph.edges?.length) {
      this.loadFromRoutingGraph(data.routing_graph);
    } else {
      this.buildFromRawRoads(data);
    }

    // 2. 提取最大连通分量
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
        category: (lm.category === 'metro' || lm.category === 'subway' || lm.category === 'transit' || name.includes('地铁') || name.includes('号线')) ? '地铁' : '地标',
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
      const h =
        b.height ??
        (b.levels ? b.levels * (data.defaults?.level_height ?? 3.2) : data.defaults?.building_height ?? 12);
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

  private loadFromRoutingGraph(rg: RoutingGraph): void {
    for (const n of rg.nodes) {
      this.nodes.set(n.id, { key: n.id, x: n.pos[0], y: n.pos[1], edges: [] });
    }
    for (const e of rg.edges) {
      const u = this.nodes.get(e.from);
      const v = this.nodes.get(e.to);
      if (!u || !v) continue;
      const roadName = (e.name || '').trim();
      const forwardCoords: Point2D[] =
        e.coords && e.coords.length >= 2 ? e.coords : [[u.x, u.y], [v.x, v.y]];
      const dist = typeof e.length === 'number' && e.length > 0 ? e.length : Math.hypot(v.x - u.x, v.y - u.y);

      u.edges.push({ to: v.key, dist, roadName, coords: forwardCoords });
      if (e.bidirectional !== false) {
        v.edges.push({
          to: u.key,
          dist,
          roadName,
          coords: [...forwardCoords].reverse(),
        });
      }
    }
  }

  private buildFromRawRoads(data: CampusSceneData): void {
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
            this.nodes.get(prevKey)!.edges.push({ to: key, dist, roadName, coords: [[px, py], [x, y]] });
            this.nodes.get(key)!.edges.push({ to: prevKey, dist, roadName, coords: [[x, y], [px, py]] });
          }
        }
      }
    }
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
      throw new Error('当前场景缺少路网数据（routing_graph / roads），暂无法规划路径。');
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

    const edgePath = this.runAStar(startNode.key, endNode.key);
    if (!edgePath) {
      throw new Error('未能在校园路网中找到连通路径。');
    }

    let roadDist = 0;
    const roadNames: string[] = [];
    const routeY = 1.8;
    const roadPointsYUp: THREE.Vector3[] = [];

    if (edgePath.length === 0) {
      roadPointsYUp.push(new THREE.Vector3(startNode.x, routeY, -startNode.y));
    } else {
      for (const edge of edgePath) {
        roadDist += edge.dist;
        if (edge.roadName && roadNames[roadNames.length - 1] !== edge.roadName) {
          roadNames.push(edge.roadName);
        }
        for (const [cx, cy] of edge.coords) {
          const pt = new THREE.Vector3(cx, routeY, -cy);
          if (roadPointsYUp.length === 0 || roadPointsYUp[roadPointsYUp.length - 1].distanceTo(pt) > 0.2) {
            roadPointsYUp.push(pt);
          }
        }
      }
    }

    const startAccess = Math.hypot(start.enu[0] - startNode.x, start.enu[1] - startNode.y);
    const endAccess = Math.hypot(end.enu[0] - endNode.x, end.enu[1] - endNode.y);
    const totalDistanceM = Math.round(roadDist + startAccess + endAccess);
    const walkMinutes = Math.max(1, Math.round(totalDistanceM / 80));
    const bikeMinutes = Math.max(1, Math.round(totalDistanceM / 250));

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

  private runAStar(startKey: string, goalKey: string): GraphEdge[] | null {
    if (startKey === goalKey) return [];

    const goal = this.nodes.get(goalKey)!;
    const open = new Set<string>([startKey]);
    const cameFrom = new Map<string, { prev: string; edge: GraphEdge }>();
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
        const edges: GraphEdge[] = [];
        let cur = current;
        while (cameFrom.has(cur)) {
          const step = cameFrom.get(cur)!;
          edges.push(step.edge);
          cur = step.prev;
        }
        edges.reverse();
        return edges;
      }

      open.delete(current);
      const curNode = this.nodes.get(current);
      if (!curNode) continue;

      const curG = gScore.get(current) ?? Infinity;
      for (const edge of curNode.edges) {
        const tentativeG = curG + edge.dist;
        if (tentativeG < (gScore.get(edge.to) ?? Infinity)) {
          cameFrom.set(edge.to, { prev: current, edge });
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

    if (roadPts.length >= 2) {
      const curve = new THREE.CatmullRomCurve3(roadPts, false, 'centripetal', 0.15);
      const tubularSegments = Math.min(Math.max(roadPts.length * 3, 32), 800);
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

    const drawConnector = (from: THREE.Vector3, to: THREE.Vector3, color: number): void => {
      if (from.distanceTo(to) < 1) return;
      const geo = new THREE.BufferGeometry().setFromPoints([from, to]);
      const mat = new THREE.LineDashedMaterial({ color, dashSize: 4, gapSize: 3 });
      const line = new THREE.Line(geo, mat);
      line.computeLineDistances();
      this.routeGroup.add(line);
    };
    if (roadPts.length > 0) {
      drawConnector(startPt, roadPts[0], 0x22c55e);
      drawConnector(endPt, roadPts[roadPts.length - 1], 0xef4444);
    }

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
