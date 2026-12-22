import './styles.css';
import * as THREE from 'three';
import { CampusViewport } from './core/viewport';
import { getRuntimeLodStats, registerLodUpdater, updateRuntimeLod } from './core/runtimeLod';
import { CampusRoadDetailManager, type RoadDetailStats } from './core/roadDetails';
import {CampusVegetationManager, type VegetationStats, type VegetationManifest} from './core/vegetation';
import { getStaticBatchStats } from './core/staticBatch';
import { CampusSceneManager } from './core/sceneLoader';
import { SelectionManager } from './core/selector';
import { LandmarkManager, type LandmarkItem } from './core/landmarks';
import { CampusNavigationManager, type RouteResult } from './core/navigation';
import { RouteRoamingController, type RoamingMode } from './core/roaming';
import { ExploreController } from './core/explore';
import { exportSceneJson, exportSceneToGlb, exportSceneToObj } from './core/exporter';
import { CampusUI } from './ui/panel';
import type { ActiveScenePointer, CampusSceneData, ExtensionPanel, PerformanceMetrics } from './types/scene';

const ACTIVE_SCENE_URL = './data/processed/active_scene.json';
const DEMO_SCENE_URL = './sample/jiulonghu_demo_scene.json';
const FIXTURE_GLB_URL = './tests/fixtures/jiulonghu_mini.glb';
const FALLBACK_PROCESSED: Array<{ glb: string; json?: string }> = [
  {
    glb: './data/processed/seu_jiulonghu_core/campus_scene.glb',
    json: './data/processed/seu_jiulonghu_core/campus_scene.json',
  },
  {
    glb: './data/processed/seu_jiulonghu_core/seu-jiulonghu-core.glb',
    json: './data/processed/seu_jiulonghu_core/campus_scene.json',
  },
  {
    glb: './data/processed/campus_scene.glb',
    json: './data/processed/campus_scene.json',
  },
];

function bootstrap(): void {
  const viewportContainer = document.getElementById('viewport-container') as HTMLElement;

  let ui: CampusUI;
  const viewport = new CampusViewport(viewportContainer, (metrics) => {
    ui?.updateMetrics(metrics);
  });

  const sceneManager = new CampusSceneManager(viewport.scene);
  const vegetation = new CampusVegetationManager(viewport.scene);
  const roadDetails = new CampusRoadDetailManager();
  viewport.scene.add(roadDetails.root);
  registerLodUpdater((cam, mode) => vegetation.updateLod(cam, mode));
  const selector = new SelectionManager(
    viewport.camera,
    viewport.renderer.domElement,
    sceneManager,
    (mesh, meta) => {
      ui.renderSelectedFeature(meta, mesh ? mesh.visible : true);
      // 大地图中点击地标建筑：显示名称并提供「传送到此处」
      if (mesh && meta && meta.category === 'buildings' && explore.isActive() && explore.isMapOpen()) {
        const lm = findLandmarkForFeature(meta.id, meta.name);
        const box = new THREE.Box3().setFromObject(mesh);
        const center = box.getCenter(new THREE.Vector3());
        offerTeleport({
          id: lm?.id ?? meta.id,
          name: lm?.name ?? (meta.name?.trim() || '未命名建筑'),
          x: lm ? lm.anchorPosition.x : center.x,
          y: lm ? -lm.anchorPosition.z : -center.z,
        });
      } else {
        clearTeleportOffer();
      }
    }
  );

  // ---- 大地图快速传送 ----
  interface TeleportTarget {
    id: string;
    name: string;
    x: number;
    y: number;
  }
  let teleportTarget: TeleportTarget | null = null;
  let teleporting = false;
  const teleportFade = document.createElement('div');
  teleportFade.className = 'teleport-fade';
  teleportFade.setAttribute('aria-hidden', 'true');
  document.body.appendChild(teleportFade);

  const clearTeleportOffer = (): void => {
    teleportTarget = null;
    ui?.setTeleportOfferVisible(false);
  };

  const offerTeleport = (target: TeleportTarget): void => {
    teleportTarget = target;
    const spot = explore.findSafeTeleportPoint(target.x, target.y);
    const far = spot !== null && spot.distance > 30;
    ui.showBuildingName(far ? `${target.name}（将传送至最近的校内位置）` : target.name);
    ui.setTeleportOfferVisible(true);
  };

  const findLandmarkForFeature = (id: string | undefined, name: string | undefined): LandmarkItem | undefined => {
    const items = landmarks.getItems();
    return (
      items.find((it) => it.buildingId && id && it.buildingId === id) ??
      items.find((it) => name && it.name === name.trim())
    );
  };

  const wait = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

  const runTeleport = async (): Promise<{ ok: boolean; reason?: string; target?: string; x?: number; y?: number; blocked?: boolean }> => {
    if (teleporting) return { ok: false, reason: '正在传送' };
    if (!teleportTarget) return { ok: false, reason: '未选择地标' };
    if (!explore.isActive()) enterExplore();
    const target = teleportTarget;
    // 先淡出，落点搜索放在黑屏期间进行，避免搜索耗时造成画面卡住
    teleporting = true;
    explore.setInputLocked(true);
    teleportFade.classList.add('active');
    teleportFade.style.transitionDuration = '220ms';
    teleportFade.style.opacity = '1';
    await wait(220);
    const spot = explore.findSafeTeleportPoint(target.x, target.y);
    if (!spot) {
      teleportFade.style.transitionDuration = '280ms';
      teleportFade.style.opacity = '0';
      await wait(280);
      teleportFade.classList.remove('active');
      teleporting = false;
      explore.setInputLocked(false);
      clearTeleportOffer();
      ui.showBuildingName(null);
      selector.clearSelection();
      ui.showToast('附近没有可安全落脚的位置', 'error');
      return { ok: false, reason: '附近没有可安全落脚的位置', target: target.name };
    }
    explore.teleportNear(target.x, target.y);
    explore.setVirtualKeys([]);
    if (explore.isMapOpen()) explore.setMapOpen(false);
    selector.clearSelection();
    ui.showBuildingName(null);
    clearTeleportOffer();
    refreshExploreUi();
    await wait(80);
    teleportFade.style.transitionDuration = '280ms';
    teleportFade.style.opacity = '0';
    await wait(280);
    teleportFade.classList.remove('active');
    teleporting = false;
    explore.setInputLocked(false);
    ui.showToast(
      spot.distance > 30 ? `已传送至「${target.name}」最近的校内位置` : `已传送至「${target.name}」附近`
    );
    return {
      ok: true,
      target: target.name,
      x: Number(spot.x.toFixed(2)),
      y: Number(spot.y.toFixed(2)),
      blocked: explore.isBlockedAt(spot.x, spot.y),
    };
  };

  const focusLandmark = (item: LandmarkItem): void => {
    if (explore.isActive() && explore.isMapOpen()) {
      offerTeleport({ id: item.id, name: item.name, x: item.anchorPosition.x, y: -item.anchorPosition.z });
      return;
    }
    if (item.mesh) {
      selector.selectMesh(item.mesh);
      viewport.focusObject(item.mesh);
    } else {
      selector.clearSelection();
      viewport.focusPoint(item.anchorPosition, 140);
    }
    ui.showToast(`已定位地标：${item.name}`);
  };

  const landmarks = new LandmarkManager(viewport.scene, focusLandmark);
  const navigation = new CampusNavigationManager(viewport.scene);
  const roaming = new RouteRoamingController(
    viewport.scene,
    viewport.camera,
    viewport.controls,
    (state) => ui?.updateRoamingState(state),
    (landmarkId) => landmarks.setHighlighted(landmarkId)
  );
  viewport.addFrameListener((dt) => roaming.update(dt));
  viewport.renderer.domElement.addEventListener('pointerdown', () => {
    if (roaming.isPlaying()) roaming.pause();
  });

  const hud = document.createElement('div');
  hud.className = 'explore-hud';
  hud.hidden = true;
  viewportContainer.appendChild(hud);

  const refreshExploreUi = (): void => {
    const state = explore.getState();
    const exploreBtn = document.getElementById('btn-explore');
    const mapBtn = document.getElementById('btn-bigmap');
    if (exploreBtn) exploreBtn.textContent = state.active && !state.mapOpen ? '探索中' : '第三人称探索';
    if (mapBtn) mapBtn.textContent = state.mapOpen ? '返回探索 (M)' : '大地图 (M)';
    selector.setEnabled(!state.active || state.mapOpen);
    landmarks.setLabelsInteractive(state.active && state.mapOpen);
    if (!(state.active && state.mapOpen)) clearTeleportOffer();
    hud.hidden = !state.active || state.mapOpen;
    viewport.lighting.setExploreSky(state.active && !state.mapOpen);
    hud.textContent = state.pointerLocked
      ? 'WASD 移动 · Shift 奔跑 · 空格 跳跃 · 鼠标转视角 · 滚轮缩放 · M 大地图（Esc 解锁鼠标）'
      : '左键拖拽或双击锁定鼠标转视角 · 滚轮缩放 · WASD 移动 · Shift 奔跑 · 空格 跳跃 · M 大地图';
  };

  const explore = new ExploreController(
    viewport.camera,
    viewport.controls,
    viewport.scene,
    viewport.renderer.domElement,
    () => refreshExploreUi()
  );
  viewport.addFrameListener((dt) => {
    explore.update(dt);
    const ex = explore.getState();
    updateRuntimeLod(viewport.camera, ex.active && !ex.mapOpen ? 'explore' : 'overview');
  });

  let vegetationManifest: VegetationManifest | null = null;
  let enteredExploreOnce = false;
  const enterExplore = (): void => {
    roaming.stop();
    if (!roadDetailsFromGlb) {
      roadDetails.buildFromSceneData(sceneManager.currentSceneData);
    }
    if (vegetationManifest) {
      vegetation.buildFromManifest(vegetationManifest, viewport.camera);
    } else {
      vegetation.buildFromSceneData(sceneManager.currentSceneData, viewport.camera);
    }
    explore.setSceneData(sceneManager.currentSceneData);
    explore.setGroundObjects([sceneManager.root, roadDetails.root, ...viewport.scene.children.filter((o) => o.name === '__ground__' || (o as { geometry?: { type?: string } }).geometry?.type === 'PlaneGeometry')]);
    explore.setTrunkColliders(vegetation.getTrunkColliders());
    explore.enter();
    enteredExploreOnce = true;
  };

  let roadDetailsFromGlb = false;
  const loadRoadDetailsGlb = async (): Promise<void> => {
    const ok = await roadDetails.tryLoadRoadDetailsGlb('./data/processed/road_details.glb');
    if (ok) {
      roadDetailsFromGlb = true;
      sceneManager.setLayerVisible('roads', false);
      explore.setGroundObjects([sceneManager.root, roadDetails.root, ...viewport.scene.children.filter((o) => o.name === '__ground__' || (o as { geometry?: { type?: string } }).geometry?.type === 'PlaneGeometry')]);
    }
  };

  const loadVegetationManifest = async (): Promise<void> => {
    try {
      const resp = await fetch('./data/processed/vegetation.json');
      if (!resp.ok) return;
      const data = (await resp.json()) as VegetationManifest;
      if (data && Array.isArray(data.instances) && data.instances.length > 0) {
        vegetationManifest = data;
        vegetation.buildFromManifest(data, viewport.camera);
        explore.setTrunkColliders(vegetation.getTrunkColliders());
        const ex = explore.getState();
        updateRuntimeLod(viewport.camera, ex.active && !ex.mapOpen ? 'explore' : 'overview');
      }
    } catch {
      // 回退到基于场景数据的程序化植被分布
    }
  };

  const loadCollisionWalkable = async (): Promise<void> => {
    try {
      const resp = await fetch('./data/processed/collision_walkable.json');
      if (!resp.ok) return;
      const data = await resp.json();
      explore.setCollisionData(data);
    } catch {
      // 碰撞文件缺失时退回场景建筑轮廓
    }
  };

  const refreshAfterLoad = (summary: ReturnType<CampusSceneManager['loadSceneJson']>): void => {
    void refreshAfterLoadAsync(summary);
  };

  const refreshAfterLoadAsync = async (summary: ReturnType<CampusSceneManager['loadSceneJson']>): Promise<void> => {
    viewport.setMetricsContext(summary.loadTimeMs, summary.totalEntities, summary.totalMeshes);
    viewport.fitToObject(sceneManager.root);
    const items = landmarks.rebuild(
      sceneManager.getPickableMeshes(),
      sceneManager.currentSceneData?.landmarks,
      sceneManager.currentSceneData?.campus_boundary?.gates
    );
    ui.updateSceneSummary(summary);
    ui.updateLandmarks(items);
    const navPlaces = navigation.loadFromSceneData(sceneManager.currentSceneData);
    ui.updateNavPlaces(navPlaces);
    ui.renderRouteResult(null);
    explore.setSceneData(sceneManager.currentSceneData);
    await Promise.all([loadCollisionWalkable(), loadVegetationManifest(), loadRoadDetailsGlb()]);
    if (!enteredExploreOnce) {
      enterExplore();
    } else if (explore.isActive()) {
      explore.enter();
    }
  };

  const loadUrlWithFeedback = async (
    url: string,
    silentError = false,
    companionJsonUrl?: string
  ): Promise<boolean> => {
    try {
      selector.clearSelection();
      const summary = await sceneManager.loadFromUrl(url);

      // 若主文件为 .glb 且提供配套 campus_scene.json，则补充 v0.2 campus_boundary 与 landmarks
      if (summary.sourceType === 'glb' && companionJsonUrl) {
        try {
          const resp = await fetch(companionJsonUrl);
          if (resp.ok) {
            const companion = (await resp.json()) as CampusSceneData;
            const boundaryCount = sceneManager.attachCompanionSceneData(companion);
            summary.counts.boundary = boundaryCount;
            summary.sceneName = companion.name || summary.sceneName;
            summary.schemaVersion = companion.schema_version;
          }
        } catch {
          // 配套 JSON 缺失时不阻断主模型显示
        }
      }

      refreshAfterLoad(summary);
      ui.showToast(
        `已加载：${summary.sceneName}（${summary.totalObjects} 个要素，${landmarks.getItems().length} 处地标，耗时 ${Math.round(summary.loadTimeMs)} ms）`
      );
      return true;
    } catch (err) {
      if (!silentError) {
        ui.showToast(err instanceof Error ? err.message : '加载场景失败', 'error');
      }
      return false;
    }
  };

  const loadFromActivePointer = async (): Promise<boolean> => {
    try {
      const resp = await fetch(ACTIVE_SCENE_URL);
      if (!resp.ok) return false;
      const ptr = (await resp.json()) as ActiveScenePointer;
      const glbUrl = ptr.glb ? `./data/processed/${ptr.glb.replace(/^\/+/, '')}` : undefined;
      const jsonUrl = ptr.scene_json ? `./data/processed/${ptr.scene_json.replace(/^\/+/, '')}` : undefined;
      if (glbUrl) {
        return await loadUrlWithFeedback(glbUrl, true, jsonUrl);
      }
      if (jsonUrl) {
        return await loadUrlWithFeedback(jsonUrl, true);
      }
      return false;
    } catch {
      return false;
    }
  };

  const loadProcessedAssets = async (silent = false): Promise<boolean> => {
    if (await loadFromActivePointer()) return true;
    for (const pair of FALLBACK_PROCESSED) {
      if (await loadUrlWithFeedback(pair.glb, true, pair.json)) return true;
      if (pair.json && (await loadUrlWithFeedback(pair.json, true))) return true;
    }
    if (!silent) {
      ui.showToast('未在 /workspace/campus-3d/data/processed/ 找到 active_scene.json 或有效场景资产。', 'error');
    }
    return false;
  };

  ui = new CampusUI({
    onImportFile: async (file) => {
      try {
        selector.clearSelection();
        const summary = await sceneManager.loadFromFile(file);
        refreshAfterLoad(summary);
        ui.showToast(`已导入：${file.name}（共 ${summary.totalObjects} 个要素）`);
      } catch (err) {
        ui.showToast(err instanceof Error ? err.message : '文件导入失败', 'error');
      }
    },
    onLoadDefaultScene: () => {
      void loadUrlWithFeedback(DEMO_SCENE_URL);
    },
    onLoadProcessedGlb: () => {
      void loadProcessedAssets(false);
    },
    onExportGlb: async () => {
      try {
        await exportSceneToGlb(sceneManager.root, 'jiulonghu_campus');
        ui.showToast('已导出 GLB 模型（jiulonghu_campus.glb）');
      } catch (err) {
        ui.showToast(err instanceof Error ? err.message : 'GLB 导出失败', 'error');
      }
    },
    onExportObj: () => {
      try {
        exportSceneToObj(sceneManager.root, 'jiulonghu_campus');
        ui.showToast('已导出 OBJ 模型（jiulonghu_campus.obj）');
      } catch (err) {
        ui.showToast(err instanceof Error ? err.message : 'OBJ 导出失败', 'error');
      }
    },
    onExportJson: () => {
      try {
        exportSceneJson(sceneManager.currentSceneData, 'campus_scene_edited');
        ui.showToast('已导出编辑后的场景契约（campus_scene_edited.json）');
      } catch (err) {
        ui.showToast(err instanceof Error ? err.message : 'JSON 导出失败', 'error');
      }
    },
    onToggleLayer: (category, visible) => {
      sceneManager.setLayerVisible(category, visible);
      if (category === 'green') {
        vegetation.setVisible(visible);
        roadDetails.setInfillVisible(visible);
      } else if (category === 'roads') {
        roadDetails.setRoadsVisible(visible);
        if (roadDetailsFromGlb) sceneManager.setLayerVisible('roads', false);
      }
    },
    onCameraPreset: (preset) => {
      viewport.setViewPreset(preset);
    },
    onResetView: () => {
      viewport.fitToObject(sceneManager.root);
    },
    onFocusSelected: () => {
      const mesh = selector.getSelectedMesh();
      if (mesh) viewport.focusObject(mesh);
    },
    onLightingPreset: (presetId) => {
      const p = viewport.lighting.applyPreset(presetId);
      ui.syncLightingSliders(p.elevationDeg, p.azimuthDeg);
    },
    onSunAngleChange: (elevation, azimuth) => {
      viewport.lighting.setSunAngles(elevation, azimuth);
    },
    onToggleShadows: (enabled) => {
      viewport.setShadowsEnabled(enabled);
    },
    onToggleHelpers: (grid, axes) => {
      viewport.setHelpersVisible(grid, axes);
    },
    onUpdateHeight: (height) => {
      selector.updateSelectedHeight(height);
    },
    onUpdateMaterial: (presetId, customColor) => {
      selector.updateSelectedMaterial(presetId, customColor);
    },
    onToggleSelectedVisible: (visible) => {
      selector.setSelectedVisible(visible);
    },
    onLandmarkModeChange: (mode) => {
      landmarks.applyMode(mode);
    },
    onFocusLandmark: focusLandmark,
    onPlanRoute: (start, end) => {
      try {
        const route = navigation.planRoute(start, end);
        ui.renderRouteResult(route);
        roaming.setRoute(route, landmarks.getItems());
        viewport.fitToPoints(route.pointsYUp);
        ui.showToast(`路径已规划：${route.start.name} → ${route.end.name}（约 ${route.totalDistanceM} 米）`);
      } catch (err) {
        ui.showToast(err instanceof Error ? err.message : '路径规划失败', 'error');
      }
    },
    onClearRoute: () => {
      roaming.setRoute(null, []);
      navigation.clearRoute();
      ui.showToast('已清除导航路径');
    },
    onRoamToggle: () => roaming.togglePlay(),
    onRoamStop: () => {
      roaming.stop();
      viewport.fitToObject(navigation.routeGroup);
    },
    onRoamModeChange: (mode) => roaming.setMode(mode),
    onRoamSpeedChange: (speed) => roaming.setSpeed(speed),
    onRoamSeek: (progress) => roaming.seek(progress),
    onClearSelection: () => selector.clearSelection(),
  });
  ui.setTeleportHandler(() => {
    void runTeleport();
  });

  document.getElementById('btn-explore')?.addEventListener('click', () => {
    if (!explore.isActive()) enterExplore();
  });
  document.getElementById('btn-bigmap')?.addEventListener('click', () => {
    if (!explore.isActive()) enterExplore();
    explore.toggleMap();
  });
  document.getElementById('btn-map-mode')?.addEventListener('click', () => {
    if (!explore.isActive()) enterExplore();
    else if (explore.isMapOpen()) explore.setMapOpen(false);
    refreshExploreUi();
  });
  window.addEventListener('keydown', (e) => {
    if (explore.isInputLocked()) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' && explore.isMapOpen()) {
      // 传送卡片打开时，Esc 先只关闭卡片
      if (teleportTarget) {
        clearTeleportOffer();
        ui.showBuildingName(null);
        selector.clearSelection();
        return;
      }
      explore.setMapOpen(false);
    }
    if (explore.isMapOpen() && e.key.toLowerCase() === 'm' && teleporting) return;
  });

  const api = {
    getMetrics: (): PerformanceMetrics => viewport.getMetrics(),
    getRuntimeLodStats: () => getRuntimeLodStats(),
    getStaticBatchStats: () => getStaticBatchStats(),
    getVegetationStats: (): VegetationStats => vegetation.getStats(),
    getRoadDetailStats: (): RoadDetailStats => roadDetails.getStats(),
    getLandmarks: (): Array<{ id: string; name: string; isMajor: boolean; buildingId?: string | null }> =>
      landmarks.getItems().map(({ id, name, isMajor, buildingId }) => ({ id, name, isMajor, buildingId })),
    registerExtensionPanel: (ext: ExtensionPanel): void => ui.registerExtensionPanel(ext),
    loadUrl: (url: string, companionJson?: string): Promise<boolean> =>
      loadUrlWithFeedback(url, false, companionJson),
    planRoute: (_start: string, _end: string): RouteResult => {
      roaming.setRoute(null, []);
      navigation.clearRoute();
      ui.renderRouteResult(null);
      throw new Error('探索模式已关闭路径规划');
    },
    clearRoute: (): void => {
      roaming.setRoute(null, []);
      navigation.clearRoute();
      ui.renderRouteResult(null);
    },
    startRoaming: (_mode: RoamingMode = 'follow', _speed = 1): void => {
      roaming.stop();
    },
    stopRoaming: (): void => roaming.stop(),
    startWalkthrough: (_mode: RoamingMode = 'follow', _speed = 1): void => {
      roaming.stop();
    },
    stopWalkthrough: (): void => roaming.stop(),
    getWalkthroughState: () => roaming.getState(),
    startExplore: (): void => enterExplore(),
    stopExplore: (): void => {
      explore.exit();
      viewport.fitToObject(sceneManager.root);
      refreshExploreUi();
    },
    toggleBigMap: (): void => {
      if (!explore.isActive()) enterExplore();
      explore.toggleMap();
    },
    getExploreState: () => ({ ...explore.getState(), collisionSource: explore.getCollisionSource() }),
    getCollisionDebug: () => explore.getCollisionDebug(),
    sampleGroundAt: (x: number, y: number, refZ?: number) => explore.sampleGroundAt(x, y, refZ),
    toggleSettings: (): void => ui.toggleSettings(),
    setSettingsOpen: (open: boolean): void => ui.setSettingsOpen(open),
    isSettingsOpen: (): boolean => ui.isSettingsOpen(),
    getContractState: () => explore.getContractState(),
    rotateExploreCamera: (dYawRad: number, dPitchRad: number): void => explore.rotateCamera(dYawRad, dPitchRad),
    zoomExploreCamera: (deltaDist: number): void => explore.zoomCamera(deltaDist),
    setExploreCameraDistance: (dist: number): void => explore.setCameraDistance(dist),
    triggerExploreJump: (): boolean => explore.triggerJump(),
    setExploreKeys: (keys: string[]): void => explore.setVirtualKeys(keys),
    teleportExplore: (x: number, y: number, yaw?: number): void => explore.teleport(x, y, yaw),
    selectTeleportLandmark: (idOrName: string): boolean => {
      const item = landmarks.getItems().find((it) => it.id === idOrName || it.name === idOrName);
      if (!item || !explore.isActive() || !explore.isMapOpen()) return false;
      offerTeleport({ id: item.id, name: item.name, x: item.anchorPosition.x, y: -item.anchorPosition.z });
      return true;
    },
    confirmTeleport: () => runTeleport(),
    previewTeleportSpot: (idOrName: string) => {
      const item = landmarks.getItems().find((it) => it.id === idOrName || it.name === idOrName);
      if (!item) return null;
      return explore.findSafeTeleportSpot(item.anchorPosition.x, -item.anchorPosition.z);
    },
    isBlockedAt: (x: number, y: number): boolean => explore.isBlockedAt(x, y),
    getTeleportTargets: () =>
      landmarks.getItems().map((it) => ({ id: it.id, name: it.name, x: it.anchorPosition.x, y: -it.anchorPosition.z })),
    get mode() { return explore.getContractState().mode; },
    get player() { return explore.getContractState().player; },
    get camera() { return explore.getContractState().camera; },
    get speed_mps() { return explore.getContractState().speed_mps; },
  };
  (window as unknown as { __CAMPUS3D_APP__: typeof api }).__CAMPUS3D_APP__ = api;

  // v0.2 默认加载链：active_scene.json -> data/processed/ 产物 -> 测试样例 -> 内置示意样例
  void (async () => {
    if (await loadProcessedAssets(true)) return;
    if (await loadUrlWithFeedback(FIXTURE_GLB_URL, true)) return;
    await loadUrlWithFeedback(DEMO_SCENE_URL);
  })();
}

bootstrap();
