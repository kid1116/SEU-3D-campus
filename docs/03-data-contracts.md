# 03 · 数据契约与接口规范

> 本文档是模块间对接的唯一依据。修改数据格式、坐标系或接口前，先更新本文档。
> 当前契约版本：`schema_version: "0.4"`，**100% 向后兼容 `"0.1"` / `"0.2"` / `"0.3"`**（所有新增字段均为可选，缺失时按约定的默认值回退）。

## 1. 统一数据流

```
OSM / GeoJSON（+ 可选 DEM + 参考资料 + data/custom_models/*.glb）
        │  ingest：筛选、清洗、分类、投影、出入口与别名挂接
        ▼
标准化中间场景  campus_scene.json（+ road_graph.json + 可选 features.geojson）
        │  build：程序化生成三维网格 / 载入 custom_asset 替换指定建筑
        ▼
三维网格（内存，按 entity_id 与 material_part 组织）
        │  export：坐标轴转换（Z-up → Y-up）、米制 UV、打包
        ▼
3D 资产  glTF 2.0（.glb / .gltf）、OBJ（.obj + .mtl）
```

- 中间场景以 JSON 为主，便于阅读、调试与版本管理。
- `road_graph.json` 为独立导航路网文件，由 `active_scene.json` 指向。
- 可选 `features.geojson` 保存标准化后的二维要素（局部坐标），用于检查与调试。

## 2. 坐标系约定

### 2.1 输入与投影

- 输入坐标：WGS84 经纬度（EPSG:4326）。
- 原点：由配置指定的校园中心点 `(lon0, lat0)`。
- 投影：以原点为中心的局部**东-北-天（ENU）**米制坐标系（Azimuthal Equidistant，`+proj=aeqd +lat_0=lat0 +lon_0=lon0`），校园尺度下误差可忽略。

ENU 定义（建模侧，**Z-up**）：

| 轴 | 方向 | 单位 |
|---|---|---|
| X | 东（East） | 米 |
| Y | 北（North） | 米 |
| Z | 天（Up），基准面为 0 | 米 |

### 2.2 建模侧（Z-up）→ 渲染 / glTF 侧（Y-up）

glTF 规定 **Y-up、右手系**。统一转换规则：

```
(x_gltf, y_gltf, z_gltf) = (x_enu, z_enu, -y_enu)
```

逆变换：

```
(x_enu, y_enu, z_enu) = (x_gltf, -z_gltf, y_gltf)
```

规则：
- 坐标轴转换**只在导出层（export）进行**，ingest 与 build 一律使用 ENU Z-up。
- OBJ 默认按 Z-up 导出（ENU 原样）；如需 Y-up，通过参数 `--up-axis y` 应用同一转换规则。
- 前端 Three.js 为 Y-up，直接加载导出的 glTF 即可，不再做二次转换。
- 地面多边形的顶点顺序与三角面法线需保证朝上；导出后进行法线检查。

## 3. `campus_scene.json` 结构（v0.4）

### 3.1 顶层结构

```json
{
  "schema_version": "0.4",
  "name": "seu-jiulonghu-campus",
  "crs": {
    "input": "EPSG:4326",
    "local": "ENU",
    "up_axis": "z",
    "unit": "meter"
  },
  "origin": { "lon": 118.8156, "lat": 31.8891, "alt": 0.0 },
  "bounds": { "min_x": -1100, "min_y": -900, "max_x": 1100, "max_y": 1100 },
  "defaults": {
    "building_height": 15.0,
    "level_height": 3.6,
    "road_width": { "primary": 14.0, "secondary": 10.0, "residential": 6.0, "footway": 2.5, "default": 4.0 },
    "roof": "flat"
  },
  "buildings": [],
  "roads": [],
  "water": [],
  "green": [],
  "campus_boundary": null,
  "landmarks": [],
  "terrain": null,
  "sources": []
}
```

### 3.2 顶层字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema_version` | string | 是 | 结构版本，当前 `"0.4"`（向后兼容 `"0.1"` / `"0.2"` / `"0.3"`） |
| `name` | string | 是 | 场景名称（来自配置） |
| `crs` | object | 是 | 坐标系说明 |
| `origin` | object | 是 | 原点经纬度 `lon`、`lat`，可选高程 `alt`（海拔基准米） |
| `bounds` | object | 是 | 场景在局部坐标中的包围范围（米） |
| `defaults` | object | 是 | 缺省参数：默认建筑高度、层高、各类道路宽度、默认屋顶 |
| `buildings` | array | 是 | 建筑实体列表（每一条记录代表 1 栋独立建筑实体） |
| `roads` | array | 是 | 道路列表 |
| `water` | array | 是 | 水体列表 |
| `green` | array | 是 | 绿地列表 |
| `campus_boundary` | object \| null | 否 | 校区外围轮廓与校门点位 |
| `landmarks` | array | 否 | 地标标注列表 |
| `terrain` | object \| null | 否 | 地形与高程元数据，无 DEM 时为 `null` |
| `sources` | array | 否 | 数据来源与许可说明 |

### 3.3 几何表示

- 坐标均为局部 ENU 米制，二维点写作 `[x, y]`，三维点写作 `[x, y, z]`。
- 多边形：`[[x, y], ...]`，首尾点可重复也可不重复，读取方需兼容；可含 `holes`。
- 线：`[[x, y], ...]`。

### 3.4 要素字段

#### `buildings[]`（建筑实体）

| 字段 | 类型 | 必填 | 说明（v0.4 扩展字段均可选，缺省按旧版回退） |
|---|---|---|---|
| `id` | string | 是 | 唯一建筑实体 ID，如 `osm:way/300030310` 或 `gate_struct:west` |
| `name` | string \| null | 否 | 规范中文名称 |
| `aliases` | string[] | 否 | **v0.4 新增**：建筑别名列表，如 `["南门", "九龙湖正门"]`、`["教三", "教学楼三"]`，用于搜索精确/别名优先匹配 |
| `polygon` | array | 是 | 外环坐标 `[[x, y], ...]` |
| `holes` | array | 否 | 内环列表 |
| `height` | number \| null | 否 | 建筑高度（米）；缺失时按 `levels × level_height`，再缺失则用 `defaults.building_height` |
| `height_source` | string | 否 | **v0.4 新增**：高度来源枚举：`"measured"`（实测）/ `"official"`（官方公开参数）/ `"osm_height"`（OSM height 标签）/ `"osm_levels"`（OSM 层数推算）/ `"official_levels"`（官方或公开资料只给出层数，高度仍按 `levels × level_height` 推算，不是官方米数）/ `"photo_estimated"`（实拍估算）/ `"default"`（默认高度回退）。`"official"` 仅用于官方公开了建筑高度米数的情况 |
| `confidence` | string | 否 | **v0.4 新增**：数据可信度枚举：`"high"`（官方/实测核验）/ `"medium"`（多源交叉或 OSM 标签推算）/ `"low"`（默认值或单源推测）/ `"unverified"`（待核实） |
| `levels` | integer \| null | 否 | 地上层数 |
| `min_height` | number | 否 | 底部相对建筑地坪高度，默认 `0` |
| `elevation` | number \| null | 否 | **v0.4 新增**：建筑基底地形高程（米，相对场景 `origin.alt` 基准面），缺省为 `0.0` |
| `entrances` | array | 否 | **v0.4 新增**：建筑真实出入口列表，用于导航优先接入，禁止直接用建筑质心穿楼连线。每项结构见下表 |
| `roof` | string | 否 | 屋顶样式，默认 `flat` |
| `lod` | string | 否 | 细节层次：`"lod1"`（平顶挤出）/ `"lod1.5"`（多材质立面）/ `"lod2"`（实拍精细外观）/ `"custom"`（外部精模替换） |
| `style` | object \| null | 否 | LOD2 外观样式配置（`preset`、`roof`、`facade`、`palette`） |
| `custom_asset` | string \| object \| null | 否 | **v0.4 完善**：外部精细 `.glb` 资产路径（相对仓库根目录，如 `"data/custom_models/osm_way_300030310.glb"`）或配置对象 `{ path, up_axis?, scale?, rotation_deg?, offset?, anchor?, license?, source? }`；存在且校验通过时替换程序化网格 |
| `tags` | object | 否 | 保留的原始属性 |

**`buildings[].entrances[]` 子结构（v0.4 新增）**：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 出入口唯一 ID，建议 `<building_id>#ent:<index_or_name>` |
| `name` | string \| null | 否 | 中文名称，如 `"南门主入口"`、`"东侧连廊口"` |
| `position` | array | 是 | ENU 坐标 `[x, y]` 或 `[x, y, z]`，必须位于建筑外轮廓边缘或合法开口处 |
| `type` | string | 否 | `"main"`（主入口）/ `"side"`（侧门）/ `"pedestrian"`（人行口）/ `"vehicle"`（车行口）/ `"corridor"`（连廊口），默认 `"main"` |
| `walkable` | boolean | 否 | 行人可通行，默认 `true` |
| `bikeable` | boolean | 否 | 自行车可通行，默认 `false` |
| `confidence` | string | 否 | `"high"` / `"medium"` / `"low"` / `"unverified"` |
| `source` | string \| null | 否 | 来源说明（如 OSM `entrance=*`、官方平面图、实拍核验） |

#### `roads[]`（道路要素）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 唯一标识 |
| `name` | string \| null | 否 | 名称 |
| `line` | array | 是 | 中心线坐标 `[[x, y], ...]` |
| `type` | string | 是 | 道路类型（`primary` / `secondary` / `tertiary` / `residential` / `service` / `footway` / `cycleway` / `pedestrian` / `path` / `steps` …） |
| `width` | number \| null | 否 | 宽度（米）；缺失时按 `type` 查 `defaults.road_width` |
| `walkable` | boolean | 否 | **v0.4 新增**：行人是否可通行（缺省按 `type` 推断，通常 `true`） |
| `bikeable` | boolean | 否 | **v0.4 新增**：自行车是否可通行（`steps` 为 `false`，`cycleway`/`residential`/`service`/`footway` 视 OSM `bicycle` 标签决定） |
| `drivable` | boolean | 否 | **v0.4 新增**：机动车是否可通行（`primary`/`secondary`/`tertiary`/`residential`/`service` 为 `true`，步行道/台阶为 `false`） |
| `elevation` | number[] \| number \| null | 否 | **v0.4 新增**：道路高程（单值或与 `line` 等长的高程数组，米），缺省 `0.0` |
| `confidence` | string | 否 | **v0.4 新增**：数据可信度（`"high"` / `"medium"` / `"low"` / `"unverified"`） |
| `tags` | object | 否 | 原始 OSM 属性 |

#### `water[] / green[]`

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 唯一标识 |
| `name` | string \| null | 否 | 名称 |
| `polygon` | array | 是 | 外环坐标 |
| `holes` | array | 否 | 内环列表 |
| `kind` | string | 否 | 子类型，如 `lake`、`grass`、`forest` |
| `elevation` | number \| null | 否 | **v0.4 新增**：水面/绿地基准高程（米），缺省 `0.0` |

#### `campus_boundary`

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `name` | string | 否 | 校区名称，如 `东南大学九龙湖校区` |
| `polygon` | array | 是 | 校区外围轮廓外环坐标 `[[x, y], ...]`（ENU 米制） |
| `gates` | array | 否 | 校门列表，每项 `{ "id": "gate:south", "name": "九龙湖校区南门", "aliases": ["南门"], "position": [x, y, 0], "building_id": "osm:way/300020032", "landmark_id": "lm:29" }`。`position` 为通行口锚点，双侧门楼的绑定与距离口径见 §4.3 |

#### `landmarks[]`（地标标注）

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 唯一地标 ID，如 `lm:28` |
| `name` | string | 是 | 规范中文名称，如 `九龙湖校区东门` |
| `aliases` | string[] | 否 | **v0.4 新增**：常用简称/别名，如 `["东门", "九龙湖东门"]`，供搜索精确/别名优先匹配 |
| `category` | string | 是 | 类别：`library` / `teaching` / `landmark` / `canteen` / `dorm` / `gym` / `gate` / `lake` / `transit` / `other` |
| `position` | array | 是 | 标注锚点 `[x, y, z]`（ENU Z-up 米制） |
| `building_id` | string \| null | 否 | 关联的 `buildings[].id`（实体级绑定，校门/地标有对应 3D 建筑实体时必须填写，避免一门多候选）。双侧门楼校门填写主门楼 ID，距离校验按 §4.3 对门楼整体计算，不按单翼轮廓 |
| `entrance_ids` | string[] | 否 | **v0.4 新增**：关联的出入口 ID 列表，供导航直接定位合法入口 |
| `priority` | integer | 否 | `1` 核心地标（默认常显），`2` 次级地标，默认 `1` |
| `confidence` | string | 否 | **v0.4 新增**：位置与属性可信度 |
| `description` | string \| null | 否 | 简短中文说明 |
| `meta` | object \| null | 否 | 扩展元信息（如地铁站 `{ "line": "3号线", "color": "#009A44" }`） |

#### `road_graph.json`（独立导航路网文件，v0.4 完善）

由 `active_scene.json` 的 `road_graph` 字段指向，作为前端与离线校验的**唯一权威导航路网**（`campus_scene.json` 内嵌的 `routing_graph` 仅作旧版兼容，不再作为主路网膨胀场景体积）：

```json
{
  "schema_version": "0.4",
  "scene_id": "seu_jiulonghu_campus",
  "scene_name": "seu-jiulonghu-campus",
  "crs": { "input": "EPSG:4326", "local": "ENU", "up_axis": "z", "unit": "meter" },
  "walk_speed_mps": 1.35,
  "bike_speed_mps": 4.2,
  "nodes": [
    { "id": "n0", "x": 947.177, "y": -645.417, "z": 0.0, "in_main": true, "kind": "road" }
  ],
  "edges": [
    {
      "id": "e0",
      "u": "n0",
      "v": "n1",
      "length_m": 1048.229,
      "road_type": "secondary",
      "name": "东南大学路",
      "walkable": true,
      "bikeable": true,
      "drivable": true,
      "bridge": false,
      "tunnel": false,
      "is_synthetic": false,
      "confidence": "high",
      "geometry": [[947.177, -645.417], [570.704, -656.866]]
    }
  ],
  "landmark_nodes": [
    {
      "landmark_id": "lm:1",
      "building_id": "osm:way/300030310",
      "name": "李文正图书馆",
      "category": "library",
      "entrance_id": "osm:way/300030310#ent:south",
      "entrance_pos": [x, y],
      "node_id": "n215",
      "access_distance_m": 8.4,
      "snap_dist_m": 8.4,
      "access_line": [[x, y], [nx, ny]],
      "access_valid": true,
      "confidence": "high",
      "position": [x, y, z]
    }
  ],
  "stats": { "node_count": 832 }
}
```

- **向后兼容**：读取方需同时兼容节点/边 ID 为字符串（v0.4 现行 `"n0"` / `"e0"`）或整型（旧版 `0`），并兼容 `landmark_nodes` 为数组或字典；`bikeable` 缺失时按 `walkable && road_type !== 'steps'` 推断；`bridge` / `tunnel` 缺失时视为 `false`；`z` 缺失时视为 `0.0`。
- **接入规则**：地标/建筑优先通过 `entrances` 垂直投影到最近**可通行**道路边并动态拆边插点（`kind: "entrance_snap"`），严禁拿建筑中心点与路网节点直接拉直线穿过其他建筑或水体；任何自动补连边必须标记 `is_synthetic: true` 并通过障碍物相交检测，无法确认连通的标记 `confidence: "unverified"`，禁止为凑 100% 连通虚构穿楼道路。

#### `terrain`（地形高程元数据）

```json
{
  "file": "data/processed/terrain_dem.tif",
  "source": "SRTM / Copernicus DEM 30m / 实测控制点",
  "datum": "relative_to_origin_alt",
  "resolution_m": 30.0,
  "min_elevation_m": 0.0,
  "max_elevation_m": 12.5,
  "bounds": { "min_x": -1100, "min_y": -900, "max_x": 1100, "max_y": 1100 },
  "confidence": "medium"
}
```

无 DEM 数据时保持 `terrain: null`，所有要素 `elevation` 缺省按 `0.0` 处理。

## 4. 统一 ID 映射与实体/网格分离契约（v0.4 核心约定）

### 4.1 四类 ID 的唯一映射规则

| 层级 | ID 字段 | 示例 | 约束 |
|---|---|---|---|
| 建筑实体 | `buildings[].id` | `osm:way/300030310`、`gate_struct:west` | 全局唯一，是建筑的**主标识（Primary Key）** |
| 地标标注 | `landmarks[].id` + `building_id` | `lm:28` → `building_id: "osm:way/300020032"` | 一个实体对应至多一个主地标；通过 `aliases` 支持简称检索，不造重复地标 |
| 导航挂接 | `road_graph.landmark_nodes[]` | `landmark_id` + `building_id` + `entrance_id` + `node_id` | 统一绑定到实体与合法出入口，禁止仅凭名称模糊匹配 |
| glTF 渲染子网格 | 父节点 `name = <building_id>`，子节点 `name = <building_id>__<part>` | `osm:way/300030310__stone_wall` | 子节点 `extras` 必须同时携带 `entity_id`（同 `parent_id` = `<building_id>`）与 `part`（材质/部位键） |

### 4.2 建筑实体数量 vs 渲染网格数量（解决 241 → 1033 问题）

当前全校共有 **241 栋建筑实体**，但因 LOD1.5/LOD2 按材质拆分子网格，导出 GLB 后包含 **1,033 个建筑子网格**（全场景 1,609 个网格）。为避免用户困惑和编辑不同步，前后端严格遵守以下口径：

1. **图层面板计数**：默认显示**逻辑实体数量**（如「建筑 `241`」），可按需在副文本或底部状态栏展示**渲染网格数 / Draw Calls**（如「对象/网格：1,609（建筑实体 241）」）。
2. **前端数据索引**：`SceneLoadSummary` 区分 `entityCounts: Record<LayerCategory, number>`（按唯一 `entity_id` 去重计数）与 `meshCounts: Record<LayerCategory, number>`（实际 `THREE.Mesh` 数）；保留 `counts` 字段作为 `entityCounts` 的别名以兼容旧调用。
3. **整栋联动编辑**：同一 `entity_id` 下的所有子网格共享同一份实体级 `FeatureMetadata`（或在更新高度、显隐、材质、名称、导出时通过 `getMeshesByEntityId(entityId)` 同步作用于整栋全部子网格），并且**保留每个子网格的 `part` 键**，不覆盖原始部位标识，确保导出再导入前后一致。


### 4.3 双侧门楼的地标绑定与距离口径

南门、北门、东门在 OSM 中各由左右两栋门楼组成。建模时由主 ID 生成整座门区，副 ID 列入 `suppress_building_ids`，因此副门楼不出现在 `buildings[]` 中，其轮廓保存在主门楼的 `style.pair_building_id` 与 `style.pair_polygon`。

| 校门 | 地标 | 主门楼（`building_id`） | 副门楼（已抑制，轮廓在 `style.pair_polygon`） |
|---|---|---|---|
| 南门 | `lm:29` | `osm:way/300020032` | `osm:way/300020037` |
| 北门 | `lm:27` | `osm:way/300165432` | `osm:way/300165442` |
| 东门 | `lm:28` | `osm:way/300162244` | `osm:way/300162243` |

西门 `gate_struct:west`、东北门 `gate_struct:northeast` 没有双侧 OSM 门楼，仍按所绑定实体自身轮廓计算距离。

绑定规则：

1. `landmarks[].building_id`、`campus_boundary.gates[].building_id` 与 `road_graph.landmark_nodes[].building_id` 继续指向**主门楼 ID**。主门楼是整座门区的渲染实体，副门楼不是独立建筑实体。
2. 校门地标的 `position`，以及 `campus_boundary.gates[].position`，表示**通行口 / 道路中心锚点**，允许落在两翼门楼之间的开口，或落在门区外侧的道路中心线上。不得为了贴近单翼轮廓而移动已验收的门楼模型，也不得移动通行口地标。
3. 地标与建筑的距离上限保持 **15 m**，不得调大该上限来消除告警。
4. 当绑定建筑带有 `style.pair_polygon`（双侧门楼）时，距离按**门楼整体**计算：取主门楼轮廓与 `style.pair_polygon` 的并集，再取其**凸包**。凸包覆盖两翼之间的通行口。地标点到该凸包的平面最短距离为校验距离，点在凸包内记为 `0`。没有 `style.pair_polygon` 时，仍按所绑定建筑自身轮廓计算。
5. 不得用单翼建筑的轴对齐包围盒或单翼多边形距离代替上述整体距离。单翼距离会把位于通行口的地标误判为偏离。
6. 当前数据中，地标的 `entrance_ids` 使用 `<主门楼 id>#ent:gate`，通行口坐标与地标平面位置一致；五座校门的 `buildings[].entrances` 目前为空。该 `#ent:gate` 表示通行口锚点，不要求先在门楼轮廓上补一个入口点。

按当前 `data/processed/campus_scene.json` 实测（平面距离，米）：

| 校门 | 地标到主门楼多边形 | 地标到主门楼包围盒 | 地标到门楼整体凸包 |
|---|---|---|---|
| 南门 `lm:29` | 21.87 | 21.62 | **0.00**（在凸包内） |
| 北门 `lm:27` | 15.94 | 15.50 | **10.56**（在凸包外，位于两江东路中心线） |
| 东门 `lm:28` | 9.29 | 9.10 | **0.00**（在凸包内） |

北门地标不在两翼凸包内部，但到门楼整体凸包为 `10.56 m`，仍低于 `15 m`。南门、东门的通行口位于两翼之间，整体距离为 `0`。

## 5. 外部 Blender 精细模型接入机制（`custom_asset`）

详见 `docs/05-quality-overhaul-architecture.md` 第 4 节。核心规则：
- 存放路径：`data/custom_models/<sanitized_building_id>.glb`（可选统一索引 `data/custom_models/manifest.json`），或在 `config/seu_jiulonghu_campus.yaml` / `campus_scene.json` 的 `buildings[].custom_asset` 指定路径。
- 建模与导出规范：Blender 导出 `.glb`，**Y-up（+Y 上、+X 东、-Z 北）、1 单位 = 1 米**，模型原点位于建筑基底中心（`Y = 0` 贴地），面数预算单栋建议 `≤ 30,000` 三角面、贴图 `≤ 2K`。
- 管线与前端替换优先级：`custom_asset`（存在且校验通过） > 程序化 `lod2` > 程序化 `lod1.5` > 默认 `lod1`；若外部文件缺失或校验失败，记录警告并自动回退到程序化模型，不中断整校构建。

- **当前实现状态（2026-12-21）**：`ingest.py` 会把配置中的 `custom_asset` 写入建筑记录，但 `build.py` 尚未按 `building_id` 加载外部 `.glb` 并替换程序化网格；仓库里也还没有 `data/custom_models/`。以上是后续接入规范，不是已经跑通的替换流程。

## 6. 模块接口与产物路径约定

### 6.1 命令行接口（CLI）

统一入口：`python -m campus3d <子命令>`（`ingest` / `build` / `export` / `run`）。退出码：`0` 成功，`2` 参数错误，`3` 输入数据错误，`1` 处理失败。

### 6.2 产物路径与加载顺序

- 默认场景指针 `data/processed/active_scene.json`：
  ```json
  {
    "scene_id": "seu_jiulonghu_campus",
    "scene_json": "campus_scene.json",
    "glb": "campus_scene.glb",
    "road_graph": "road_graph.json"
  }
  ```
- 前端加载顺序：优先读取 `active_scene.json` 指向的场景、伴随 JSON 与 `road_graph.json`；缺失时回退到 `data/processed/campus_scene.glb` 或内置样例。

### 6.3 搜索与导航交互规范（v0.4 完善）

- **四级搜索优先级**：① 规范名精确匹配 → ② `aliases` 别名精确匹配 → ③ 地标（`landmarks`）前缀/包含优先（按 `priority` 排序，校门/核心地标高于附属配套建筑）→ ④ 其余建筑模糊匹配。由此杜绝搜「东门」命中「东南大学东门快递服务中心」的问题。
- **导航路径渲染**：直接沿 `road_graph.json` 边几何折线（加合法 `access_line`）渲染，**禁止用大张力样条曲线过度平滑导致路线偏离道路或切进建筑**；仅允许在路口处做极小倒角（且需保证不侵入障碍物）。

## 7. 变更记录

| 日期 | 变更 | 说明 |
|---|---|---|
| 初版 | 创建文档 | 定义 schema_version 0.1 |
| 2026-12-19 | 升级至 0.2 | 新增 `campus_boundary`、`landmarks`、`active_scene.json` |
| 2026-12-19 | 升级至 0.3 | 新增 `routing_graph` / `road_graph.json` 路网拓扑、地图式相机与导航交互规范 |
| 2026-12-19 | 补充交通地标 | `landmarks.category` 新增 `transit` 及 `meta` |
| 2026-12-20 | 补充 LOD2 字段 | `buildings[]` 新增可选 `lod`、`style`、`custom_asset` |
| 2026-12-21 | 升级至 0.4 | 新增 `entrances`、`height_source`、`confidence`、`aliases`、步行/骑行/机动车通行权限、`elevation`；统一四类 ID 映射与实体/网格分离口径；明确 Blender `custom_asset` 替换与四级搜索规范（完全向后兼容 0.1–0.3） |
| 2026-12-21 | 补充双侧门楼绑定口径 | 南/北/东门地标绑定主门楼 ID；地标位于通行口时，15 m 距离按主门楼与 `style.pair_polygon` 并集的凸包计算，不按单翼轮廓，也不上调上限 |
| 2026-12-21 | 区分官方米数与官方层数 | `height_source` 新增 `official_levels`：官方只给层数时不得标 `official`，避免把推算高度计为官方高度 |
