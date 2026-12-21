import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CampusSceneData, Point2D } from '../types/scene';
import { CampusCharacter, type CharacterAnimState } from './character';

export interface ExploreState {
  active: boolean;
  mapOpen: boolean;
  pointerLocked: boolean;
  x: number;
  y: number;
  z: number;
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
  private posZ = 0; // 跳跃高度 (m)
  private velZ = 0; // 垂直速度 (m/s)
  private grounded = true;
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
      z: Number(this.posZ.toFixed(2)),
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
    this.posZ = 0;
    this.velZ = 0;
    this.grounded = true;
    this.currentSpeed = 0;
    this.cameraYaw = start.yaw ?? this.spawnYaw;
    this.characterYaw = this.cameraYaw;
    this.cameraPitch = DEFAULT_PITCH;
    this.targetCameraDist = DEFAULT_CAMERA_DIST;
    this.currentCameraDist = DEFAULT_CAMERA_DIST;

    this.character.setTransform(this.posX, this.posY, this.posZ, this.characterYaw);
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

  public teleport(x: number, y: number, yaw?: number): void {
    this.posX = x;
    this.posY = y;
    this.posZ = 0;
    this.velZ = 0;
    this.grounded = true;
    if (typeof yaw === 'number' && Number.isFinite(yaw)) {
      this.cameraYaw = yaw;
      this.characterYaw = yaw;
    }
    this.character.setTransform(this.posX, this.posY, this.posZ, this.characterYaw);
    if (this.active && !this.mapOpen) this.applyCamera();
  }

  private hasKey(key: string): boolean {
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

    // 2. 跳跃与重力物理
    if (this.hasKey(' ') && this.grounded) {
      this.velZ = JUMP_VELOCITY;
      this.grounded = false;
    }
    if (!this.grounded || this.posZ > 0) {
      this.velZ -= GRAVITY * safeDt;
      this.posZ += this.velZ * safeDt;
      if (this.posZ <= 0) {
        this.posZ = 0;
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

    // 4. 更新角色位姿与四态骨骼动画
    this.character.setTransform(this.posX, this.posY, this.posZ, this.characterYaw);
    this.character.update({
      dt: safeDt,
      speed: this.currentSpeed,
      isRunning,
      grounded: this.grounded,
      verticalVelocity: this.velZ,
      jumpHeight: this.posZ,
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
    if (!this.blocked(nx, this.posY)) {
      this.posX = nx;
      return;
    }
    if (!this.blocked(this.posX, ny)) {
      this.posY = ny;
    }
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
    const camHeight = Math.max(0.5, pivotY + vertOffset);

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
    if (!this.active) return;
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
