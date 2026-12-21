import {
  ALL_LAYERS,
  LAYER_LABELS,
  type ExtensionPanel,
  type LayerCategory,
  type PerformanceMetrics,
} from '../types/scene';
import type { LoadedSceneSummary } from '../core/sceneLoader';
import type { NavPlaceOption, RouteResult } from '../core/navigation';
import type { RoamingMode, RoamingState } from '../core/roaming';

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
  onResetView: () => void;
  onToggleLayer: (category: LayerCategory, visible: boolean) => void;
  onPlanRoute: (startQuery: string, endQuery: string) => void;
  onClearRoute: () => void;
  onRoamToggle: () => void;
  onRoamStop: () => void;
  onRoamModeChange: (mode: RoamingMode) => void;
  onRoamSpeedChange: (speed: number) => void;
  onRoamSeek: (progress: number) => void;
  onClearSelection?: () => void;
}

export class CampusUI {
  private readonly handlers: UIHandlers;
  private readonly fileInput: HTMLInputElement;
  private readonly sceneTitleEl: HTMLElement;
  private readonly metricsBar: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly extensionSlot: HTMLElement;
  private readonly navStartInput: HTMLInputElement;
  private readonly navEndInput: HTMLInputElement;
  private readonly navDatalist: HTMLDataListElement;
  private readonly navResultEl: HTMLElement;
  private readonly settingsBtn: HTMLButtonElement;
  private readonly settingsDrawer: HTMLElement;
  private readonly buildingNameBadge: HTMLElement;
  private readonly buildingNameText: HTMLElement;

  private readonly layerCheckboxes = {} as Record<LayerCategory, HTMLInputElement>;
  private readonly layerCountsEls = {} as Record<LayerCategory, HTMLElement>;
  private toastTimer?: number;
  private settingsOpen = false;

  constructor(handlers: UIHandlers) {
    this.handlers = handlers;

    this.fileInput = document.getElementById('file-import-input') as HTMLInputElement;
    this.sceneTitleEl = document.getElementById('scene-title') as HTMLElement;
    this.metricsBar = document.getElementById('metrics-bar') as HTMLElement;
    this.toastEl = document.getElementById('toast') as HTMLElement;
    this.extensionSlot = document.getElementById('extension-slot') as HTMLElement;
    this.navStartInput = document.getElementById('nav-start') as HTMLInputElement;
    this.navEndInput = document.getElementById('nav-end') as HTMLInputElement;
    this.navDatalist = document.getElementById('nav-place-options') as HTMLDataListElement;
    this.navResultEl = document.getElementById('nav-result') as HTMLElement;
    this.settingsBtn = document.getElementById('btn-settings') as HTMLButtonElement;
    this.settingsDrawer = document.getElementById('settings-drawer') as HTMLElement;
    this.buildingNameBadge = document.getElementById('building-name-badge') as HTMLElement;
    this.buildingNameText = document.getElementById('building-name-text') as HTMLElement;

    this.buildLayerPanel();
    this.bindEvents();
  }

  private buildLayerPanel(): void {
    const container = document.getElementById('layer-list') as HTMLElement;
    container.innerHTML = '';

    for (const cat of ALL_LAYERS) {
      const row = document.createElement('label');
      row.className = 'layer-row';

      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = true;
      cb.addEventListener('change', () => {
        this.handlers.onToggleLayer(cat, cb.checked);
      });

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

  public setSettingsOpen(open: boolean): void {
    this.settingsOpen = open;
    this.settingsDrawer.classList.toggle('hidden', !open);
    this.settingsDrawer.setAttribute('aria-hidden', String(!open));
    this.settingsBtn.setAttribute('aria-expanded', String(open));
  }

  public isSettingsOpen(): boolean {
    return this.settingsOpen;
  }

  public showBuildingName(name: string | null): void {
    if (!name) {
      this.buildingNameText.textContent = '';
      this.buildingNameBadge.classList.add('hidden');
      return;
    }
    this.buildingNameText.textContent = name;
    this.buildingNameBadge.classList.remove('hidden');
  }

  private bindEvents(): void {
    this.settingsBtn.addEventListener('click', () => {
      this.setSettingsOpen(!this.settingsOpen);
    });
    document.getElementById('btn-settings-close')?.addEventListener('click', () => {
      this.setSettingsOpen(false);
    });
    document.getElementById('btn-close-building-name')?.addEventListener('click', () => {
      this.showBuildingName(null);
      this.handlers.onClearSelection?.();
    });
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.settingsOpen) {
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

    document.getElementById('btn-nav-go')?.addEventListener('click', () => {
      this.handlers.onPlanRoute(this.navStartInput.value, this.navEndInput.value);
    });
    document.getElementById('btn-nav-swap')?.addEventListener('click', () => {
      const tmp = this.navStartInput.value;
      this.navStartInput.value = this.navEndInput.value;
      this.navEndInput.value = tmp;
    });
    document.getElementById('btn-nav-clear')?.addEventListener('click', () => {
      this.handlers.onClearRoute();
      this.renderRouteResult(null);
    });

    // 支持拖放本地 .glb / .gltf / .json 到视口
    const viewportEl = document.getElementById('viewport-container') as HTMLElement;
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
      if (file) {
        this.handlers.onImportFile(file);
      }
    });
  }

  public updateNavPlaces(places: NavPlaceOption[]): void {
    if (!this.navDatalist) return;
    this.navDatalist.innerHTML = places
      .map((p) => `<option value="${p.name}">${p.name}（${p.category}）</option>`)
      .join('');
  }

  public setNavEndpoint(role: 'start' | 'end', name: string): void {
    if (role === 'start') {
      this.navStartInput.value = name;
    } else {
      this.navEndInput.value = name;
    }
  }

  public renderRouteResult(route: RouteResult | null): void {
    if (!this.navResultEl) return;
    if (!route) {
      this.navResultEl.innerHTML = '';
      return;
    }
    const roadsText =
      route.roadNames.length > 0 ? route.roadNames.join(' → ') : '校内步行道路';
    this.navResultEl.innerHTML = `
      <div class="nav-summary-box">
        <div class="nav-summary-metrics">全程约 ${route.totalDistanceM} 米 · 步行 ${route.walkMinutes} 分钟 · 骑行 ${route.bikeMinutes} 分钟</div>
        <div class="nav-summary-roads">途经：${roadsText}</div>
      </div>
      <div class="roam-box">
        <div class="roam-header">
          <span>3D 路径预演</span>
          <span id="roam-progress-text" class="roam-meta">0 / ${route.totalDistanceM} m</span>
        </div>
        <div class="roam-btn-row">
          <button id="btn-roam-toggle" class="btn btn-primary btn-sm" type="button">▶ 开始预演</button>
          <button id="btn-roam-stop" class="btn btn-sm" type="button">■ 停止</button>
        </div>
        <div class="roam-options-row">
          <select id="roam-mode" title="预演视角">
            <option value="follow" selected>低空跟拍</option>
            <option value="first-person">第一人称</option>
          </select>
          <select id="roam-speed" title="预演倍速">
            <option value="1" selected>1x 速度</option>
            <option value="2">2x 速度</option>
            <option value="4">4x 速度</option>
          </select>
        </div>
        <input id="roam-slider" type="range" min="0" max="1000" value="0" />
        <div id="roam-ahead-hint" class="roam-ahead-hint">点击「开始预演」沿 3D 路径沉浸式漫游</div>
      </div>
    `;
    document.getElementById('btn-roam-toggle')?.addEventListener('click', () => this.handlers.onRoamToggle());
    document.getElementById('btn-roam-stop')?.addEventListener('click', () => this.handlers.onRoamStop());
    const modeSel = document.getElementById('roam-mode') as HTMLSelectElement | null;
    modeSel?.addEventListener('change', () => this.handlers.onRoamModeChange(modeSel.value as RoamingMode));
    const speedSel = document.getElementById('roam-speed') as HTMLSelectElement | null;
    speedSel?.addEventListener('change', () => this.handlers.onRoamSpeedChange(Number(speedSel.value)));
    const slider = document.getElementById('roam-slider') as HTMLInputElement | null;
    slider?.addEventListener('input', () => this.handlers.onRoamSeek(Number(slider.value) / 1000));
  }

  public updateRoamingState(state: RoamingState): void {
    const toggleBtn = document.getElementById('btn-roam-toggle') as HTMLButtonElement | null;
    const progressEl = document.getElementById('roam-progress-text');
    const slider = document.getElementById('roam-slider') as HTMLInputElement | null;
    const aheadEl = document.getElementById('roam-ahead-hint');
    const modeSel = document.getElementById('roam-mode') as HTMLSelectElement | null;
    const speedSel = document.getElementById('roam-speed') as HTMLSelectElement | null;
    if (!toggleBtn) return;

    toggleBtn.textContent = state.playing ? '⏸ 暂停预演' : state.progress > 0 && state.progress < 1 ? '▶ 继续预演' : '▶ 开始预演';
    if (progressEl) progressEl.textContent = `${state.traveledM} / ${state.totalM} m`;
    if (slider) slider.value = String(Math.round(state.progress * 1000));
    if (modeSel) modeSel.value = state.mode;
    if (speedSel) speedSel.value = String(state.speed);
    if (aheadEl) {
      aheadEl.textContent = state.aheadLandmark
        ? `前方地标：${state.aheadLandmark.name}（约 ${state.aheadLandmark.distanceM} m）`
        : state.progress >= 1
        ? '已到达目的地'
        : state.playing
        ? '沿校园主路网平滑前进中...'
        : '点击「开始预演」沿 3D 路径沉浸式漫游';
    }
  }

  public updateSceneSummary(summary: LoadedSceneSummary): void {
    const typeLabel = summary.sourceType === 'glb' ? 'GLB 模型' : `场景契约 v${summary.schemaVersion ?? '0.1'}`;
    this.sceneTitleEl.textContent = `${summary.sceneName}（${typeLabel}）`;
    for (const cat of ALL_LAYERS) {
      const entityCnt = summary.counts[cat];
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

  /**
   * 预留扩展面板注册接口（供后续 M2/M3 接入 FastAPI 重建、日照分析、测量工具等）
   */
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
    }, 3600);
  }
}
