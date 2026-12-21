import './styles.css';
import { CampusViewport } from './core/viewport';
import { CampusSceneManager } from './core/sceneLoader';
import { SelectionManager } from './core/selector';
import { LandmarkManager, type LandmarkItem } from './core/landmarks';
import { CampusNavigationManager, type RouteResult } from './core/navigation';
import { RouteRoamingController, type RoamingMode } from './core/roaming';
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
  const selector = new SelectionManager(
    viewport.camera,
    viewport.renderer.domElement,
    sceneManager,
    (mesh, meta) => {
      ui.renderSelectedFeature(meta, mesh ? mesh.visible : true);
    }
  );

  const focusLandmark = (item: LandmarkItem): void => {
    if (item.mesh) {
      selector.selectMesh(item.mesh);
      viewport.focusObjects(selector.getSelectedMeshes());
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

  const refreshAfterLoad = (summary: ReturnType<CampusSceneManager['loadSceneJson']>): void => {
    viewport.setMetricsContext(summary.loadTimeMs, summary.totalEntities, summary.totalMeshes);
    viewport.fitToObject(sceneManager.root);
    const items = landmarks.rebuild(
      sceneManager.getPickableMeshes(),
      sceneManager.currentSceneData?.landmarks,
      sceneManager.currentSceneData?.campus_boundary?.gates
    );
    roaming.setSceneData(sceneManager.currentSceneData);
    ui.updateSceneSummary(summary);
    ui.updateLandmarks(items);
    const navPlaces = navigation.loadFromSceneData(sceneManager.currentSceneData);
    ui.updateNavPlaces(navPlaces);
    ui.renderRouteResult(null);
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
            summary.meshCounts.boundary = boundaryCount;
            summary.totalEntities =
              summary.counts.buildings +
              summary.counts.roads +
              summary.counts.water +
              summary.counts.green +
              summary.counts.boundary;
            summary.totalMeshes =
              summary.meshCounts.buildings +
              summary.meshCounts.roads +
              summary.meshCounts.water +
              summary.meshCounts.green +
              summary.meshCounts.boundary;
            summary.totalObjects = summary.totalEntities;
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
    },
    onCameraPreset: (preset) => {
      viewport.setViewPreset(preset);
    },
    onResetView: () => {
      viewport.fitToObject(sceneManager.root);
    },
    onFocusSelected: () => {
      const meshes = selector.getSelectedMeshes();
      if (meshes.length > 0) viewport.focusObjects(meshes);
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
  });

  const api = {
    getMetrics: (): PerformanceMetrics => viewport.getMetrics(),
    getLandmarks: (): Array<{ id: string; name: string; isMajor: boolean; buildingId?: string | null }> =>
      landmarks.getItems().map(({ id, name, isMajor, buildingId }) => ({ id, name, isMajor, buildingId })),
    registerExtensionPanel: (ext: ExtensionPanel): void => ui.registerExtensionPanel(ext),
    loadUrl: (url: string, companionJson?: string): Promise<boolean> =>
      loadUrlWithFeedback(url, false, companionJson),
    planRoute: (start: string, end: string): RouteResult => {
      const route = navigation.planRoute(start, end);
      ui.renderRouteResult(route);
      roaming.setRoute(route, landmarks.getItems());
      viewport.fitToPoints(route.pointsYUp);
      return route;
    },
    clearRoute: (): void => {
      roaming.setRoute(null, []);
      navigation.clearRoute();
      ui.renderRouteResult(null);
    },
    startRoaming: (mode: RoamingMode = 'follow', speed = 1): void => {
      roaming.setMode(mode);
      roaming.setSpeed(speed);
      roaming.play();
    },
    stopRoaming: (): void => roaming.stop(),
    startWalkthrough: (mode: RoamingMode = 'follow', speed = 1): void => {
      roaming.setMode(mode);
      roaming.setSpeed(speed);
      roaming.play();
    },
    stopWalkthrough: (): void => roaming.stop(),
    getWalkthroughState: () => roaming.getState(),
    searchPlaces: (query: string, limit = 10) => navigation.searchPlaces(query).slice(0, limit),
    getNavPlaces: () => navigation.getPlaces(),
    selectByFeatureId: (id: string) => selector.selectByFeatureId(id),
    getSelectedPartCount: () => selector.getSelectedMeshes().length,
    updateSelectedHeight: (h: number) => selector.updateSelectedHeight(h),
    updateSelectedMaterial: (presetId: string, color?: string) => selector.updateSelectedMaterial(presetId, color),
    setSelectedVisible: (v: boolean) => selector.setSelectedVisible(v),
    getMeshesByFeatureId: (id: string) =>
      sceneManager.getMeshesByFeatureId(id).map((m) => ({
        name: m.name,
        visible: m.visible,
        scaleY: m.scale.y,
        meta: m.userData?.campusMeta,
      })),
    sampleRoamingTrajectory: (mode: RoamingMode = 'first-person', steps = 120) =>
      roaming.sampleTrajectory(mode, steps),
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
