import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CampusSceneData } from '../types/scene';
import type { LandmarkItem } from './landmarks';
import type { RouteResult } from './navigation';

export type RoamingMode = 'follow' | 'first-person';

export interface RoamingState {
  hasRoute: boolean;
  playing: boolean;
  progress: number; // 0..1
  traveledM: number;
  totalM: number;
  mode: RoamingMode;
  speed: number;
  aheadLandmark: { id: string; name: string; distanceM: number } | null;
}

interface BuildingCollider {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxY: number;
  ringXZ: Array<[number, number]>;
}

const BASE_SPEED_MPS = 26; // 1x 预览速度（约 26 m/s，1 公里路径约 38 秒流畅走完）
const MIN_EYE_HEIGHT = 2.0;
const MIN_DRONE_HEIGHT = 4.0;
const WALL_CLEARANCE = 1.2;

function pointInRingXZ(x: number, z: number, ring: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const zi = ring[i][1];
    const xj = ring[j][0];
    const zj = ring[j][1];
    const intersect = zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function closestPointOnRingXZ(
  x: number,
  z: number,
  ring: Array<[number, number]>
): { cx: number; cz: number } {
  let bestX = x;
  let bestZ = z;
  let bestDistSq = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[(i + 1) % ring.length];
    const dx = bx - ax;
    const dz = bz - az;
    const lenSq = dx * dx + dz * dz;
    const t = lenSq > 1e-9 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / lenSq)) : 0;
    const px = ax + dx * t;
    const pz = az + dz * t;
    const dSq = (x - px) * (x - px) + (z - pz) * (z - pz);
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      bestX = px;
      bestZ = pz;
    }
  }
  return { cx: bestX, cz: bestZ };
}

export class RouteRoamingController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly markerGroup: THREE.Group;
  private readonly onStateChange: (state: RoamingState) => void;
  private readonly onHighlightLandmark: (landmarkId: string | null) => void;

  private polyline: THREE.Vector3[] = [];
  private cumLengths: number[] = [];
  private totalLengthM = 0;
  private landmarks: LandmarkItem[] = [];
  private colliders: BuildingCollider[] = [];

  private playing = false;
  private progress = 0;
  private mode: RoamingMode = 'follow';
  private speed = 1;
  private lastAheadId: string | null = null;

  private readonly smoothCamPos = new THREE.Vector3();
  private readonly smoothLookAt = new THREE.Vector3();
  private cameraInitialized = false;

  constructor(
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    controls: OrbitControls,
    onStateChange: (state: RoamingState) => void,
    onHighlightLandmark: (landmarkId: string | null) => void
  ) {
    this.camera = camera;
    this.controls = controls;
    this.onStateChange = onStateChange;
    this.onHighlightLandmark = onHighlightLandmark;

    this.markerGroup = new THREE.Group();
    this.markerGroup.name = '__roaming_marker__';
    this.markerGroup.visible = false;

    const body = new THREE.Mesh(
      new THREE.SphereGeometry(2.6, 18, 18),
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0284c7,
        emissiveIntensity: 0.6,
        roughness: 0.2,
      })
    );
    body.position.y = 3.2;

    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(1.8, 5.2, 16),
      new THREE.MeshStandardMaterial({
        color: 0xfef08a,
        emissive: 0xeab308,
        emissiveIntensity: 0.5,
      })
    );
    cone.rotation.x = Math.PI / 2;
    cone.position.set(0, 3.2, 4.4);

    this.markerGroup.add(body, cone);
    scene.add(this.markerGroup);
  }

  public setSceneData(data: CampusSceneData | null): void {
    this.colliders = [];
    if (!data?.buildings) return;
    const defaultHeight = data.defaults?.building_height ?? 12;
    const levelHeight = data.defaults?.level_height ?? 3.5;

    for (const b of data.buildings) {
      if (!b.polygon || b.polygon.length < 3) continue;
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      const ringXZ: Array<[number, number]> = [];
      for (const pt of b.polygon) {
        const x = pt[0];
        const z = -pt[1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
        ringXZ.push([x, z]);
      }
      const h =
        typeof b.height === 'number' && b.height > 0
          ? b.height
          : typeof b.levels === 'number' && b.levels > 0
            ? b.levels * levelHeight
            : defaultHeight;
      const minH = typeof b.min_height === 'number' ? b.min_height : 0;
      this.colliders.push({
        id: b.id,
        minX,
        maxX,
        minZ,
        maxZ,
        maxY: minH + h,
        ringXZ,
      });
    }
  }

  public setRoute(route: RouteResult | null, landmarks: LandmarkItem[]): void {
    this.stop(false);
    this.landmarks = landmarks;

    const rawPts =
      route && route.roadPointsYUp && route.roadPointsYUp.length >= 2
        ? route.roadPointsYUp
        : route?.pointsYUp;

    if (!rawPts || rawPts.length < 2) {
      this.polyline = [];
      this.cumLengths = [];
      this.totalLengthM = 0;
      this.emitState();
      return;
    }

    // 去除相邻重合点，严格沿实际道路折线行进（禁用 Catmull-Rom 弯道外甩）
    const deduped: THREE.Vector3[] = [];
    for (const p of rawPts) {
      const pt = new THREE.Vector3(p.x, Math.max(0, p.y), p.z);
      if (deduped.length === 0 || deduped[deduped.length - 1].distanceTo(pt) > 0.25) {
        deduped.push(pt);
      }
    }
    if (deduped.length < 2) {
      this.polyline = [];
      this.cumLengths = [];
      this.totalLengthM = 0;
      this.emitState();
      return;
    }

    this.polyline = deduped;
    this.cumLengths = [0];
    let acc = 0;
    for (let i = 1; i < deduped.length; i++) {
      acc += deduped[i - 1].distanceTo(deduped[i]);
      this.cumLengths.push(acc);
    }

    this.totalLengthM = Math.max(acc, 1);
    this.progress = 0;
    this.cameraInitialized = false;
    this.emitState();
  }

  public play(): void {
    if (this.polyline.length < 2) return;
    if (this.progress >= 0.999) {
      this.progress = 0;
      this.cameraInitialized = false;
    }
    this.playing = true;
    this.markerGroup.visible = this.mode === 'follow';
    this.applyCameraAt(this.progress, 1);
    this.emitState();
  }

  public pause(): void {
    if (!this.playing) return;
    this.playing = false;
    this.emitState();
  }

  public togglePlay(): void {
    if (this.playing) {
      this.pause();
    } else {
      this.play();
    }
  }

  public stop(emit = true): void {
    this.playing = false;
    this.progress = 0;
    this.cameraInitialized = false;
    this.markerGroup.visible = false;
    if (this.lastAheadId) {
      this.lastAheadId = null;
      this.onHighlightLandmark(null);
    }
    if (emit) this.emitState();
  }

  public setMode(mode: RoamingMode): void {
    this.mode = mode;
    this.cameraInitialized = false;
    this.markerGroup.visible = this.playing && mode === 'follow';
    if (this.polyline.length >= 2 && (this.playing || this.progress > 0)) {
      this.applyCameraAt(this.progress, 1);
    }
    this.emitState();
  }

  public setSpeed(speed: number): void {
    this.speed = Math.max(0.5, Math.min(10, speed));
    this.emitState();
  }

  public seek(progress: number): void {
    if (this.polyline.length < 2) return;
    this.progress = Math.max(0, Math.min(1, progress));
    this.markerGroup.visible = this.mode === 'follow';
    this.applyCameraAt(this.progress, 1);
    this.emitState();
  }

  public getState(): RoamingState {
    const sample = this.polyline.length >= 2 ? this.sampleAtProgress(this.progress) : null;
    const aheadLandmark = sample ? this.findAheadLandmark(sample.pos, sample.tangent) : null;
    return {
      hasRoute: this.polyline.length >= 2,
      playing: this.playing,
      progress: this.progress,
      traveledM: Math.round(this.totalLengthM * this.progress),
      totalM: Math.round(this.totalLengthM),
      mode: this.mode,
      speed: this.speed,
      aheadLandmark,
    };
  }

  public isPlaying(): boolean {
    return this.playing;
  }

  public update(dt: number): void {
    if (!this.playing || this.polyline.length < 2) return;
    const step = (BASE_SPEED_MPS * this.speed * dt) / this.totalLengthM;
    this.progress = Math.min(1, this.progress + step);

    const alpha = 1 - Math.exp(-7.5 * dt);
    this.applyCameraAt(this.progress, alpha);

    if (this.progress >= 1) {
      this.playing = false;
    }
    this.emitState();
  }

  /**
   * 采样当前路径的第一人称/无人机相机轨迹，供自动化测试校验穿楼、穿地与转弯越界
   */
  public sampleTrajectory(
    mode: RoamingMode = 'first-person',
    steps = 120
  ): {
    samples: number;
    buildingCollisions: number;
    groundViolations: number;
    maxLateralDeviationM: number;
  } {
    if (this.polyline.length < 2) {
      return { samples: 0, buildingCollisions: 0, groundViolations: 0, maxLateralDeviationM: 0 };
    }
    let buildingCollisions = 0;
    let groundViolations = 0;
    let maxDev = 0;

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const { pos, tangent } = this.sampleAtProgress(t);
      const camPos = new THREE.Vector3();
      if (mode === 'first-person') {
        camPos.set(pos.x, Math.max(MIN_EYE_HEIGHT, pos.y + MIN_EYE_HEIGHT), pos.z);
        this.resolveBuildingCollision(camPos, true);
        const dev = Math.hypot(camPos.x - pos.x, camPos.z - pos.z);
        if (dev > maxDev) maxDev = dev;
        if (camPos.y < MIN_EYE_HEIGHT - 1e-3) groundViolations += 1;
      } else {
        camPos.set(pos.x - tangent.x * 36, Math.max(MIN_DRONE_HEIGHT, pos.y + 26), pos.z - tangent.z * 36);
        this.resolveBuildingCollision(camPos, false);
        if (camPos.y < MIN_DRONE_HEIGHT - 1e-3) groundViolations += 1;
      }
      if (this.isInsideBuilding(camPos.x, camPos.y, camPos.z)) {
        buildingCollisions += 1;
      }
    }

    return {
      samples: steps + 1,
      buildingCollisions,
      groundViolations,
      maxLateralDeviationM: Number(maxDev.toFixed(3)),
    };
  }

  private sampleAtProgress(t: number): { pos: THREE.Vector3; tangent: THREE.Vector3 } {
    const dist = Math.max(0, Math.min(1, t)) * this.totalLengthM;
    let segIdx = this.cumLengths.length - 2;
    for (let i = 0; i < this.cumLengths.length - 1; i++) {
      if (dist <= this.cumLengths[i + 1] + 1e-6) {
        segIdx = i;
        break;
      }
    }
    const segStart = this.cumLengths[segIdx];
    const segEnd = this.cumLengths[segIdx + 1];
    const segLen = Math.max(1e-6, segEnd - segStart);
    const localT = Math.max(0, Math.min(1, (dist - segStart) / segLen));

    const a = this.polyline[segIdx];
    const b = this.polyline[segIdx + 1];
    const pos = new THREE.Vector3().lerpVectors(a, b, localT);
    const tangent = new THREE.Vector3().subVectors(b, a).setY(0);
    if (tangent.lengthSq() < 1e-6) {
      tangent.set(0, 0, -1);
    } else {
      tangent.normalize();
    }
    return { pos, tangent };
  }

  private isInsideBuilding(x: number, y: number, z: number): boolean {
    for (const c of this.colliders) {
      if (y > c.maxY) continue;
      if (x < c.minX || x > c.maxX || z < c.minZ || z > c.maxZ) continue;
      if (pointInRingXZ(x, z, c.ringXZ)) return true;
    }
    return false;
  }

  private resolveBuildingCollision(pos: THREE.Vector3, isFirstPerson: boolean): void {
    for (const c of this.colliders) {
      if (pos.x < c.minX - WALL_CLEARANCE || pos.x > c.maxX + WALL_CLEARANCE) continue;
      if (pos.z < c.minZ - WALL_CLEARANCE || pos.z > c.maxZ + WALL_CLEARANCE) continue;
      if (pos.y > c.maxY + 0.5) continue;

      if (pointInRingXZ(pos.x, pos.z, c.ringXZ)) {
        if (isFirstPerson) {
          const { cx, cz } = closestPointOnRingXZ(pos.x, pos.z, c.ringXZ);
          let nx = cx - pos.x;
          let nz = cz - pos.z;
          const len = Math.hypot(nx, nz);
          if (len > 1e-4) {
            nx /= len;
            nz /= len;
            pos.x = cx + nx * WALL_CLEARANCE;
            pos.z = cz + nz * WALL_CLEARANCE;
          } else {
            pos.y = Math.max(pos.y, c.maxY + 2.0);
          }
        } else {
          pos.y = Math.max(pos.y, c.maxY + 6.0);
        }
      }
    }
  }

  private applyCameraAt(t: number, smoothAlpha: number): void {
    if (this.polyline.length < 2) return;
    const { pos, tangent } = this.sampleAtProgress(t);
    const lookT = Math.min(1, t + Math.min(0.08, 16 / Math.max(this.totalLengthM, 1)));
    const aheadSample = this.sampleAtProgress(lookT);

    // 更新移动光球位置与朝向
    this.markerGroup.position.set(pos.x, Math.max(0.2, pos.y), pos.z);
    this.markerGroup.lookAt(pos.x + tangent.x * 10, Math.max(0.2, pos.y), pos.z + tangent.z * 10);

    const desiredCamPos = new THREE.Vector3();
    const desiredLookAt = new THREE.Vector3();

    if (this.mode === 'first-person') {
      // 第一人称严格贴合道路中心线，禁用跨弯道位置 lerp 以防止转弯切角穿墙/穿楼
      desiredCamPos.set(pos.x, Math.max(MIN_EYE_HEIGHT, pos.y + MIN_EYE_HEIGHT), pos.z);
      this.resolveBuildingCollision(desiredCamPos, true);
      desiredLookAt.set(
        aheadSample.pos.x,
        Math.max(MIN_EYE_HEIGHT - 0.1, aheadSample.pos.y + MIN_EYE_HEIGHT - 0.1),
        aheadSample.pos.z
      );

      this.smoothCamPos.copy(desiredCamPos);
      if (!this.cameraInitialized || smoothAlpha >= 0.99) {
        this.smoothLookAt.copy(desiredLookAt);
        this.cameraInitialized = true;
      } else {
        this.smoothLookAt.lerp(desiredLookAt, Math.min(1, smoothAlpha * 1.4));
      }
    } else {
      desiredCamPos.set(
        pos.x - tangent.x * 36,
        Math.max(MIN_DRONE_HEIGHT, pos.y + 26),
        pos.z - tangent.z * 36
      );
      this.resolveBuildingCollision(desiredCamPos, false);
      desiredLookAt.set(pos.x + tangent.x * 20, Math.max(4, pos.y + 4), pos.z + tangent.z * 20);

      if (!this.cameraInitialized || smoothAlpha >= 0.99) {
        this.smoothCamPos.copy(desiredCamPos);
        this.smoothLookAt.copy(desiredLookAt);
        this.cameraInitialized = true;
      } else {
        this.smoothCamPos.lerp(desiredCamPos, smoothAlpha);
        this.resolveBuildingCollision(this.smoothCamPos, false);
        this.smoothCamPos.y = Math.max(MIN_DRONE_HEIGHT, this.smoothCamPos.y);
        this.smoothLookAt.lerp(desiredLookAt, smoothAlpha);
      }
    }

    this.camera.position.copy(this.smoothCamPos);
    this.controls.target.copy(this.smoothLookAt);
    this.controls.update();

    const ahead = this.findAheadLandmark(pos, tangent);
    const nextId = ahead?.id ?? null;
    if (nextId !== this.lastAheadId) {
      this.lastAheadId = nextId;
      this.onHighlightLandmark(nextId);
    }
  }

  private findAheadLandmark(
    pos: THREE.Vector3,
    forward: THREE.Vector3
  ): { id: string; name: string; distanceM: number } | null {
    let best: { id: string; name: string; distanceM: number } | null = null;
    const delta = new THREE.Vector3();
    for (const lm of this.landmarks) {
      delta.set(lm.anchorPosition.x - pos.x, 0, lm.anchorPosition.z - pos.z);
      const dist = delta.length();
      if (dist > 130 || dist < 4) continue;
      const dot = delta.clone().divideScalar(dist).dot(forward);
      if (dot < 0.25) continue;
      if (!best || dist < best.distanceM) {
        best = { id: lm.id, name: lm.name, distanceM: Math.round(dist) };
      }
    }
    return best;
  }

  private emitState(): void {
    const sample = this.polyline.length >= 2 ? this.sampleAtProgress(this.progress) : null;
    const aheadLandmark = sample ? this.findAheadLandmark(sample.pos, sample.tangent) : null;
    this.onStateChange({
      hasRoute: this.polyline.length >= 2,
      playing: this.playing,
      progress: this.progress,
      traveledM: Math.round(this.totalLengthM * this.progress),
      totalM: Math.round(this.totalLengthM),
      mode: this.mode,
      speed: this.speed,
      aheadLandmark,
    });
  }
}
