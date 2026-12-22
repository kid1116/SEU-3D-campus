import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CampusSceneData, Point2D } from '../types/scene';
import { CampusCharacter, type CharacterAnimState } from './character';
import type { TrunkCollider } from './vegetation';

export interface ExploreState {
  active: boolean;
  mapOpen: boolean;
  pointerLocked: boolean;
  x: number;
  y: number;
  z: number;
  groundZ: number;
  clearance: number;
  trunkColliderCount: number;
  grounded: boolean;
  animState: CharacterAnimState;
  yawDeg: number;
  characterYawDeg: number;
  cameraPitchDeg: number;
  cameraDistance: number;
  speed: number;
}

interface Collider {
  polygon: Point2D[];
  holes: Point2D[][];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

// 出生点：李文正图书馆前大草坪（osm:way/171397239 中轴开阔区），朝向正北直面图书馆正立面
const LIBRARY_LAWN_SPAWN_X = -144.5;
const LIBRARY_LAWN_SPAWN_Y = -120.0;
const LIBRARY_LAWN_SPAWN_YAW = 0;

// 原神风格第三人称移动、跳跃与跟随镜头参数
const WALK_SPEED = 3.4;
const RUN_SPEED = 7.2;
const JUMP_VELOCITY = 6.8;
const GRAVITY = 19.5;
const PLAYER_RADIUS = 0.42;
const MAX_STEP_HEIGHT = 0.60;
const STEP_DOWN_SNAP = 0.35;
const TRUNK_GRID_CELL = 16.0;

const LOOK_SENSITIVITY = 0.0024;
const DRAG_SENSITIVITY = 0.0045;
const MIN_PITCH = -0.18; // 略微仰视
const MAX_PITCH = 1.12;  // 高位俯视
const DEFAULT_PITCH = 0.24;

const MIN_CAMERA_DIST = 2.6;
const MAX_CAMERA_DIST = 14.0;
const DEFAULT_CAMERA_DIST = 5.8;
const CAMERA_PIVOT_HEIGHT = 1.48;
const CAMERA_FOV = 58;

function shortestAngleDiff(from: number, to: number): number {
  let diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

export class ExploreController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly domElement: HTMLElement;
  private readonly onChange?: (state: ExploreState) => void;

  private active = false;
  private mapOpen = false;
  private colliders: Collider[] = [];
  private passages: Point2D[][] = [];
  private boundary: Point2D[] = [];
  private spawnX = LIBRARY_LAWN_SPAWN_X;
  private spawnY = LIBRARY_LAWN_SPAWN_Y;
  private spawnYaw = LIBRARY_LAWN_SPAWN_YAW;
  private collisionSource = 'scene_buildings';

  private readonly scene: THREE.Scene;
  private readonly character: CampusCharacter;
  private marker = new THREE.Group();
  private markerEl: HTMLDivElement;

  private mapCameraSaved = false;
  private mapPosition = new THREE.Vector3();
  private mapTarget = new THREE.Vector3();
  private mapFov = 48;

  private keys = new Set<string>();
  private virtualKeys = new Set<string>();

  // 第三人称角色与镜头状态
  private cameraYaw = LIBRARY_LAWN_SPAWN_YAW;
  private cameraPitch = DEFAULT_PITCH;
  private targetCameraDist = DEFAULT_CAMERA_DIST;
  private currentCameraDist = DEFAULT_CAMERA_DIST;
  private characterYaw = LIBRARY_LAWN_SPAWN_YAW;

  private posX = LIBRARY_LAWN_SPAWN_X;
  private posY = LIBRARY_LAWN_SPAWN_Y;
  private posZ = 0; // 角色脚底世界高度 (m)
  private groundZ = 0; // 角色正下方实际地面高度 (m)
  private velZ = 0; // 垂直速度 (m/s)
  private grounded = true;

  private groundObjects: THREE.Object3D[] = [];
  private groundRaycaster = new THREE.Raycaster();
  private readonly rayOrigin = new THREE.Vector3();
  private readonly rayDir = new THREE.Vector3(0, -1, 0);
  private readonly normalMatrix = new THREE.Matrix3();
  private readonly worldNormal = new THREE.Vector3();
  private lastGroundSampleX = NaN;
  private lastGroundSampleY = NaN;
  private lastGroundSampleRefZ = NaN;
  private lastGroundSampleVal = 0;

  private trunkColliders: TrunkCollider[] = [];
  private trunkGrid = new Map<string, TrunkCollider[]>();
  private currentSpeed = 0;

  private dragging = false;
  private lastMouseX = 0;
  private lastMouseY = 0;

  private savedPosition = new THREE.Vector3();
  private savedTarget = new THREE.Vector3();
  private savedFov = 48;

  constructor(
    camera: THREE.PerspectiveCamera,
    controls: OrbitControls,
    scene: THREE.Scene,
    domElement: HTMLElement,
    onChange?: (state: ExploreState) => void
  ) {
    this.camera = camera;
    this.controls = controls;
    this.scene = scene;
    this.domElement = domElement;

    this.character = new CampusCharacter();
    this.character.setVisible(false);
    this.scene.add(this.character.root);

    this.buildMarker();
    this.markerEl = document.createElement('div');
    this.markerEl.className = 'player-map-marker';
    this.markerEl.hidden = true;
    this.markerEl.textContent = '▲';
    (this.domElement.parentElement ?? document.body).appendChild(this.markerEl);
    this.onChange = onChange;

    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleBlur);
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    this.domElement.addEventListener('mousedown', this.handleMouseDown);
    window.addEventListener('mouseup', this.handleMouseUp);
    document.addEventListener('mousemove', this.handleMouseMove);
    this.domElement.addEventListener('wheel', this.handleWheel, { passive: false });
    this.domElement.addEventListener('dblclick', this.handleCanvasDblClick);
  }

  public setCollisionData(data: {
    spawn?: { x: number; y: number; heading_deg?: number };
    walkable_area?: { allowed_polygons?: Point2D[][] };
    obstacles?: Array<{ polygon?: Point2D[] }>;
  } | null): void {
    if (!data?.obstacles?.length) return;
    this.colliders = [];
    this.passages = [];
    const allowed = data.walkable_area?.allowed_polygons?.[0];
    if (allowed && allowed.length >= 3) this.boundary = allowed;
    for (const obstacle of data.obstacles) {
      this.addCollider(obstacle.polygon, []);
    }
    // 第三人称模式固定出生在李文正图书馆前大草坪（不再被旧南门 spawn 覆盖）
    this.spawnX = LIBRARY_LAWN_SPAWN_X;
    this.spawnY = LIBRARY_LAWN_SPAWN_Y;
    this.spawnYaw = LIBRARY_LAWN_SPAWN_YAW;
    this.collisionSource = 'collision_walkable';
  }

  public setGroundObjects(objects: THREE.Object3D[]): void {
    this.groundObjects = objects;
    this.invalidateGroundCache();
    if (this.active) {
      const g = this.sampleGroundHeight(this.posX, this.posY, Math.max(this.posZ, 1.5), true);
      this.groundZ = g;
      if (this.grounded) {
        this.posZ = g;
      }
      this.character.setTransform(this.posX, this.posY, this.posZ, this.characterYaw, this.groundZ, this.grounded);
    }
  }

  public invalidateGroundCache(): void {
    this.lastGroundSampleX = NaN;
    this.lastGroundSampleY = NaN;
    this.lastGroundSampleRefZ = NaN;
  }

  public setTrunkColliders(trunks: TrunkCollider[]): void {
    this.trunkColliders = trunks;
    this.trunkGrid.clear();
    for (const t of trunks) {
      const cx = Math.floor(t.x / TRUNK_GRID_CELL);
      const cy = Math.floor(t.y / TRUNK_GRID_CELL);
      const key = `${cx},${cy}`;
      let bucket = this.trunkGrid.get(key);
      if (!bucket) {
        bucket = [];
        this.trunkGrid.set(key, bucket);
      }
      bucket.push(t);
    }
    // 如果当前出生位置刚好与树干重叠，平滑推开到安全位置
    if (this.active) {
      const pushed = this.pushOutOfTrunks(this.posX, this.posY);
      this.posX = pushed.x;
      this.posY = pushed.y;
    }
  }

  public getCollisionDebug(): {
    x: number;
    y: number;
    posZ: number;
    groundZ: number;
    grounded: boolean;
    footMinWorldY: number;
    footClearance: number;
    trunkCount: number;
    obstacleCount: number;
    nearestTrunkDist: number;
  } {
    const footMinWorldY = this.character.getFootMinWorldY();
    let nearest = Infinity;
    for (const t of this.queryNearbyTrunks(this.posX, this.posY, 16)) {
      const d = Math.hypot(this.posX - t.x, this.posY - t.y) - (PLAYER_RADIUS + t.radius);
      if (d < nearest) nearest = d;
    }
    return {
      x: Number(this.posX.toFixed(3)),
      y: Number(this.posY.toFixed(3)),
      posZ: Number(this.posZ.toFixed(4)),
      groundZ: Number(this.groundZ.toFixed(4)),
      grounded: this.grounded,
      footMinWorldY: Number(footMinWorldY.toFixed(4)),
      footClearance: Number((footMinWorldY - this.groundZ).toFixed(4)),
      trunkCount: this.trunkColliders.length,
      obstacleCount: this.colliders.length,
      nearestTrunkDist: Number.isFinite(nearest) ? Number(nearest.toFixed(3)) : 999,
    };
  }

  public sampleGroundAt(x: number, y: number, refZ = 1.5): number {
    return Number(this.sampleGroundHeight(x, y, refZ, true).toFixed(4));
  }

  public getCollisionSource(): string {
    return this.collisionSource;
  }

  public setSceneData(data: CampusSceneData | null): void {
    if (this.collisionSource === 'collision_walkable') return;
    this.colliders = [];
    this.passages = [];
    this.boundary = data?.campus_boundary?.polygon ?? [];
    if (!data) return;
    for (const building of data.buildings ?? []) {
      const extra = building as typeof building & { collision_holes?: Point2D[][]; collision_passages?: Point2D[][] };
      this.addCollider(building.polygon, extra.collision_holes ?? []);
      for (const passage of extra.collision_passages ?? []) {
        if (passage.length >= 3) this.passages.push(passage);
      }
    }
    for (const water of data.water ?? []) {
      this.addCollider(water.polygon, []);
    }
  }

  public isActive(): boolean {
    return this.active;
  }

  public isMapOpen(): boolean {
    return this.mapOpen;
  }

  public getState(): ExploreState {
    return {
      active: this.active,
      mapOpen: this.mapOpen,
      pointerLocked: document.pointerLockElement === this.domElement,
      x: Number(this.posX.toFixed(2)),
      y: Number(this.posY.toFixed(2)),
      z: Number(this.posZ.toFixed(3)),
      groundZ: Number(this.groundZ.toFixed(3)),
      clearance: Number(Math.max(0, this.posZ - this.groundZ).toFixed(3)),
      trunkColliderCount: this.trunkColliders.length,
      grounded: this.grounded,
      animState: this.character.getAnimState(),
      yawDeg: Number((((this.cameraYaw * 180) / Math.PI) % 360).toFixed(1)),
      characterYawDeg: Number((((this.characterYaw * 180) / Math.PI) % 360).toFixed(1)),
      cameraPitchDeg: Number(((this.cameraPitch * 180) / Math.PI).toFixed(1)),
      cameraDistance: Number(this.currentCameraDist.toFixed(2)),
      speed: Number(this.currentSpeed.toFixed(2)),
    };
  }

  public getPose(): { x: number; y: number; yaw: number } {
    return { x: this.posX, y: this.posY, yaw: this.characterYaw };
  }

  public enter(spawn?: { x: number; y: number; yaw?: number }): void {
    if (!this.active) {
      this.savedPosition.copy(this.camera.position);
      this.savedTarget.copy(this.controls.target);
      this.savedFov = this.camera.fov;
    }
    this.active = true;
    this.mapOpen = false;
    this.controls.enabled = false;
    this.marker.visible = false;
    this.markerEl.hidden = true;
    this.character.setVisible(true);
    this.camera.fov = CAMERA_FOV;
    this.camera.updateProjectionMatrix();

    const start = spawn ?? this.findSpawn(this.spawnX, this.spawnY, this.spawnYaw);
    this.posX = start.x;
    this.posY = start.y;
    this.invalidateGroundCache();
    this.groundZ = this.sampleGroundHeight(this.posX, this.posY, 1.5, true);
    this.posZ = this.groundZ;
    this.velZ = 0;
    this.grounded = true;
    this.currentSpeed = 0;
    this.cameraYaw = start.yaw ?? this.spawnYaw;
    this.characterYaw = this.cameraYaw;
    this.cameraPitch = DEFAULT_PITCH;
    this.targetCameraDist = DEFAULT_CAMERA_DIST;
    this.currentCameraDist = DEFAULT_CAMERA_DIST;

    this.character.setTransform(this.posX, this.posY, this.posZ, this.characterYaw, this.groundZ, this.grounded);
    this.character.update({
      dt: 0.016,
      speed: 0,
      isRunning: false,
      grounded: true,
      verticalVelocity: 0,
      jumpHeight: 0,
    });
    this.applyCamera();
    this.emit();
  }

  public exit(): void {
    if (!this.active) return;
    this.active = false;
    this.mapOpen = false;
    this.keys.clear();
    this.virtualKeys.clear();
    this.dragging = false;
    this.currentSpeed = 0;
    if (document.pointerLockElement === this.domElement) {
      document.exitPointerLock();
    }
    this.controls.enabled = true;
    this.marker.visible = false;
    this.markerEl.hidden = true;
    this.character.setVisible(false);
    this.camera.fov = this.savedFov;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.savedPosition);
    this.controls.target.copy(this.savedTarget);
    this.controls.update();
    this.emit();
  }

  public setMapOpen(open: boolean): void {
    if (!this.active || this.mapOpen === open) return;
    this.mapOpen = open;
    this.keys.clear();
    this.dragging = false;
    if (open) {
      if (document.pointerLockElement === this.domElement) document.exitPointerLock();
      if (this.mapCameraSaved) {
        this.camera.position.copy(this.mapPosition);
        this.controls.target.copy(this.mapTarget);
        this.camera.fov = this.mapFov;
      } else {
        this.camera.position.copy(this.savedPosition);
        this.controls.target.copy(this.savedTarget);
        this.camera.fov = this.savedFov;
      }
      this.camera.updateProjectionMatrix();
      this.controls.enabled = true;
      this.controls.update();
      this.updateMarker();
      this.marker.visible = true;
      this.markerEl.hidden = false;
      this.placeDomMarker();
    } else {
      this.mapPosition.copy(this.camera.position);
      this.mapTarget.copy(this.controls.target);
      this.mapFov = this.camera.fov;
      this.mapCameraSaved = true;
      this.controls.enabled = false;
      this.marker.visible = false;
      this.markerEl.hidden = true;
      this.camera.fov = CAMERA_FOV;
      this.camera.updateProjectionMatrix();
      this.applyCamera();
    }
    this.emit();
  }

  public toggleMap(): void {
    this.setMapOpen(!this.mapOpen);
  }

  // 供测试脚本与外部控制器调用的确定性接口
  public triggerJump(): boolean {
    if (!this.active || this.mapOpen || !this.grounded) return false;
    this.velZ = JUMP_VELOCITY;
    this.grounded = false;
    return true;
  }

  public rotateCamera(deltaYawRad: number, deltaPitchRad: number): void {
    if (!this.active || this.mapOpen) return;
    this.cameraYaw += deltaYawRad;
    this.cameraPitch = THREE.MathUtils.clamp(this.cameraPitch + deltaPitchRad, MIN_PITCH, MAX_PITCH);
    this.applyCamera();
  }

  public zoomCamera(deltaDist: number): void {
    if (!this.active || this.mapOpen) return;
    this.targetCameraDist = THREE.MathUtils.clamp(
      this.targetCameraDist + deltaDist,
      MIN_CAMERA_DIST,
      MAX_CAMERA_DIST
    );
  }

  public setCameraDistance(dist: number): void {
    const clamped = THREE.MathUtils.clamp(dist, MIN_CAMERA_DIST, MAX_CAMERA_DIST);
    this.targetCameraDist = clamped;
    this.currentCameraDist = clamped;
    if (this.active && !this.mapOpen) this.applyCamera();
  }

  public setVirtualKeys(keys: string[]): void {
    this.virtualKeys = new Set(keys.map((k) => k.toLowerCase()));
  }

  /**
   * 大地图传送落点：在目标附近由近及远搜索安全可行走位置。
   * 复用角色碰撞判定（建筑/水体障碍、树干、校园边界），并额外检查四周留有余量，避免贴墙或卡在树干旁。
   */
  /**
   * 大地图传送安全落点：从地标位置向外按环搜索（半径 0~250 m，步长 2 m，每环 24 个方向），
   * 返回离地标最近的安全点；找不到返回 null，不回退到被阻挡的原点。
   */
  public findSafeTeleportPoint(
    targetX: number,
    targetY: number
  ): { x: number; y: number; yaw: number; distance: number } | null {
    const faceTarget = (x: number, y: number): number => {
      const dx = targetX - x;
      const dy = targetY - y;
      if (Math.hypot(dx, dy) < 0.5) return this.characterYaw;
      return Math.atan2(-dx, dy);
    };
    const safe = (x: number, y: number): boolean => {
      // 1. 建筑、水体、边界、树干
      if (this.blocked(x, y)) return false;
      // 2. 地面可站立：脚印范围内高差不超过最大台阶高度
      const h0 = this.sampleGroundHeight(x, y, 6, true, true);
      const r = PLAYER_RADIUS;
      for (const [ox, oy] of [[r, 0], [-r, 0], [0, r], [0, -r]] as const) {
        const h = this.sampleGroundHeight(x + ox, y + oy, 6, true, true);
        if (Math.abs(h - h0) > MAX_STEP_HEIGHT) return false;
      }
      // 3. 相机背后约 3 m 不卡进建筑
      const yaw = faceTarget(x, y);
      const backX = Math.sin(yaw);
      const backY = -Math.cos(yaw);
      if (this.cameraPointHitsBuilding(x + backX * 3, y + backY * 3)) return false;
      return true;
    };
    const pack = (x: number, y: number) => ({
      x,
      y,
      yaw: faceTarget(x, y),
      distance: Math.hypot(x - targetX, y - targetY),
    });
    if (safe(targetX, targetY)) return pack(targetX, targetY);
    for (let radius = 2; radius <= 250; radius += 2) {
      let best: { x: number; y: number } | null = null;
      let bestScore = Infinity;
      for (let i = 0; i < 24; i += 1) {
        const a = (i / 24) * Math.PI * 2;
        const sx = targetX + Math.cos(a) * radius;
        const sy = targetY + Math.sin(a) * radius;
        if (!safe(sx, sy)) continue;
        // 同一环上优先选靠近角色当前所在的一侧
        const score = Math.hypot(sx - this.posX, sy - this.posY);
        if (score < bestScore) {
          bestScore = score;
          best = { x: sx, y: sy };
        }
      }
      if (best) return pack(best.x, best.y);
    }
    return null;
  }

  public findSafeTeleportSpot(targetX: number, targetY: number) {
    return this.findSafeTeleportPoint(targetX, targetY);
  }

  /** 传送到目标附近的安全落点并面向目标；失败返回 null 且不移动角色 */
  public teleportNear(targetX: number, targetY: number): { x: number; y: number; distance: number } | null {
    const spot = this.findSafeTeleportPoint(targetX, targetY);
    if (!spot) return null;
    this.teleport(spot.x, spot.y, spot.yaw);
    this.currentSpeed = 0;
    this.keys.clear();
    this.virtualKeys.clear();
    return { x: spot.x, y: spot.y, distance: spot.distance };
  }

  public isBlockedAt(x: number, y: number): boolean {
    return this.blocked(x, y);
  }

  public teleport(x: number, y: number, yaw?: number): void {
    this.posX = x;
    this.posY = y;
    this.invalidateGroundCache();
    this.groundZ = this.sampleGroundHeight(this.posX, this.posY, 2.0, true);
    this.posZ = this.groundZ;
    this.velZ = 0;
    this.grounded = true;
    if (typeof yaw === 'number' && Number.isFinite(yaw)) {
      this.cameraYaw = yaw;
      this.characterYaw = yaw;
    }
    this.character.setTransform(this.posX, this.posY, this.posZ, this.characterYaw, this.groundZ, this.grounded);
    if (this.active && !this.mapOpen) this.applyCamera();
  }

  private inputLocked = false;

  /** 传送过渡期间屏蔽移动、跳跃与地图按键 */
  public setInputLocked(locked: boolean): void {
    this.inputLocked = locked;
    if (locked) {
      this.keys.clear();
      this.virtualKeys.clear();
    }
  }

  public isInputLocked(): boolean {
    return this.inputLocked;
  }

  private hasKey(key: string): boolean {
    if (this.inputLocked) return false;
    return this.keys.has(key) || this.virtualKeys.has(key);
  }

  public update(dt: number): void {
    if (this.active && this.mapOpen) {
      this.placeDomMarker();
      this.currentSpeed = 0;
      return;
    }
    if (!this.active) {
      this.currentSpeed = 0;
      return;
    }

    const safeDt = Math.min(Math.max(dt, 0.001), 0.08);

    // 1. 水平移动（按镜头水平朝向计算）
    const forward =
      (this.hasKey('w') || this.hasKey('arrowup') ? 1 : 0) -
      (this.hasKey('s') || this.hasKey('arrowdown') ? 1 : 0);
    const strafe =
      (this.hasKey('d') || this.hasKey('arrowright') ? 1 : 0) -
      (this.hasKey('a') || this.hasKey('arrowleft') ? 1 : 0);
    const isRunning = this.hasKey('shift');

    if (forward !== 0 || strafe !== 0) {
      const targetSpeed = isRunning ? RUN_SPEED : WALK_SPEED;
      const len = Math.hypot(forward, strafe) || 1;
      const fx = -Math.sin(this.cameraYaw);
      const fy = Math.cos(this.cameraYaw);
      const rx = Math.cos(this.cameraYaw);
      const ry = Math.sin(this.cameraYaw);
      const moveDirX = (fx * forward + rx * strafe) / len;
      const moveDirY = (fy * forward + ry * strafe) / len;

      const dx = moveDirX * targetSpeed * safeDt;
      const dy = moveDirY * targetSpeed * safeDt;

      const prevX = this.posX;
      const prevY = this.posY;
      const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 0.25));
      const sx = dx / steps;
      const sy = dy / steps;
      for (let i = 0; i < steps; i += 1) {
        this.tryMove(sx, sy);
      }

      const moved = Math.hypot(this.posX - prevX, this.posY - prevY);
      this.currentSpeed = moved / safeDt;

      // 角色朝移动方向平滑转向
      const desiredYaw = Math.atan2(-moveDirX, moveDirY);
      const deltaYaw = shortestAngleDiff(this.characterYaw, desiredYaw);
      this.characterYaw += deltaYaw * (1 - Math.exp(-13 * safeDt));
    } else {
      this.currentSpeed = 0;
    }

    // 2. 真实地面高度采样、上下台阶与跳跃重力物理
    const sampledGround = this.sampleGroundHeight(this.posX, this.posY, this.posZ);
    this.groundZ = sampledGround;

    if (this.hasKey(' ') && this.grounded) {
      this.velZ = JUMP_VELOCITY;
      this.grounded = false;
    }

    if (this.grounded) {
      const diff = this.groundZ - this.posZ;
      if (diff >= -STEP_DOWN_SNAP && diff <= MAX_STEP_HEIGHT) {
        // 平滑上下台阶/路缘/坡面
        const follow = 1 - Math.exp(-26 * safeDt);
        this.posZ = Math.abs(diff) < 0.004 ? this.groundZ : this.posZ + diff * follow;
        this.velZ = 0;
      } else if (diff < -STEP_DOWN_SNAP) {
        // 走下较高落差时自然进入重力下落
        this.grounded = false;
        this.velZ = 0;
      }
    }

    if (!this.grounded) {
      this.velZ -= GRAVITY * safeDt;
      this.posZ += this.velZ * safeDt;
      if (this.velZ <= 0 && this.posZ <= this.groundZ + 0.015) {
        this.posZ = this.groundZ;
        this.velZ = 0;
        this.grounded = true;
      }
    }

    // 3. 滚轮缩放阻尼插值
    this.currentCameraDist = THREE.MathUtils.lerp(
      this.currentCameraDist,
      this.targetCameraDist,
      1 - Math.exp(-12 * safeDt)
    );

    // 4. 更新角色位姿与四态骨骼动画（脚底贴合实际 groundZ）
    const jumpHeight = Math.max(0, this.posZ - this.groundZ);
    this.character.setTransform(this.posX, this.posY, this.posZ, this.characterYaw, this.groundZ, this.grounded);
    this.character.update({
      dt: safeDt,
      speed: this.currentSpeed,
      isRunning,
      grounded: this.grounded,
      verticalVelocity: this.velZ,
      jumpHeight,
    });

    // 5. 更新第三人称跟随镜头（带防穿建筑回弹）
    this.applyCamera();
  }

  private tryMove(dx: number, dy: number): void {
    const nx = this.posX + dx;
    const ny = this.posY + dy;
    if (!this.blocked(nx, ny)) {
      this.posX = nx;
      this.posY = ny;
      return;
    }
    // 若撞到圆形树干，沿切线方向平滑绕行滑动
    const slid = this.pushOutOfTrunks(nx, ny);
    if ((slid.x !== nx || slid.y !== ny) && !this.blocked(slid.x, slid.y)) {
      this.posX = slid.x;
      this.posY = slid.y;
      return;
    }
    if (!this.blocked(nx, this.posY)) {
      this.posX = nx;
      return;
    }
    if (!this.blocked(this.posX, ny)) {
      this.posY = ny;
    }
  }

  private queryNearbyTrunks(x: number, y: number, searchRadius = 2.0): TrunkCollider[] {
    if (this.trunkColliders.length === 0) return [];
    const span = Math.max(1, Math.ceil(searchRadius / TRUNK_GRID_CELL));
    const cx = Math.floor(x / TRUNK_GRID_CELL);
    const cy = Math.floor(y / TRUNK_GRID_CELL);
    const out: TrunkCollider[] = [];
    for (let ix = cx - span; ix <= cx + span; ix += 1) {
      for (let iy = cy - span; iy <= cy + span; iy += 1) {
        const bucket = this.trunkGrid.get(`${ix},${iy}`);
        if (bucket) {
          for (const t of bucket) out.push(t);
        }
      }
    }
    return out;
  }

  private hitsTrunk(x: number, y: number): boolean {
    if (this.trunkColliders.length === 0) return false;
    const cx = Math.floor(x / TRUNK_GRID_CELL);
    const cy = Math.floor(y / TRUNK_GRID_CELL);
    for (let ix = cx - 1; ix <= cx + 1; ix += 1) {
      for (let iy = cy - 1; iy <= cy + 1; iy += 1) {
        const bucket = this.trunkGrid.get(`${ix},${iy}`);
        if (!bucket) continue;
        for (const t of bucket) {
          const minDist = PLAYER_RADIUS + t.radius;
          const ddx = x - t.x;
          const ddy = y - t.y;
          if (ddx * ddx + ddy * ddy < minDist * minDist) return true;
        }
      }
    }
    return false;
  }

  private pushOutOfTrunks(x: number, y: number): { x: number; y: number } {
    let rx = x;
    let ry = y;
    const nearby = this.queryNearbyTrunks(x, y, 2.0);
    for (let iter = 0; iter < 2; iter += 1) {
      for (const t of nearby) {
        const minDist = PLAYER_RADIUS + t.radius + 0.005;
        const ddx = rx - t.x;
        const ddy = ry - t.y;
        const distSq = ddx * ddx + ddy * ddy;
        if (distSq < minDist * minDist) {
          const dist = Math.sqrt(distSq);
          if (dist > 1e-5) {
            rx = t.x + (ddx / dist) * minDist;
            ry = t.y + (ddy / dist) * minDist;
          } else {
            rx = t.x + minDist;
          }
        }
      }
    }
    return { x: rx, y: ry };
  }

  private sampleGroundHeight(x: number, y: number, refZ: number, force = false, singleRay = false): number {
    if (
      !force &&
      Number.isFinite(this.lastGroundSampleX) &&
      Math.hypot(x - this.lastGroundSampleX, y - this.lastGroundSampleY) < 0.02 &&
      Math.abs(refZ - this.lastGroundSampleRefZ) < 0.08
    ) {
      return this.lastGroundSampleVal;
    }

    if (this.groundObjects.length === 0) {
      return 0;
    }

    const ceiling = refZ + MAX_STEP_HEIGHT;
    const rayStartY = ceiling + 0.45;
    const rayFar = MAX_STEP_HEIGHT + 3.0;
    // 中心 + 脚印四向微偏移采样，确保跨路缘/台阶时平稳过渡不悬空
    const offsets: ReadonlyArray<[number, number]> = singleRay ? [[0, 0]] : [
      [0, 0],
      [0.14, 0],
      [-0.14, 0],
      [0, 0.14],
      [0, -0.14],
    ];

    let bestY = -Infinity;
    for (const [ox, oy] of offsets) {
      this.rayOrigin.set(x + ox, rayStartY, -(y + oy));
      this.groundRaycaster.set(this.rayOrigin, this.rayDir);
      this.groundRaycaster.near = 0;
      this.groundRaycaster.far = rayFar;

      const hits = this.groundRaycaster.intersectObjects(this.groundObjects, true);
      for (const hit of hits) {
        if (!isObjectChainVisible(hit.object)) continue;
        if (hit.object.userData?.layer === 'water') continue;
        if (hit.object.name.includes('vegetation') || hit.object.name.includes('sky') || hit.object.name.includes('outline')) continue;
        if (hit.point.y > ceiling + 0.005) continue;

        // 校验命中面为朝上的可行走表面，忽略垂直墙面
        if (hit.face) {
          this.normalMatrix.getNormalMatrix(hit.object.matrixWorld);
          this.worldNormal.copy(hit.face.normal).applyMatrix3(this.normalMatrix).normalize();
          if (Math.abs(this.worldNormal.y) < 0.55) continue;
        }

        if (hit.point.y > bestY) {
          bestY = hit.point.y;
        }
        break; // intersectObjects 按距离从近到远排序，首个合法命中即该点最高可行走面
      }
    }

    const resolved = Number.isFinite(bestY) ? bestY : 0;
    if (singleRay) return resolved;
    this.lastGroundSampleX = x;
    this.lastGroundSampleY = y;
    this.lastGroundSampleRefZ = refZ;
    this.lastGroundSampleVal = resolved;
    return resolved;
  }

  private inPassage(x: number, y: number): boolean {
    return this.passages.some((passage) => pointInPolygon(x, y, passage));
  }

  private blocked(x: number, y: number): boolean {
    const r = PLAYER_RADIUS;
    const passage = this.inPassage(x, y);
    if (this.boundary.length >= 3) {
      const inside = pointInPolygon(x, y, this.boundary);
      const edge = distanceToPolygon(x, y, this.boundary);
      if (!inside && !(passage && edge <= 8)) return true;
      if (inside && edge < r && !passage) return true;
    }
    for (const c of this.colliders) {
      if (x < c.minX - r || x > c.maxX + r || y < c.minY - r || y > c.maxY + r) continue;
      const inHole = c.holes.some((hole) => pointInPolygon(x, y, hole) && distanceToPolygon(x, y, hole) >= r);
      if (inHole || passage) continue;
      if (pointInPolygon(x, y, c.polygon)) return true;
      if (distanceToPolygon(x, y, c.polygon) < r) return true;
    }
    if (this.hitsTrunk(x, y)) return true;
    return false;
  }

  private cameraPointHitsBuilding(x: number, y: number): boolean {
    const r = 0.35;
    for (const c of this.colliders) {
      if (x < c.minX - r || x > c.maxX + r || y < c.minY - r || y > c.maxY + r) continue;
      if (pointInPolygon(x, y, c.polygon) || distanceToPolygon(x, y, c.polygon) < r) return true;
    }
    return false;
  }

  private resolveCameraDistance(desiredDist: number, backDirX: number, backDirY: number): number {
    const samples = 10;
    for (let i = 1; i <= samples; i += 1) {
      const d = (desiredDist * i) / samples;
      const cx = this.posX + backDirX * d;
      const cy = this.posY + backDirY * d;
      if (this.cameraPointHitsBuilding(cx, cy)) {
        return Math.max(1.35, ((desiredDist * (i - 1)) / samples) - 0.2);
      }
    }
    return desiredDist;
  }

  private findSpawn(x: number, y: number, yaw = 0): { x: number; y: number; yaw: number } {
    if (!this.blocked(x, y)) return { x, y, yaw };
    for (let radius = 2; radius <= 80; radius += 2) {
      for (let i = 0; i < 16; i += 1) {
        const a = (i / 16) * Math.PI * 2;
        const sx = x + Math.cos(a) * radius;
        const sy = y + Math.sin(a) * radius;
        if (!this.blocked(sx, sy)) return { x: sx, y: sy, yaw };
      }
    }
    return { x, y, yaw };
  }

  private applyCamera(): void {
    const pivotY = this.posZ + CAMERA_PIVOT_HEIGHT;
    const horizDist = this.currentCameraDist * Math.cos(this.cameraPitch);
    const vertOffset = this.currentCameraDist * Math.sin(this.cameraPitch);

    // 相机位于角色后上方（ENU 下前向为 (-sin(yaw), cos(yaw))，后向为 (sin(yaw), -cos(yaw))）
    const backEnuX = Math.sin(this.cameraYaw);
    const backEnuY = -Math.cos(this.cameraYaw);

    const safeHorizDist = this.resolveCameraDistance(horizDist, backEnuX, backEnuY);
    const camEnuX = this.posX + backEnuX * safeHorizDist;
    const camEnuY = this.posY + backEnuY * safeHorizDist;
    const camHeight = Math.max(this.groundZ + 0.45, pivotY + vertOffset);

    this.camera.position.set(camEnuX, camHeight, -camEnuY);
    this.camera.lookAt(this.posX, pivotY, -this.posY);
  }

  private addCollider(polygon: Point2D[] | undefined, holes: Point2D[][]): void {
    if (!polygon || polygon.length < 3) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of polygon) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    this.colliders.push({ polygon, holes, minX, minY, maxX, maxY });
  }

  private buildMarker(): void {
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(4.5, 12, 3),
      new THREE.MeshBasicMaterial({ color: 0xe23b32, depthTest: false })
    );
    cone.rotation.x = -Math.PI / 2;
    cone.position.y = 8;
    cone.renderOrder = 20;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(6, 8.2, 24),
      new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, depthTest: false })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 1.2;
    ring.renderOrder = 19;
    this.marker.add(cone, ring);
    this.marker.visible = false;
    this.scene.add(this.marker);
  }

  private placeDomMarker(): void {
    this.camera.updateMatrixWorld();
    this.camera.matrixWorldInverse.copy(this.camera.matrixWorld).invert();
    const point = new THREE.Vector3(this.posX, 2, -this.posY).project(this.camera);
    const rect = this.domElement.getBoundingClientRect();
    const parent = this.markerEl.parentElement?.getBoundingClientRect();
    const left = rect.left - (parent?.left ?? 0) + ((point.x + 1) / 2) * rect.width;
    const top = rect.top - (parent?.top ?? 0) + ((1 - point.y) / 2) * rect.height;
    this.markerEl.style.left = `${left}px`;
    this.markerEl.style.top = `${top}px`;
    const heading = (-this.characterYaw * 180) / Math.PI;
    this.markerEl.style.transform = `translate(-50%, -50%) rotate(${heading}deg)`;
  }

  private updateMarker(): void {
    this.marker.position.set(this.posX, 0.4, -this.posY);
    this.marker.rotation.y = -this.characterYaw;
  }

  public getContractState(): {
    mode: 'explore' | 'map';
    player: { x: number; y: number; z: number; heading_deg: number; anim: CharacterAnimState };
    camera: { distance_m: number; yaw_deg: number; pitch_deg: number };
    speed_mps: number;
  } {
    const heading = ((-this.characterYaw * 180) / Math.PI) % 360;
    const camYaw = ((-this.cameraYaw * 180) / Math.PI) % 360;
    return {
      mode: this.active && !this.mapOpen ? 'explore' : 'map',
      player: {
        x: Number(this.posX.toFixed(2)),
        y: Number(this.posY.toFixed(2)),
        z: Number(this.posZ.toFixed(2)),
        heading_deg: Number((heading < 0 ? heading + 360 : heading).toFixed(1)),
        anim: this.character.getAnimState(),
      },
      camera: {
        distance_m: Number(this.currentCameraDist.toFixed(2)),
        yaw_deg: Number((camYaw < 0 ? camYaw + 360 : camYaw).toFixed(1)),
        pitch_deg: Number(((this.cameraPitch * 180) / Math.PI).toFixed(1)),
      },
      speed_mps: Number(this.currentSpeed.toFixed(2)),
    };
  }

  private emit(): void {
    this.onChange?.(this.getState());
  }

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
    const key = e.key.toLowerCase();
    if (!this.active || this.inputLocked) return;
    if (key === 'm') {
      e.preventDefault();
      this.toggleMap();
      return;
    }
    if (this.mapOpen) return;
    if (key === ' ' || e.code === 'Space') {
      e.preventDefault();
      this.keys.add(' ');
      this.triggerJump();
      return;
    }
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(key)) {
      e.preventDefault();
      this.keys.add(key);
    }
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    if (e.code === 'Space') {
      this.keys.delete(' ');
      return;
    }
    this.keys.delete(e.key.toLowerCase());
  };

  private readonly handleBlur = (): void => {
    this.keys.clear();
    this.dragging = false;
  };

  private readonly handleMouseDown = (e: MouseEvent): void => {
    if (!this.active || this.mapOpen) return;
    if (document.pointerLockElement === this.domElement) return;
    if (e.button === 0 || e.button === 2) {
      this.dragging = true;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
    }
  };

  private readonly handleMouseUp = (): void => {
    this.dragging = false;
  };

  private readonly handleCanvasDblClick = (): void => {
    if (!this.active || this.mapOpen) return;
    if (document.pointerLockElement !== this.domElement) {
      this.domElement.requestPointerLock?.();
    }
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    if (!this.active || this.mapOpen) return;
    if (document.pointerLockElement === this.domElement) {
      this.cameraYaw -= e.movementX * LOOK_SENSITIVITY;
      this.cameraPitch = THREE.MathUtils.clamp(
        this.cameraPitch + e.movementY * LOOK_SENSITIVITY,
        MIN_PITCH,
        MAX_PITCH
      );
      this.applyCamera();
      return;
    }
    if (this.dragging) {
      const dx = e.clientX - this.lastMouseX;
      const dy = e.clientY - this.lastMouseY;
      this.lastMouseX = e.clientX;
      this.lastMouseY = e.clientY;
      this.cameraYaw -= dx * DRAG_SENSITIVITY;
      this.cameraPitch = THREE.MathUtils.clamp(
        this.cameraPitch + dy * DRAG_SENSITIVITY,
        MIN_PITCH,
        MAX_PITCH
      );
      this.applyCamera();
    }
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    if (!this.active || this.mapOpen) return;
    e.preventDefault();
    const delta = Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY) * 0.008, 1.4);
    this.targetCameraDist = THREE.MathUtils.clamp(
      this.targetCameraDist + delta,
      MIN_CAMERA_DIST,
      MAX_CAMERA_DIST
    );
  };

  private readonly handlePointerLockChange = (): void => {
    this.emit();
  };
}

function pointInPolygon(x: number, y: number, polygon: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distanceToPolygon(x: number, y: number, polygon: Point2D[]): number {
  let best = Infinity;
  for (let i = 0; i < polygon.length; i += 1) {
    const [x1, y1] = polygon[i];
    const [x2, y2] = polygon[(i + 1) % polygon.length];
    best = Math.min(best, distanceToSegment(x, y, x1, y1, x2, y2));
  }
  return best;
}

function distanceToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-8) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function isObjectChainVisible(obj: THREE.Object3D | null): boolean {
  let cur: THREE.Object3D | null = obj;
  while (cur) {
    if (!cur.visible) return false;
    cur = cur.parent;
  }
  return true;
}
