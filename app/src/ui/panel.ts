import {
  ALL_LAYERS,
  LAYER_LABELS,
  type ExtensionPanel,
  type FeatureMetadata,
  type LayerCategory,
  type PerformanceMetrics,
} from '../types/scene';
import type { LoadedSceneSummary } from '../core/sceneLoader';
import type { LandmarkItem } from '../core/landmarks';
import type { NavPlaceOption, RouteResult } from '../core/navigation';
import type { RoamingMode, RoamingState } from '../core/roaming';
import type { CameraViewPreset } from '../core/viewport';
import type { LightingPresetId } from '../core/lighting';
import type { LandmarkDisplayMode } from '../core/landmarks';

const LAYER_COLORS: Record<LayerCategory, string> = {
  buildings: '#64748b',
  roads: '#94a3b8',
  water: '#38bdf8',
  green: '#4ade80',
  boundary: '#f59e0b',
};

export interface UIHandlers {
  onImportFile: (file: File) => void;
  onLoadDefaultScene: () => void;
  onLoadProcessedGlb: () => void;
  onExportGlb: () => void;
  onExportObj: () => void;
  onExportJson: () => void;
  onToggleLayer: (category: LayerCategory, visible: boolean) => void;
  onCameraPreset?: (preset: CameraViewPreset) => void;
  onResetView: () => void;
  onFocusSelected?: () => void;
  onLightingPreset?: (preset: LightingPresetId) => void;
  onSunAngleChange?: (elevation: number, azimuth: number) => void;
  onToggleShadows?: (enabled: boolean) => void;
  onToggleHelpers?: (grid: boolean, axes: boolean) => void;
  onUpdateHeight?: (height: number) => void;
  onUpdateMaterial?: (presetId: string, customColor?: string) => void;
  onToggleSelectedVisible?: (visible: boolean) => void;
  onLandmarkModeChange?: (mode: LandmarkDisplayMode) => void;
  onFocusLandmark?: (item: LandmarkItem) => void;
  onPlanRoute?: (start: string, end: string) => void;
  onClearRoute?: () => void;
  onRoamToggle?: () => void;
  onRoamStop?: () => void;
  onRoamModeChange?: (mode: RoamingMode) => void;
  onRoamSpeedChange?: (speed: number) => void;
  onRoamSeek?: (progress: number) => void;
  onClearSelection?: () => void;
}

export class CampusUI {
  private readonly handlers: UIHandlers;
  private readonly fileInput: HTMLInputElement;
  private readonly sceneTitleEl: HTMLElement;
  private readonly metricsBar: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly extensionSlot: HTMLElement;
  private readonly settingsBtn: HTMLButtonElement;
  private readonly settingsDrawer: HTMLElement;
  private readonly buildingNameBadge: HTMLElement;
  private readonly buildingNameText: HTMLElement;
  private teleportBtn: HTMLButtonElement | null = null;
  private onTeleportClick: (() => void) | null = null;

  private readonly layerCheckboxes = {} as Record<LayerCategory, HTMLInputElement>;
  private readonly layerCountsEls = {} as Record<LayerCategory, HTMLElement>;
  private toastTimer = 0;
  private settingsOpen = false;

  constructor(handlers: UIHandlers) {
    this.handlers = handlers;

    this.fileInput = document.getElementById('file-import-input') as HTMLInputElement;
    this.sceneTitleEl = document.getElementById('scene-title') as HTMLElement;
    this.metricsBar = document.getElementById('metrics-bar') as HTMLElement;
    this.toastEl = document.getElementById('toast') as HTMLElement;
    this.extensionSlot = document.getElementById('extension-slot') as HTMLElement;
    this.settingsBtn = document.getElementById('btn-settings') as HTMLButtonElement;
    this.settingsDrawer = document.getElementById('settings-drawer') as HTMLElement;
    this.buildingNameBadge = document.getElementById('building-name-badge') as HTMLElement;
    this.buildingNameText = document.getElementById('building-name-text') as HTMLElement;
    this.teleportBtn = document.getElementById('btn-teleport-landmark') as HTMLButtonElement | null;
    this.teleportBtn?.addEventListener('click', () => this.onTeleportClick?.());

    this.renderLayerList();
    this.bindEvents();
  }

  private renderLayerList(): void {
    const container = document.getElementById('layer-list') as HTMLElement;
    container.innerHTML = '';

    for (const cat of ALL_LAYERS) {
      const row = document.createElement('label');
      row.className = 'layer-row';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = true;
      cb.addEventListener('change', () => this.handlers.onToggleLayer(cat, cb.checked));

      const dot = document.createElement('span');
      dot.className = 'layer-dot';
      dot.style.backgroundColor = LAYER_COLORS[cat];

      const name = document.createElement('span');
      name.className = 'layer-name';
      name.textContent = LAYER_LABELS[cat];

      const count = document.createElement('span');
      count.className = 'layer-count';
      count.textContent = '0';

      row.append(cb, dot, name, count);
      container.appendChild(row);

      this.layerCheckboxes[cat] = cb;
      this.layerCountsEls[cat] = count;
    }
  }

  private bindEvents(): void {
    this.settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleSettings();
    });

    document.getElementById('btn-settings-close')?.addEventListener('click', () => {
      this.setSettingsOpen(false);
    });

    document.getElementById('btn-close-building-name')?.addEventListener('click', () => {
      this.showBuildingName(null);
      this.handlers.onClearSelection?.();
    });

    // 阻止抽屉内部点击冒泡到 3D 画布
    this.settingsDrawer.addEventListener('mousedown', (e) => e.stopPropagation());
    this.settingsDrawer.addEventListener('wheel', (e) => e.stopPropagation());

    document.addEventListener('pointerdown', (e) => {
      if (!this.settingsOpen) return;
      const target = e.target as Node | null;
      if (target && (this.settingsDrawer.contains(target) || this.settingsBtn.contains(target))) {
        return;
      }
      this.setSettingsOpen(false);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.settingsOpen) {
        e.stopImmediatePropagation();
        this.setSettingsOpen(false);
      }
    });

    document.getElementById('btn-import')?.addEventListener('click', () => this.fileInput.click());
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (file) {
        this.handlers.onImportFile(file);
        this.fileInput.value = '';
      }
    });

    document.getElementById('btn-load-demo')?.addEventListener('click', () => this.handlers.onLoadDefaultScene());
    document.getElementById('btn-load-processed')?.addEventListener('click', () => this.handlers.onLoadProcessedGlb());
    document.getElementById('btn-export-glb')?.addEventListener('click', () => this.handlers.onExportGlb());
    document.getElementById('btn-export-obj')?.addEventListener('click', () => this.handlers.onExportObj());
    document.getElementById('btn-export-json')?.addEventListener('click', () => this.handlers.onExportJson());
    document.getElementById('btn-reset-view')?.addEventListener('click', () => this.handlers.onResetView());

    // 拖拽文件到视口直接导入
    const viewportEl = document.getElementById('viewport-container');
    if (viewportEl) {
      viewportEl.addEventListener('dragover', (e) => {
        e.preventDefault();
        viewportEl.classList.add('drag-over');
      });
      viewportEl.addEventListener('dragleave', () => {
        viewportEl.classList.remove('drag-over');
      });
      viewportEl.addEventListener('drop', (e) => {
        e.preventDefault();
        viewportEl.classList.remove('drag-over');
        const file = e.dataTransfer?.files?.[0];
        if (file) this.handlers.onImportFile(file);
      });
    }
  }

  public isSettingsOpen(): boolean {
    return this.settingsOpen;
  }

  public setSettingsOpen(open: boolean): void {
    this.settingsOpen = open;
    this.settingsDrawer.classList.toggle('hidden', !open);
    this.settingsDrawer.setAttribute('aria-hidden', String(!open));
    this.settingsBtn.setAttribute('aria-expanded', String(open));
    this.settingsBtn.classList.toggle('active', open);
  }

  public toggleSettings(): void {
    this.setSettingsOpen(!this.settingsOpen);
  }

  public setTeleportHandler(handler: () => void): void {
    this.onTeleportClick = handler;
  }

  /** 大地图选中地标后显示「传送到此处」按钮 */
  public setTeleportOfferVisible(visible: boolean): void {
    this.teleportBtn?.classList.toggle('hidden', !visible);
  }

  public showBuildingName(name: string | null): void {
    const clean = name?.trim() ?? '';
    if (!clean) {
      this.buildingNameBadge.classList.add('hidden');
      this.buildingNameText.textContent = '';
      this.setTeleportOfferVisible(false);
      return;
    }
    this.buildingNameText.textContent = clean;
    this.buildingNameBadge.classList.remove('hidden');
  }

  public renderSelectedFeature(meta: FeatureMetadata | null, _visible = true): void {
    if (!meta || meta.category !== 'buildings') {
      this.showBuildingName(null);
      return;
    }
    this.showBuildingName(meta.name?.trim() || '未命名建筑');
  }

  public updateSceneSummary(summary: LoadedSceneSummary): void {
    const sourceLabel = summary.sourceType === 'glb' ? 'GLB 模型' : 'JSON 场景';
    this.sceneTitleEl.textContent = `${summary.sceneName}（${sourceLabel}）`;

    for (const cat of ALL_LAYERS) {
      const entityCnt = summary.counts[cat] ?? 0;
      const meshCnt = summary.meshCounts?.[cat] ?? entityCnt;
      this.layerCountsEls[cat].textContent =
        meshCnt > entityCnt ? `${entityCnt}（${meshCnt} 网格）` : String(entityCnt);
      this.layerCheckboxes[cat].checked = true;
    }
  }

  public updateMetrics(m: PerformanceMetrics): void {
    this.metricsBar.innerHTML = [
      `<span>帧率：<strong>${m.fps} FPS</strong></span>`,
      `<span>绘制调用：<strong>${m.drawCalls}</strong></span>`,
      `<span>三角面数：<strong>${m.triangles.toLocaleString('zh-CN')}</strong></span>`,
      `<span>实体/网格：<strong>${m.entityCount ?? m.objectCount} / ${m.meshCount ?? m.objectCount}</strong></span>`,
      `<span>加载耗时：<strong>${m.loadTimeMs} ms</strong></span>`,
    ].join('');
  }

  public updateLandmarks(_items: LandmarkItem[]): void {}
  public updateNavPlaces(_places: NavPlaceOption[]): void {}
  public renderRouteResult(_route: RouteResult | null): void {}
  public updateRoamingState(_state: RoamingState): void {}
  public syncLightingSliders(_elev: number, _azim: number): void {}

  public registerExtensionPanel(ext: ExtensionPanel): void {
    const wrapper = document.createElement('div');
    wrapper.className = 'panel-section';
    wrapper.dataset.extensionId = ext.id;
    const title = document.createElement('h3');
    title.textContent = ext.title;
    const body = document.createElement('div');
    wrapper.append(title, body);
    this.extensionSlot.appendChild(wrapper);
    ext.mount(body);
  }

  public showToast(message: string, level: 'info' | 'error' = 'info'): void {
    this.toastEl.textContent = message;
    this.toastEl.className = `toast show toast-${level}`;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.className = 'toast hidden';
    }, 3400);
  }
}
