# 校园三维植被系统架构与接口规范（explore 分支）

> 适用工作区：`/workspace/campus-3d-explore`（`explore` 分支，基线 `59751be`），不改动 `main` 分支，不破坏第三人称角色控制、碰撞、大地图及既有静态合批/LOD。

## 1. 设计原则

1. **复用已有成果，增量扩展**：直接复用此前已核验的 CC0 轻量化树皮与透明树叶簇贴图（`data/textures/vegetation/`）与 `vegetation.json` 契约，在 `explore` 中补齐**建筑周围**与**九龙湖沿岸**两类场景布置。
2. **数据与渲染解耦**：离线生成 `data/processed/vegetation.json`（ENU Z-up 坐标，固定随机种子），前端通过 `THREE.InstancedMesh` + 分块/分级距离 LOD 实例化渲染，**不纳入 `staticBatch`**，也不烘焙进 `campus_scene.glb`。
3. **接入现有 LOD 主循环**：复用 `app/src/core/runtimeLod.ts` 已预留的 `registerLodUpdater(fn)` 每帧回调，与第三人称地面探索视距和大地图俯视视距自然联动。
4. **复用现有「绿化」图层开关**：植被组挂入 `layerGroups.green` 下，不改 UI 布局；不触发建筑点击气泡，导出 GLB/OBJ 时自动过滤运行时植被实例。

---

## 2. 数据契约：`data/processed/vegetation.json`

- **路径**：`data/processed/vegetation.json`（同步纳入 `app/vite.config.ts` 的静态打包资产）。
- **坐标系**：局部 ENU（Z-up，米），前端转 Three.js Y-up：`(x, z, -y)`。

```json
{
  "schema_version": "0.1",
  "crs": "local_enu_m",
  "seed": 20261221,
  "summary": {
    "total": 6800,
    "by_species": {
      "broadleaf_tree": 2400,
      "street_tree": 2200,
      "lakeside_tree": 400,
      "shrub": 1800
    },
    "by_source": {
      "forest": 220,
      "wood": 2800,
      "scrub": 650,
      "roadside": 2200,
      "building_around": 530,
      "lakeside": 400
    }
  },
  "instances": [
    {
      "id": "veg:00001",
      "species": "lakeside_tree",
      "source": "lakeside",
      "source_id": "osm:way/...",
      "position": [120.5, -84.2, 0.0],
      "rotation_z": 1.57,
      "height": 8.4,
      "crown_scale": 1.05,
      "color_tint": "#4f7a3e"
    }
  ]
}
```

### 字段取值
- `species`：`broadleaf_tree`（林地常绿乔木）、`street_tree`（道路法桐/行道树）、`lakeside_tree`（九龙湖滨水乔木，可选与 `broadleaf_tree` 共享模型但独立色偏/比例）、`shrub`（灌木丛）。
- `source`：`forest` / `wood` / `scrub` / `roadside` / `building_around` / `lakeside`。

---

## 3. 五类空间布置与硬性避让规则

1. **林地与灌木区**（`green[]` 中 `forest` / `wood` / `scrub`）：泊松盘/抖动网格布置林地乔木与下层灌木。
2. **道路两侧**（校内主次干道）：道路半宽外偏 `1.8~2.5 m`，间距 `12~16 m` 布置 `street_tree`。
3. **建筑周围**（`buildings[]` 外围绿带）：在主要教学楼/图书馆/宿舍外轮廓外偏 `3.5~6.0 m` 处按自然簇团稀疏点缀灌木与小型乔木（优先低矮灌木，避开主入口广场与出入口通道）。
4. **九龙湖沿岸**（`water[]` 中的湖泊/池塘岸线）：沿水体边界外偏 `2.5~5.5 m` 布置滨水乔木（间距 `10~15 m`）与低矮灌木，形成滨水景观带且不落水。
5. **开阔区保留与零重叠校验**：
   - 严格保持 `osm:way/171397239`（李文正图书馆前大草坪，含角色出生点 `(-144.5, -120.0)` 周边）与全部 `pitch` / `track` 运动场完全开阔；
   - 与建筑轮廓留白：乔木 `>= 2.5 m`、灌木 `>= 1.2 m`；
   - 与全部道路路面留白：`>= 1.0 m`；
   - 与全部水体留白：`>= 1.5 m`；
   - 仅保留在 `campus_boundary` 内，且同类乔木间距 `>= 4.5 m`。

---

## 4. 轻量化模型、InstancedMesh 与 LOD 规范

- **贴图资源**：复制 CC0 轻量贴图至 `/workspace/campus-3d-explore/data/textures/vegetation/`（`bark_color.jpg`、`bark_normal.jpg`、`bark_camphor_color.jpg`、`foliage_broadleaf.png`、`foliage_shrub.png`，总计约 `905 KB`）并随构建打包。
- **渲染模块**：新增 `/workspace/campus-3d-explore/app/src/core/vegetation.ts`：
  - 禁止球体/圆锥体；采用「带树皮贴图的锥台树干+分枝」+「带 AlphaTest 树叶簇贴图的多层交叉树冠面片」，通过 `THREE.InstancedMesh` + `setColorAt` 表达高度、朝向、冠幅与自然色差。
  - 按空间网格（如 `160 m × 160 m` 区块）分块管理，注册到 `runtimeLod.ts` 的 `registerLodUpdater(camera, mode)`：
    - **第三人称地面探索（`explore`）**：近景（`< 180 m`）启用完整 LOD0 树干+多层叶卡；中景（`180~520 m`）切换精简 LOD1 交叉冠面片（灌木在 `> 220 m` 隐藏）；远景（`> 520 m`）视块剔除或极简远景，保持 Draw Calls 低位稳定。
    - **大地图俯视（`overview`）**：统一切至轻量 LOD1 乔木冠面片并隐藏小灌木，避免全景俯视时三角面暴涨。
  - `selector.ts` 不拾取植被，`exporter.ts` 导出前排除运行时植被实例组。
