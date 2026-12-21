import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { CampusSceneData, Point2D } from '../types/scene';

export interface ExploreState {
  active: boolean;
  mapOpen: boolean;
  pointerLocked: boolean;
  x: number;
  y: number;
  yawDeg: number;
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

const EYE_HEIGHT = 1.7;
const WALK_SPEED = 1.35;
const RUN_SPEED = 3.0;
const PLAYER_RADIUS = 0.4;
const LOOK_SENSITIVITY = 0.0022;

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
  private spawnX = -101.01;
  private spawnY = -640;
  private collisionSource = 'scene_buildings';
  private readonly scene: THREE.Scene;
  private marker = new THREE.Group();
  private markerEl: HTMLDivElement;
  private mapCameraSaved = false;
  private mapPosition = new THREE.Vector3();
  private mapTarget = new THREE.Vector3();
  private mapFov = 48;
  private keys = new Set<string>();
  private yaw = 0;
  private pitch = 0;
  private posX = -101.01;
  private posY = -657.87;
  private savedPosition = new THREE.Vector3();
  private savedTarget = new THREE.Vector3();
  private savedFov = 48;
  private currentSpeed = 0;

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
    this.domElement.addEventListener('click', this.handleCanvasClick);
    document.addEventListener('mousemove', this.handleMouseMove);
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
    if (data.spawn && Number.isFinite(data.spawn.x) && Number.isFinite(data.spawn.y)) {
      this.spawnX = data.spawn.x;
      this.spawnY = data.spawn.y;
    }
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
      yawDeg: Number((((this.yaw * 180) / Math.PI) % 360).toFixed(1)),
      speed: Number(this.currentSpeed.toFixed(2)),
    };
  }

  public getPose(): { x: number; y: number; yaw: number } {
    return { x: this.posX, y: this.posY, yaw: this.yaw };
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
    this.camera.fov = 68;
    this.camera.updateProjectionMatrix();

    const start = spawn ?? this.findSpawn(this.spawnX, this.spawnY);
    this.posX = start.x;
    this.posY = start.y;
    this.yaw = start.yaw ?? 0;
    this.pitch = 0;
    this.applyCamera();
    this.emit();
  }

  public exit(): void {
    if (!this.active) return;
    this.active = false;
    this.mapOpen = false;
    this.keys.clear();
    this.currentSpeed = 0;
    if (document.pointerLockElement === this.domElement) {
      document.exitPointerLock();
    }
    this.controls.enabled = true;
    this.marker.visible = false;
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
      this.camera.fov = 68;
      this.camera.updateProjectionMatrix();
      this.applyCamera();
    }
    this.emit();
  }

  public toggleMap(): void {
    this.setMapOpen(!this.mapOpen);
  }

  public update(dt: number): void {
    if (this.active && this.mapOpen) {
      this.placeDomMarker();
      this.currentSpeed = 0;
      return;
    }
    if (!this.active || this.mapOpen) {
      this.currentSpeed = 0;
      return;
    }

    const forward = (this.keys.has('w') || this.keys.has('arrowup') ? 1 : 0) - (this.keys.has('s') || this.keys.has('arrowdown') ? 1 : 0);
    const strafe = (this.keys.has('d') || this.keys.has('arrowright') ? 1 : 0) - (this.keys.has('a') || this.keys.has('arrowleft') ? 1 : 0);
    if (forward === 0 && strafe === 0) {
      this.currentSpeed = 0;
      return;
    }

    const speed = this.keys.has('shift') ? RUN_SPEED : WALK_SPEED;
    const len = Math.hypot(forward, strafe) || 1;
    const fx = -Math.sin(this.yaw);
    const fy = Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const ry = Math.sin(this.yaw);
    const dx = ((fx * forward + rx * strafe) / len) * speed * dt;
    const dy = ((fy * forward + ry * strafe) / len) * speed * dt;
    this.currentSpeed = speed;

    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 0.25));
    const sx = dx / steps;
    const sy = dy / steps;
    for (let i = 0; i < steps; i += 1) {
      this.tryMove(sx, sy);
    }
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

  private findSpawn(x: number, y: number): { x: number; y: number; yaw: number } {
    if (!this.blocked(x, y)) return { x, y, yaw: 0 };
    for (let radius = 2; radius <= 80; radius += 2) {
      for (let i = 0; i < 16; i += 1) {
        const a = (i / 16) * Math.PI * 2;
        const sx = x + Math.cos(a) * radius;
        const sy = y + Math.sin(a) * radius;
        if (!this.blocked(sx, sy)) return { x: sx, y: sy, yaw: 0 };
      }
    }
    return { x, y, yaw: 0 };
  }

  private applyCamera(): void {
    this.camera.position.set(this.posX, EYE_HEIGHT, -this.posY);
    const lookX = this.posX - Math.sin(this.yaw) * Math.cos(this.pitch);
    const lookY = EYE_HEIGHT + Math.sin(this.pitch);
    const lookZ = -this.posY - Math.cos(this.yaw) * Math.cos(this.pitch);
    this.camera.lookAt(lookX, lookY, lookZ);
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
    const heading = (-this.yaw * 180) / Math.PI;
    this.markerEl.style.transform = `translate(-50%, -50%) rotate(${heading}deg)`;
  }

  private updateMarker(): void {
    this.marker.position.set(this.posX, 0.4, -this.posY);
    this.marker.rotation.y = -this.yaw;
  }

  public getContractState(): {
    mode: 'explore' | 'map';
    player: { x: number; y: number; heading_deg: number };
    speed_mps: number;
  } {
    const heading = ((-this.yaw * 180) / Math.PI) % 360;
    return {
      mode: this.active && !this.mapOpen ? 'explore' : 'map',
      player: {
        x: Number(this.posX.toFixed(2)),
        y: Number(this.posY.toFixed(2)),
        heading_deg: Number((heading < 0 ? heading + 360 : heading).toFixed(1)),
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
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift'].includes(key)) {
      e.preventDefault();
      this.keys.add(key);
    }
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.key.toLowerCase());
  };

  private readonly handleBlur = (): void => {
    this.keys.clear();
  };

  private readonly handleCanvasClick = (): void => {
    if (!this.active || this.mapOpen) return;
    if (document.pointerLockElement !== this.domElement) {
      this.domElement.requestPointerLock();
    }
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    if (!this.active || this.mapOpen) return;
    if (document.pointerLockElement !== this.domElement) return;
    this.yaw -= e.movementX * LOOK_SENSITIVITY;
    this.pitch -= e.movementY * LOOK_SENSITIVITY;
    const limit = Math.PI * 0.45;
    this.pitch = Math.max(-limit, Math.min(limit, this.pitch));
    this.applyCamera();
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
