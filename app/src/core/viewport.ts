import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import type { PerformanceMetrics } from '../types/scene';
import { LightingManager } from './lighting';
import { ensureMetricUVs, pbrTextureLibrary } from './textures';

export type CameraViewPreset = 'perspective' | 'top' | 'south' | 'north' | 'east' | 'west';

export class CampusViewport {
  public readonly container: HTMLElement;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly renderer: THREE.WebGLRenderer;
  public readonly labelRenderer: CSS2DRenderer;
  public readonly controls: OrbitControls;
  public readonly lighting: LightingManager;

  private readonly gridHelper: THREE.GridHelper;
  private readonly axesHelper: THREE.AxesHelper;
  private readonly groundPlane: THREE.Mesh;

  private rafId = 0;
  private frameCount = 0;
  private lastFpsSample = performance.now();
  private lastFrameTime = performance.now();
  private frameListeners: Array<(dt: number) => void> = [];
  private currentFps = 60;
  private lastLoadTimeMs = 0;
  private objectCount = 0;
  private meshCount = 0;
  private onMetrics?: (metrics: PerformanceMetrics) => void;

  private sceneCenter = new THREE.Vector3(0, 0, 0);
  private sceneRadius = 260;

  constructor(container: HTMLElement, onMetrics?: (metrics: PerformanceMetrics) => void) {
    this.container = container;
    this.onMetrics = onMetrics;

    this.scene = new THREE.Scene();

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    this.camera = new THREE.PerspectiveCamera(48, width / height, 0.5, 12000);
    this.camera.position.set(220, 210, 260);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setSize(width, height);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    pbrTextureLibrary.setMaxAnisotropy(this.renderer.capabilities.getMaxAnisotropy());
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const fallbackEnvRT = pmrem.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = fallbackEnvRT.texture;
    this.scene.environmentIntensity = 0.72;
    pmrem.dispose();
    this.loadSunnyHdriEnvironment(fallbackEnvRT);
    container.appendChild(this.renderer.domElement);

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.setSize(width, height);
    this.labelRenderer.domElement.style.position = 'absolute';
    this.labelRenderer.domElement.style.top = '0';
    this.labelRenderer.domElement.style.left = '0';
    this.labelRenderer.domElement.style.pointerEvents = 'none';
    container.appendChild(this.labelRenderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 4500;
    this.controls.screenSpacePanning = false;
    // 主流地图交互：默认左键拖动平移，按住 Ctrl + 左键拖动旋转视角（右键亦可旋转）
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.PAN,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.ROTATE,
    };
    this.renderer.domElement.style.cursor = 'grab';
    window.addEventListener('keydown', this.handleKeyChange);
    window.addEventListener('keyup', this.handleKeyChange);
    window.addEventListener('blur', this.handleWindowBlur);
    this.renderer.domElement.addEventListener('pointerdown', this.handleCanvasPointerDown, true);

    this.lighting = new LightingManager(this.scene);

    // 地面底板（接收阴影，叠加浅色广场石材铺装微肌理，Y=-0.08 避免与道路/水体/绿地 z-fighting）
    const groundGeo = new THREE.PlaneGeometry(4000, 4000);
    groundGeo.rotateX(-Math.PI / 2);
    groundGeo.deleteAttribute('uv');
    ensureMetricUVs(groundGeo);
    const paving = pbrTextureLibrary.getSet('plaza_stone_paving');
    const groundMat = new THREE.MeshStandardMaterial({
      color: 0xdce2e8,
      normalMap: paving.normalMap,
      normalScale: new THREE.Vector2(0.18, 0.18),
      roughness: 0.98,
      metalness: 0.0,
      envMapIntensity: 0.22,
    });
    this.groundPlane = new THREE.Mesh(groundGeo, groundMat);
    this.groundPlane.position.y = -0.08;
    this.groundPlane.receiveShadow = true;
    this.groundPlane.name = '__ground__';
    this.scene.add(this.groundPlane);

    // 网格与坐标轴辅助（遵循 Y-up：红+X东，绿+Y天，蓝+Z南/-Z北）
    this.gridHelper = new THREE.GridHelper(1200, 60, 0x8ea0b5, 0xc3ceda);
    this.gridHelper.position.y = -0.04;
    // 辅助显示：地面网格与坐标轴默认隐藏（界面不再提供开关）
    this.gridHelper.visible = false;
    this.scene.add(this.gridHelper);

    this.axesHelper = new THREE.AxesHelper(60);
    this.axesHelper.position.set(0, 0.2, 0);
    this.axesHelper.visible = false;
    this.scene.add(this.axesHelper);

    window.addEventListener('resize', this.handleResize);
    this.animate();
  }

  public setHelpersVisible(grid: boolean, axes: boolean): void {
    this.gridHelper.visible = grid;
    this.axesHelper.visible = axes;
  }

  public setShadowsEnabled(enabled: boolean): void {
    this.renderer.shadowMap.enabled = enabled;
    this.lighting.setShadowsEnabled(enabled);
    this.renderer.shadowMap.needsUpdate = true;
  }

  public setMetricsContext(loadTimeMs: number, objectCount: number, meshCount?: number): void {
    this.lastLoadTimeMs = loadTimeMs;
    this.objectCount = objectCount;
    this.meshCount = meshCount ?? objectCount;
  }

  public fitToObject(target: THREE.Object3D): void {
    const box = new THREE.Box3().setFromObject(target);
    if (box.isEmpty()) {
      this.sceneCenter.set(0, 0, 0);
      this.sceneRadius = 260;
      this.setViewPreset('perspective');
      return;
    }
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    this.sceneCenter.copy(sphere.center);
    this.sceneRadius = Math.max(sphere.radius, 30);

    this.lighting.fitShadowBounds(this.sceneRadius, this.sceneCenter);
    this.setViewPreset('perspective');
  }

  public focusObject(target: THREE.Object3D): void {
    this.focusObjects([target]);
  }

  public focusObjects(targets: THREE.Object3D[]): void {
    if (targets.length === 0) return;
    const box = new THREE.Box3();
    for (const target of targets) {
      box.expandByObject(target);
    }
    if (box.isEmpty()) return;
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const dist = Math.max(sphere.radius * 2.8, 35);
    this.controls.target.copy(sphere.center);
    this.camera.position.set(
      sphere.center.x + dist * 0.7,
      sphere.center.y + dist * 0.75,
      sphere.center.z + dist * 0.7
    );
    this.controls.update();
  }

  public fitToPoints(points: THREE.Vector3[]): void {
    if (points.length === 0) return;
    const box = new THREE.Box3();
    for (const pt of points) box.expandByPoint(pt);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const dist = Math.max(sphere.radius * 2.1, 140);
    this.controls.target.copy(sphere.center);
    this.camera.position.set(
      sphere.center.x + dist * 0.55,
      sphere.center.y + dist * 0.85,
      sphere.center.z + dist * 0.65
    );
    this.controls.update();
  }

  public focusPoint(point: THREE.Vector3, dist = 120): void {
    this.controls.target.copy(point);
    this.camera.position.set(point.x + dist * 0.65, point.y + dist * 0.72, point.z + dist * 0.68);
    this.controls.update();
  }

  public setViewPreset(preset: CameraViewPreset): void {
    const c = this.sceneCenter;
    const dist = this.sceneRadius * 1.65;
    this.controls.target.copy(c);

    switch (preset) {
      case 'perspective':
        this.camera.position.set(c.x + dist * 0.65, c.y + dist * 0.62, c.z + dist * 0.78);
        break;
      case 'top':
        // 俯视（保持屏幕上方为正北 -Z）
        this.camera.position.set(c.x, c.y + dist * 1.55, c.z + 0.01);
        break;
      case 'south':
        // 从正南（+Z）望向正北（-Z）
        this.camera.position.set(c.x, c.y + dist * 0.35, c.z + dist * 1.25);
        break;
      case 'north':
        this.camera.position.set(c.x, c.y + dist * 0.35, c.z - dist * 1.25);
        break;
      case 'east':
        this.camera.position.set(c.x + dist * 1.25, c.y + dist * 0.35, c.z);
        break;
      case 'west':
        this.camera.position.set(c.x - dist * 1.25, c.y + dist * 0.35, c.z);
        break;
    }
    this.controls.update();
  }

  public addFrameListener(fn: (dt: number) => void): void {
    this.frameListeners.push(fn);
  }

  public getMetrics(): PerformanceMetrics {
    return {
      fps: Math.round(this.currentFps),
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      loadTimeMs: Math.round(this.lastLoadTimeMs),
      objectCount: this.objectCount,
      entityCount: this.objectCount,
      meshCount: this.meshCount,
    };
  }

  private setRotateMode(rotating: boolean): void {
    this.controls.mouseButtons.LEFT = rotating ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    this.renderer.domElement.style.cursor = rotating ? 'move' : 'grab';
  }

  private readonly handleKeyChange = (e: KeyboardEvent): void => {
    this.setRotateMode(e.ctrlKey);
  };

  private readonly handleWindowBlur = (): void => {
    this.setRotateMode(false);
  };

  private readonly handleCanvasPointerDown = (e: PointerEvent): void => {
    this.setRotateMode(e.ctrlKey);
  };

  private readonly handleResize = (): void => {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.labelRenderer.setSize(width, height);
  };

  private readonly animate = (): void => {
    this.rafId = requestAnimationFrame(this.animate);
    const frameNow = performance.now();
    const dt = Math.min(0.1, Math.max(0.001, (frameNow - this.lastFrameTime) / 1000));
    this.lastFrameTime = frameNow;
    for (const listener of this.frameListeners) {
      listener(dt);
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.labelRenderer.render(this.scene, this.camera);

    this.frameCount += 1;
    const now = performance.now();
    if (now - this.lastFpsSample >= 500) {
      this.currentFps = (this.frameCount * 1000) / (now - this.lastFpsSample);
      this.frameCount = 0;
      this.lastFpsSample = now;
      this.onMetrics?.(this.getMetrics());
    }
  };

  private loadSunnyHdriEnvironment(fallbackRT: THREE.WebGLRenderTarget): void {
    const rgbeLoader = new RGBELoader();
    rgbeLoader.load(
      './data/textures/hdri/noon_grass_1k.hdr',
      (hdr) => {
        hdr.mapping = THREE.EquirectangularReflectionMapping;
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        pmrem.compileEquirectangularShader();
        const hdriRT = pmrem.fromEquirectangular(hdr);
        this.scene.environment = hdriRT.texture;
        hdr.dispose();
        pmrem.dispose();
        fallbackRT.dispose();
      },
      undefined,
      () => {
        // 加载失败时静默保留 RoomEnvironment 兜底
      }
    );
  }

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyChange);
    window.removeEventListener('keyup', this.handleKeyChange);
    window.removeEventListener('blur', this.handleWindowBlur);
    this.renderer.domElement.removeEventListener('pointerdown', this.handleCanvasPointerDown, true);
    this.controls.dispose();
    this.renderer.dispose();
  }
}
