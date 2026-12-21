# 05 · v1.1.0 全面质量整改：架构审查、实体与网格分离、Blender 精模接入规范

> 对应基线：`main` 分支 `07308e0`（v1.1.0）。本轮暂缓大型新功能，在不整体重构的前提下，聚焦 **P0 核心错误修复 → P1 真实度提升 → P1 渲染性能优化 → 全量回归与验收**。

## 1. 现有架构审查发现（基于 `07308e0` 代码实查）

| 序号 | 问题域 | 现状与代码根因 | 影响 | 整改方向（责任模块） |
|---|---|---|---|---|
| 1 | **实体数 vs 网格数混淆** | `export.py` 将多材质建筑按 `part` 拆为多个子网格（241 栋建筑 → 1,033 个子网格）；`sceneLoader.ts` 按 `THREE.Mesh` 逐个累加 `counts[category]` 并覆写 `mesh.name = meta.id` | 前端图层面板误显示「建筑 1033」；子网格原始 `part` 名称丢失 | 区分 `entityCounts` 与 `meshCounts`；保留 `mesh.userData.part`，实体级元数据共享（渲染与交互） |
| 2 | **多子网格编辑不一致** | `selector.ts` 中 `updateSelectedMaterial` 仅改当前命中的单个 `mesh`，`updateSelectedHeight` 只更新当前子网格的 `meta.height`；同栋各子网格各自持有一份独立 `FeatureMetadata` | 换材质只变半面墙、再次点选同栋另一部位高度显示回弹、导出不一致 | 建立 `entityId -> { meta, meshes[] }` 索引，选中/改高/改材质/显隐/导出全部以实体为单位联动（渲染与交互） |
| 3 | **材质过度克隆导致高 Draw Calls** | `sceneLoader.ts` 对 1,609 个网格逐一执行 `mesh.material.clone()` 并单独跑 `enhancePbrMaterial` | 全景 1,609 网格、1,634 Draw Calls、GPU 材质实例冗余 | 共享静态基础 PBR 材质缓存（按材质键复用），仅在用户手动编辑单栋建筑材质时按需 clone（Copy-on-Write）；叠加静态合并/InstancedMesh 与距离 LOD（渲染与交互） |
| 4 | **两套路网结构并存且契约漂移** | `campus_scene.json` 内嵌 `routing_graph`（字符串节点 `n0`、`from/to`），同时独立输出 `road_graph.json`（整型节点 `0`、`u/v`）；旧文档写 `landmark_nodes` 为字典而 `nav_graph.py` 实际输出数组；缺少 `bikeable` 与 `entrances` 投影 | 前后端解析分支冗余；导航直接用建筑质心连最近路网节点，导致教 3 接入线穿教 5 约 38.8m、教 5→2/4 绕路 4 倍 | 以 `road_graph.json`（v0.4）为唯一权威路网；出入口垂直投影动态拆边插点 + 建筑/水体相交检测 + 区分步行/骑行/机动车权限（数据与重建 + 渲染与交互） |
| 5 | **ID 映射与搜索命名冲突** | 31 个地标中有 5 个 `building_id: null`；存在 5 组同名建筑（`田家炳楼`、`机械楼`、`材料A楼`、`化学化工楼`、`桃园4C`）；「东门」被模糊搜索误命中「东南大学东门快递服务中心」 | 校门候选重复、坐标不一致、搜索误匹配 | 统一 `building_id ↔ landmark_id ↔ entrance_id ↔ nav_node_id`；补充 `aliases` 与四级匹配优先级（数据与重建 + 渲染与交互） |
| 6 | **高度真实度覆盖不足** | 241 栋建筑中：27 栋指定高度、93 栋层数推算、121 栋使用默认高度，且未记录来源与可信度 | 建筑群天际线与真实校园存在偏差，无法量化校准进度 | 落地 `height_source` 与 `confidence`，结合东大官方资料逐步替换默认高度（资源收集 + 数据与重建） |
| 7 | **测试覆盖与跨平台短板** | 16 项离线测试未覆盖出入口、穿楼相交、异常绕路、搜索与编辑一致性；GLB 校验有 468 条包围盒重叠警告未区分真穿模与误报；`resource` 模块在 Windows 不可用 | 导航穿楼等严重缺陷未被 CI 拦截；Windows 无法跑完整测试 | 扩充全链路自动化测试与真实几何穿模判定、优化 OBJ 校验器、补齐 Linux+Windows CI（测试与验证） |

## 2. 建筑实体与渲染子网格分离设计（241 vs 1,033）

### 2.1 数据模型约定

前端 `CampusSceneManager` 内部维护两层视图：

```ts
interface SceneEntityRecord {
  entityId: string;          // 唯一实体 ID，如 "osm:way/300030310"
  category: LayerCategory;
  meta: FeatureMetadata;     // 整栋共享的唯一实体元数据对象
  meshes: THREE.Mesh[];      // 组成该实体的 1..N 个渲染子网格
}
```

- **导出侧（`export.py`）**：
  - 父节点 `name = item.id`，子节点 `name = f"{item.id}__{mat_key}"`。
  - 子节点 `extras` 固定包含 `entity_id: item.id`（同时保留 `parent_id: item.id` 兼容旧版）与 `part: mat_key`。
- **加载侧（`sceneLoader.ts`）**：
  - 优先读取 `extras.entity_id ?? extras.parent_id ?? extras.id ?? parentNode.name` 作为 `entityId`。
  - 保留子网格 `mesh.userData.part = extras.part ?? 'default'`，**不再用 `entityId` 覆盖全部子网格信息**。
  - `SceneLoadSummary` 同时返回：
    - `entityCounts: Record<LayerCategory, number>`（按 `entityId` 去重 → 建筑为 **241**）
    - `meshCounts: Record<LayerCategory, number>`（实际网格数 → 建筑子网格为 **1,033**，可随合批优化下降）
    - `counts` 保持指向 `entityCounts` 以向后兼容。
- **展示侧（`panel.ts`）**：
  - 图层列表显示逻辑实体数：`建筑 241`、`道路 461`、`水体 7`、`绿地 108`。
  - 底部状态栏/性能监控清晰区分：`实体数` vs `渲染网格 / Draw Calls / 三角面 / FPS`。
- **交互与导出（`selector.ts` / `exporter.ts`）**：
  - 点选任一子网格即选中其所属 `SceneEntityRecord`，高亮整栋全部 `meshes`。
  - 修改高度、显隐、材质预设/颜色时，遍历该实体的全部 `meshes` 同步生效（修改材质前对共享材质做 Copy-on-Write 克隆，避免误改其他建筑）。
  - 导出 GLB / JSON 时按 `entityId` + `part` 原样保留分组结构，保证「编辑 → 导出 → 重新导入」数值完全一致。

## 3. 统一 ID 映射与搜索排序规范

1. **五座校门唯一化**：南门、北门、东门、西门、东北门各保留**唯一一条** `landmarks` 主记录（绑定对应的 `building_id` 与 `campus_boundary.gates[].id`），通过 `aliases` 声明简称（如 `["东门", "九龙湖东门"]`），清理重复候选。
   - 双侧门楼（南/北/东门）的 `building_id` 指向主门楼；地标锚在通行口时，15 m 距离按主门楼与 `style.pair_polygon` 并集的凸包计算。详见 `docs/03-data-contracts.md` §4.3。不上调 15 m 上限，也不移动已验收门楼或通行口地标。
2. **四级搜索优先级**：
   1. 规范名精确匹配（忽略大小写与前后空格）
   2. `aliases` 别名精确匹配
   3. `landmarks` 地标前缀/包含匹配（按 `priority` 升序、`gate`/`library`/`teaching` 优先于配套点）
   4. `buildings` 普通建筑模糊匹配（同名建筑附带分区或 ID 区分）

## 4. Blender 精细模型接入机制（按 `building_id` 替换）

为支持后续用 Blender 为重点建筑制作高质量模型并平滑替换程序化几何，约定统一接入机制：

### 4.1 目录与清单约定

```
data/custom_models/
├── manifest.json                     # 可选统一注册表（按 building_id 索引）
├── osm_way_300030310.glb             # 例：李文正图书馆
└── osm_way_630686644.glb             # 例：九龙湖体育馆
```

文件命名规则：将 `building_id` 中的 `:` 和 `/` 替换为 `_`（如 `osm:way/300030310` → `osm_way_300030310.glb`）。

`manifest.json` 示例（也可直接写在 `buildings[].custom_asset`）：

```json
{
  "schema_version": "0.4",
  "models": {
    "osm:way/300030310": {
      "path": "data/custom_models/osm_way_300030310.glb",
      "up_axis": "y",
      "scale": [1.0, 1.0, 1.0],
      "rotation_deg": 0.0,
      "offset": [0.0, 0.0, 0.0],
      "anchor": "footprint_centroid",
      "lod_tier": "custom",
      "author": "团队/来源说明",
      "license": "MIT / CC0 / 自建"
    }
  }
}
```

### 4.2 Blender 建模与导出规范

| 规范项 | 要求 |
|---|---|
| 导出格式 | glTF Binary（`.glb`），勾选 `+Y Up`、应用所有变换（`Ctrl+A` Apply All Transforms） |
| 比例与单位 | `1 Blender unit = 1 meter`（真实米制尺度） |
| 朝向 | `+X` 东、`-Z` 北、`+Y` 上（与导出后 glTF 坐标系一致） |
| 原点（Origin） | 位于建筑基底多边形质心，底面紧贴 `Y = 0`（`anchor: "footprint_centroid"`）；若按场景绝对 ENU 原点导出，显式标注 `anchor: "scene_origin"` |
| 网格与贴图预算 | 单栋核心地标建议 `≤ 30,000` 三角面、贴图 `≤ 2048×2048`（PBR Metallic-Roughness）、无非法 NaN 顶点与翻转法线 |
| 协议合规 | 仅允许自建模型或明确可合法分发的开源/CC0/MIT 资产，需在 `manifest.json` 填写 `license` |


当前状态：接入规范已定，但 `build.py` 还没有读取外部 `.glb` 的替换逻辑，`data/custom_models/` 也尚未建立。不能把这一节写成已经完成的代码能力。

### 4.3 替换流程与安全回退

1. **管线构建期（推荐主路径）**：`build.py` 在为 `building` 生成网格前，依次检查 `building["custom_asset"]` 与 `data/custom_models/manifest.json` 中是否存在该 `building.id` 的 `.glb`；若存在，用 `trimesh` 读取并按 `anchor / scale / rotation_deg / offset` 变换到建筑局部 ENU 位置，挂载为 `lod: "custom"` 的子网格集合（沿用同一个 `entity_id`），无缝融入整校 `campus_scene.glb` 与离线几何校验。
2. **前端运行期（轻量预览扩展）**：若 `campus_scene.json` 中某建筑声明了可访问的 `custom_asset` 路径且整校 GLB 未内嵌该精模，前端可按 `building_id` 异步加载该 `.glb` 替换同 `entityId` 的程序化子网格，仍保持选中与属性联动。
3. **自动回退**：外部文件缺失、解析失败或几何校验不通过时，输出清晰告警日志并自动回退到程序化 `lod2` / `lod1.5`，绝不导致整校构建或前端白屏。

## 5. 分阶段整改任务清单与协作边界

| 阶段 | 核心目标 | 主要产出与验收标准 |
|---|---|---|
| **第一阶段（P0 修复）** | 消除导航穿楼/绕路、搜索误匹配、实体/网格混乱、补齐契约与基线 | `docs/03-data-contracts.md` v0.4 落盘；教学楼 3→7/5→2/5→4 及 3/4/8 穿楼修复；「东门」搜索准确；建筑实体数显示 241 且多子网格编辑一致；整改前基线与 P0 自动化测试落盘 |
| **第二阶段（P1 真实度）** | 降低默认高度占比、优化重点建筑群与环境细节、评估 DEM | 真实校园资源索引建立；默认高度占比显著下降并标注 `height_source`/`confidence`；补充道路标线/植被/照明等环境细节；DEM 可行性结论落盘 |
| **第三阶段（P1 性能与视觉）** | Draw Calls 降 60%+、三档画质、优化雾效/天空/光影与材质 | 材质共享缓存 + InstancedMesh + 动态 LOD + 静止降载；全景 Draw Calls 较基线（1,634）大幅下降；提供修改前后同视角截图与实测 FPS 对比 |
| **第四阶段（全量验收）** | 离线+CI 全量回归、468 条重叠分类、Windows 打包验证、统一整改报告 | Linux + Windows GitHub Actions 全绿；468 条包围盒告警明确区分真穿模与误报；同步更新 README/CHANGELOG/文档；由总负责人交付统一中文整改报告 |

## 6. 界面范围变更（2026-12-21 用户确认）

用户要求默认只标注主要地标，并删除自定义修改控件。`main` 上已去掉左侧「地标建筑标注」「视角切换」「光照与环境」，以及右侧「属性与编辑」。左侧「图层管理」「校园路径导航」和顶部导入、导出、重置视角保留。地面网格和坐标轴默认隐藏。`explore` 分支不在这次界面改动范围内。

数据契约里的实体与网格分离、选中联动仍然有效：点选一栋多子网格建筑时，仍按整栋 `entity_id` 高亮。高度、材质的界面编辑入口已按用户要求移除，不再作为当前界面功能描述。
