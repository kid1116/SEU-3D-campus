import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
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

const BASE_SPEED_MPS = 26; // 1x 预览速度（约 26 m/s，1 公里路径约 38 秒流畅走完）

export class RouteRoamingController {
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly markerGroup: THREE.Group;
  private readonly onStateChange: (state: RoamingState) => void;
  private readonly onHighlightLandmark: (landmarkId: string | null) => void;

  private curve: THREE.CatmullRomCurve3 | null = null;
  private totalLengthM = 0;
  private landmarks: LandmarkItem[] = [];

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

  public setRoute(route: RouteResult | null, landmarks: LandmarkItem[]): void {
    this.stop(false);
    this.landmarks = landmarks;

    if (!route || route.pointsYUp.length < 2) {
      this.curve = null;
      this.totalLengthM = 0;
      this.emitState();
      return;
    }

    // 去重过近点，保证 CatmullRomCurve3 切线平滑无抖动
    const deduped: THREE.Vector3[] = [];
    for (const p of route.pointsYUp) {
      if (deduped.length === 0 || deduped[deduped.length - 1].distanceTo(p) > 0.5) {
        deduped.push(p.clone());
      }
    }
    if (deduped.length < 2) {
      this.curve = null;
      this.totalLengthM = 0;
      this.emitState();
      return;
    }

    this.curve = new THREE.CatmullRomCurve3(deduped, false, 'centripetal', 0.2);
    this.totalLengthM = Math.max(this.curve.getLength(), route.totalDistanceM, 1);
    this.progress = 0;
    this.cameraInitialized = false;
    this.emitState();
  }

  public play(): void {
    if (!this.curve) return;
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
    if (this.curve && (this.playing || this.progress > 0)) {
      this.applyCameraAt(this.progress, 1);
    }
    this.emitState();
  }

  public setSpeed(speed: number): void {
    this.speed = Math.max(0.5, Math.min(10, speed));
    this.emitState();
  }

  public seek(progress: number): void {
    if (!this.curve) return;
    this.progress = Math.max(0, Math.min(1, progress));
    this.markerGroup.visible = this.mode === 'follow';
    this.applyCameraAt(this.progress, 1);
    this.emitState();
  }

  public getState(): RoamingState {
    const pos = this.curve ? this.curve.getPointAt(this.progress) : null;
    const tangent = this.curve ? this.curve.getTangentAt(this.progress).setY(0).normalize() : null;
    const aheadLandmark = pos && tangent ? this.findAheadLandmark(pos, tangent) : null;
    return {
      hasRoute: Boolean(this.curve),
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
    if (!this.playing || !this.curve) return;
    const step = (BASE_SPEED_MPS * this.speed * dt) / this.totalLengthM;
    this.progress = Math.min(1, this.progress + step);

    const alpha = 1 - Math.exp(-7.5 * dt);
    this.applyCameraAt(this.progress, alpha);

    if (this.progress >= 1) {
      this.playing = false;
    }
    this.emitState();
  }

  private applyCameraAt(t: number, smoothAlpha: number): void {
    if (!this.curve) return;
    const pos = this.curve.getPointAt(t);
    const tangent = this.curve.getTangentAt(t).setY(0);
    if (tangent.lengthSq() < 1e-6) {
      tangent.set(0, 0, -1);
    } else {
      tangent.normalize();
    }

    // 更新移动光球位置与朝向
    this.markerGroup.position.set(pos.x, pos.y, pos.z);
    this.markerGroup.lookAt(pos.x + tangent.x * 10, pos.y, pos.z + tangent.z * 10);

    const desiredCamPos = new THREE.Vector3();
    const desiredLookAt = new THREE.Vector3();

    if (this.mode === 'first-person') {
      desiredCamPos.set(pos.x, 2.0, pos.z);
      desiredLookAt.set(pos.x + tangent.x * 28, 2.0, pos.z + tangent.z * 28);
    } else {
      desiredCamPos.set(pos.x - tangent.x * 36, 26, pos.z - tangent.z * 36);
      desiredLookAt.set(pos.x + tangent.x * 20, 4, pos.z + tangent.z * 20);
    }

    if (!this.cameraInitialized || smoothAlpha >= 0.99) {
      this.smoothCamPos.copy(desiredCamPos);
      this.smoothLookAt.copy(desiredLookAt);
      this.cameraInitialized = true;
    } else {
      this.smoothCamPos.lerp(desiredCamPos, smoothAlpha);
      this.smoothLookAt.lerp(desiredLookAt, smoothAlpha);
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
    const pos = this.curve ? this.curve.getPointAt(this.progress) : null;
    const tangent = this.curve ? this.curve.getTangentAt(this.progress).setY(0).normalize() : null;
    const aheadLandmark = pos && tangent ? this.findAheadLandmark(pos, tangent) : null;
    this.onStateChange({
      hasRoute: Boolean(this.curve),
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
