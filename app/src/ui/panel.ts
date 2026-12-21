import { rankSearchCandidates } from '../core/search';
import {
  ALL_LAYERS,
  LAYER_LABELS,
  type ExtensionPanel,
  type FeatureMetadata,
  type LayerCategory,
  type PerformanceMetrics,
} from '../types/scene';
import { LIGHTING_PRESETS, type LightingPresetId } from '../core/lighting';
import { MATERIAL_PRESETS } from '../core/materials';
import type { LoadedSceneSummary } from '../core/sceneLoader';
import type { CameraViewPreset } from '../core/viewport';
import type { LandmarkDisplayMode, LandmarkItem } from '../core/landmarks';
import type { NavPlaceOption, RouteResult } from '../core/navigation';
import type { RoamingMode, RoamingState } from '../core/roaming';

export interface UIHandlers {
  onImportFile: (file: File) => void;
  onLoadDefaultScene: () => void;
  onLoadProcessedGlb: () => void;
  onExportGlb: () => void;
  onExportObj: () => void;
  onExportJson: () => void;
  onToggleLayer: (category: LayerCategory, visible: boolean) => void;
  onCameraPreset: (preset: CameraViewPreset) => void;
  onResetView: () => void;
  onFocusSelected: () => void;
  onLightingPreset: (preset: LightingPresetId) => void;
  onSunAngleChange: (elevation: number, azimuth: number) => void;
  onToggleShadows: (enabled: boolean) => void;
  onToggleHelpers: (grid: boolean, axes: boolean) => void;
  onUpdateHeight: (height: number) => void;
  onUpdateMaterial: (presetId: string, customColor?: string) => void;
  onToggleSelectedVisible: (visible: boolean) => void;
  onLandmarkModeChange: (mode: LandmarkDisplayMode) => void;
  onFocusLandmark: (item: LandmarkItem) => void;
  onPlanRoute: (start: string, end: string) => void;
  onClearRoute: () => void;
  onRoamToggle: () => void;
  onRoamStop: () => void;
  onRoamModeChange: (mode: RoamingMode) => void;
  onRoamSpeedChange: (speed: number) => void;
  onRoamSeek: (progress: number) => void;
}

export class CampusUI {
  private readonly handlers: UIHandlers;
  private readonly fileInput: HTMLInputElement;
  private readonly sceneTitleEl: HTMLElement;
  private readonly layerCountsEls: Record<LayerCategory, HTMLElement>;
  private readonly layerCheckboxes: Record<LayerCategory, HTMLInputElement>;
  private readonly propContainer: HTMLElement;
  private readonly metricsBar: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly extensionSlot: HTMLElement;
  private readonly landmarkListEl: HTMLElement;
  private readonly landmarkSearchInput: HTMLInputElement;
  private readonly navStartInput: HTMLInputElement;
  private readonly navEndInput: HTMLInputElement;
  private readonly navDatalist: HTMLDataListElement;
  private readonly navResultEl: HTMLElement;
  private allLandmarks: LandmarkItem[] = [];
  private toastTimer = 0;

  private sunElevInput: HTMLInputElement;
  private sunAzimInput: HTMLInputElement;
  private sunElevVal: HTMLElement;
  private sunAzimVal: HTMLElement;
  private gridCheckbox: HTMLInputElement;
  private axesCheckbox: HTMLInputElement;

  constructor(handlers: UIHandlers) {
    this.handlers = handlers;

    this.fileInput = document.getElementById('file-import-input') as HTMLInputElement;
    this.sceneTitleEl = document.getElementById('scene-title') as HTMLElement;
    this.propContainer = document.getElementById('property-panel-content') as HTMLElement;
    this.metricsBar = document.getElementById('metrics-bar') as HTMLElement;
    this.toastEl = document.getElementById('toast') as HTMLElement;
    this.extensionSlot = document.getElementById('extension-slot') as HTMLElement;
    this.landmarkListEl = document.getElementById('landmark-list') as HTMLElement;
    this.landmarkSearchInput = document.getElementById('landmark-search') as HTMLInputElement;
    this.navStartInput = document.getElementById('nav-start') as HTMLInputElement;
    this.navEndInput = document.getElementById('nav-end') as HTMLInputElement;
    this.navDatalist = document.getElementById('nav-place-options') as HTMLDataListElement;
    this.navResultEl = document.getElementById('nav-result') as HTMLElement;

    this.sunElevInput = document.getElementById('sun-elevation') as HTMLInputElement;
    this.sunAzimInput = document.getElementById('sun-azimuth') as HTMLInputElement;
    this.sunElevVal = document.getElementById('sun-elevation-val') as HTMLElement;
    this.sunAzimVal = document.getElementById('sun-azimuth-val') as HTMLElement;
    this.gridCheckbox = document.getElementById('toggle-grid') as HTMLInputElement;
    this.axesCheckbox = document.getElementById('toggle-axes') as HTMLInputElement;

    this.layerCountsEls = {} as Record<LayerCategory, HTMLElement>;
    this.layerCheckboxes = {} as Record<LayerCategory, HTMLInputElement>;

    this.renderLayerList();
    this.renderLightingPresets();
    this.bindEvents();
    this.renderSelectedFeature(null);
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
      dot.className = `layer-dot dot-${cat}`;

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

  private renderLightingPresets(): void {
    const select = document.getElementById('lighting-preset') as HTMLSelectElement;
    select.innerHTML = '';
    for (const preset of LIGHTING_PRESETS) {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.label;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => {
      this.handlers.onLightingPreset(select.value as LightingPresetId);
    });
  }

  private bindEvents(): void {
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

    document.querySelectorAll<HTMLButtonElement>('[data-camera-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.cameraPreset as CameraViewPreset;
        this.handlers.onCameraPreset(preset);
      });
    });

    const handleSunChange = (): void => {
      const elev = Number(this.sunElevInput.value);
      const azim = Number(this.sunAzimInput.value);
      this.sunElevVal.textContent = `${elev}°`;
      this.sunAzimVal.textContent = `${azim}°`;
      this.handlers.onSunAngleChange(elev, azim);
    };
    this.sunElevInput.addEventListener('input', handleSunChange);
    this.sunAzimInput.addEventListener('input', handleSunChange);

    const shadowCb = document.getElementById('toggle-shadows') as HTMLInputElement;
    shadowCb.addEventListener('change', () => this.handlers.onToggleShadows(shadowCb.checked));

    const handleHelperToggle = (): void => {
      this.handlers.onToggleHelpers(this.gridCheckbox.checked, this.axesCheckbox.checked);
    };
    this.gridCheckbox.addEventListener('change', handleHelperToggle);
    this.axesCheckbox.addEventListener('change', handleHelperToggle);

    const landmarkModeSel = document.getElementById('landmark-mode') as HTMLSelectElement;
    landmarkModeSel?.addEventListener('change', () => {
      this.handlers.onLandmarkModeChange(landmarkModeSel.value as LandmarkDisplayMode);
    });
    this.landmarkSearchInput?.addEventListener('input', () => {
      this.renderLandmarkList(this.landmarkSearchInput.value);
    });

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

  public syncLightingSliders(elevationDeg: number, azimuthDeg: number): void {
    this.sunElevInput.value = String(Math.round(elevationDeg));
    this.sunAzimInput.value = String(Math.round(azimuthDeg));
    this.sunElevVal.textContent = `${Math.round(elevationDeg)}°`;
    this.sunAzimVal.textContent = `${Math.round(azimuthDeg)}°`;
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
          <button id="btn-roam-toggle" class="btn btn-primary btn-sm">▶ 开始预演</button>
          <button id="btn-roam-stop" class="btn btn-sm">■ 停止</button>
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

  public updateLandmarks(items: LandmarkItem[]): void {
    this.allLandmarks = items;
    this.renderLandmarkList(this.landmarkSearchInput?.value || '');
  }

  private renderLandmarkList(keyword: string): void {
    if (!this.landmarkListEl) return;
    const q = keyword.trim();
    const filtered = q
      ? rankSearchCandidates(
          this.allLandmarks.map((it) => ({
            id: it.id,
            item: it,
            name: it.name,
            aliases: it.aliases,
            category: it.categoryLabel === '校门' ? 'gate' : it.categoryLabel === '地铁' ? 'metro' : 'landmark',
          })),
          q
        ).map((m) => m.item)
      : this.allLandmarks;

    this.landmarkListEl.innerHTML = '';
    if (filtered.length === 0) {
      this.landmarkListEl.innerHTML = '<div class="sub-hint">暂无匹配地标</div>';
      return;
    }

    for (const item of filtered) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'landmark-list-item';
      btn.innerHTML = `<span>${item.name}</span><span class="landmark-tag">${item.categoryLabel}</span>`;
      btn.addEventListener('click', () => this.handlers.onFocusLandmark(item));
      this.landmarkListEl.appendChild(btn);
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
      `<span>坐标系：<strong>Y-up（北=-Z，单位：米）</strong></span>`,
    ].join('');
  }

  public renderSelectedFeature(meta: FeatureMetadata | null, isVisible = true): void {
    if (!meta) {
      this.propContainer.innerHTML = `
        <div class="empty-hint">
          <p>在 3D 视口中左键点击任意建筑、道路、水体或绿地，即可查看中文属性并实时编辑高度与材质。</p>
          <p class="sub-hint">操作提示：左键拖动平移地图 · 按住 Ctrl + 左键（或右键）旋转视角 · 滚轮缩放</p>
        </div>
      `;
      return;
    }

    const materialOptions = MATERIAL_PRESETS.map(
      (p) => `<option value="${p.id}" ${p.id === meta.materialPreset ? 'selected' : ''}>${p.label}</option>`
    ).join('');

    const tagsHtml =
      meta.tags && Object.keys(meta.tags).length > 0
        ? Object.entries(meta.tags)
            .filter(([k]) => k !== 'campusMeta')
            .map(([k, v]) => {
              const formatted = typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
              return `<div class="kv-row"><span class="kv-key">${k}</span><span class="kv-val">${formatted}</span></div>`;
            })
            .join('')
        : '<div class="sub-hint">无额外标签</div>';

    this.propContainer.innerHTML = `
      <div class="prop-section">
        <div class="prop-header-row">
          <span class="badge badge-${meta.category}">${LAYER_LABELS[meta.category]}</span>
          <button id="btn-focus-selected" class="btn btn-sm">聚焦视角</button>
        </div>
        <div class="kv-row"><span class="kv-key">名称</span><span class="kv-val">${meta.name}</span></div>
        <div class="kv-row"><span class="kv-key">编号</span><span class="kv-val mono">${meta.id}</span></div>
        ${meta.partCount && meta.partCount > 1 ? `<div class="kv-row"><span class="kv-key">子网格数</span><span class="kv-val">${meta.partCount} 个（整栋联动编辑）</span></div>` : ''}
        ${meta.levels != null ? `<div class="kv-row"><span class="kv-key">层数</span><span class="kv-val">${meta.levels} 层</span></div>` : ''}
        ${meta.roadType ? `<div class="kv-row"><span class="kv-key">道路类型</span><span class="kv-val">${meta.roadType}</span></div>` : ''}
        ${meta.roadWidth ? `<div class="kv-row"><span class="kv-key">道路宽度</span><span class="kv-val">${meta.roadWidth} 米</span></div>` : ''}
        ${meta.kind ? `<div class="kv-row"><span class="kv-key">子类型</span><span class="kv-val">${meta.kind}</span></div>` : ''}
        <div class="quick-nav-row">
          <button id="btn-set-nav-start" class="btn btn-sm">设为导航起点</button>
          <button id="btn-set-nav-end" class="btn btn-sm">设为导航终点</button>
        </div>
      </div>

      <div class="prop-section">
        <div class="section-subtitle">对象编辑</div>
        ${
          meta.category === 'buildings'
            ? `
          <div class="form-row">
            <label for="edit-height-range">建筑高度（米）</label>
            <div class="inline-input">
              <input id="edit-height-range" type="range" min="3" max="120" step="0.5" value="${meta.height ?? 15}" />
              <input id="edit-height-num" type="number" min="1" max="300" step="0.5" value="${meta.height ?? 15}" />
            </div>
          </div>`
            : ''
        }
        <div class="form-row">
          <label for="edit-material-preset">材质预设</label>
          <select id="edit-material-preset">${materialOptions}</select>
        </div>
        <div class="form-row">
          <label for="edit-material-color">自定义颜色</label>
          <input id="edit-material-color" type="color" value="${meta.colorHex || '#d6dce5'}" />
        </div>
        <label class="checkbox-row">
          <input id="edit-visible" type="checkbox" ${isVisible ? 'checked' : ''} />
          <span>显示该对象</span>
        </label>
      </div>

      <div class="prop-section">
        <div class="section-subtitle">附加属性（extras / tags）</div>
        ${tagsHtml}
      </div>
    `;

    document.getElementById('btn-focus-selected')?.addEventListener('click', () => {
      this.handlers.onFocusSelected();
    });
    document.getElementById('btn-set-nav-start')?.addEventListener('click', () => {
      this.setNavEndpoint('start', meta.name);
      this.showToast(`已将「${meta.name}」设为导航起点`);
    });
    document.getElementById('btn-set-nav-end')?.addEventListener('click', () => {
      this.setNavEndpoint('end', meta.name);
      this.showToast(`已将「${meta.name}」设为导航终点`);
    });

    const heightRange = document.getElementById('edit-height-range') as HTMLInputElement | null;
    const heightNum = document.getElementById('edit-height-num') as HTMLInputElement | null;
    if (heightRange && heightNum) {
      const applyH = (val: number): void => {
        if (Number.isNaN(val)) return;
        heightRange.value = String(Math.min(120, Math.max(3, val)));
        heightNum.value = String(val);
        this.handlers.onUpdateHeight(val);
      };
      heightRange.addEventListener('input', () => applyH(Number(heightRange.value)));
      heightNum.addEventListener('change', () => applyH(Number(heightNum.value)));
    }

    const matSelect = document.getElementById('edit-material-preset') as HTMLSelectElement;
    const colorInput = document.getElementById('edit-material-color') as HTMLInputElement;
    matSelect.addEventListener('change', () => {
      const preset = MATERIAL_PRESETS.find((p) => p.id === matSelect.value);
      if (preset) colorInput.value = preset.color;
      this.handlers.onUpdateMaterial(matSelect.value);
    });
    colorInput.addEventListener('input', () => {
      this.handlers.onUpdateMaterial(matSelect.value, colorInput.value);
    });

    const visCb = document.getElementById('edit-visible') as HTMLInputElement;
    visCb.addEventListener('change', () => {
      this.handlers.onToggleSelectedVisible(visCb.checked);
    });
  }

  /**
   * 预留扩展面板注册接口（供后续 M2/M3 接入 FastAPI 重建、日照分析、测量工具等）
   */
  public registerExtensionPanel(ext: ExtensionPanel): void {
    const wrapper = document.createElement('div');
    wrapper.className = 'panel-card';
    wrapper.dataset.extensionId = ext.id;
    const title = document.createElement('div');
    title.className = 'panel-title';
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
      this.toastEl.classList.remove('show');
    }, 3600);
  }
}
