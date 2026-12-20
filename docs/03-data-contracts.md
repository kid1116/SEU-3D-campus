# 03 · 数据契约与接口规范

> 本文档是模块间对接的唯一依据。修改数据格式、坐标系或接口前，先更新本文档。

## 1. 统一数据流

```
OSM / GeoJSON（+ 可选 DEM）
        │  ingest：筛选、清洗、分类、投影
        ▼
标准化中间场景  campus_scene.json（+ 可选 features.geojson）
        │  build：程序化生成三维网格
        ▼
三维网格（内存）
        │  export：坐标轴转换、材质、打包
        ▼
3D 资产  glTF 2.0（.glb / .gltf）、OBJ（.obj + .mtl）
```

- 中间场景以 JSON 为主，便于阅读、调试与版本管理。
- 可选 `features.geojson` 保存标准化后的二维要素（局部坐标），用于检查与调试。

## 2. 坐标系约定

### 2.1 输入与投影

- 输入坐标：WGS84 经纬度（EPSG:4326）。
- 原点：由配置指定的校园中心点 `(lon0, lat0)`。
- 投影：以原点为中心的局部**东-北-天（ENU）**米制坐标系。MVP 使用以原点为中心的局部方位等距投影（Azimuthal Equidistant，`+proj=aeqd +lat_0=lat0 +lon_0=lon0`），校园尺度下误差可忽略。

ENU 定义（建模侧）：

| 轴 | 方向 | 单位 |
|---|---|---|
| X | 东（East） | 米 |
| Y | 北（North） | 米 |
| Z | 天（Up），地面基准为 0 | 米 |

建模侧采用 **Z-up**。

### 2.2 建模侧（Z-up）→ 渲染 / glTF 侧（Y-up）

glTF 规定 **Y-up、右手系**。统一转换规则：

```
(x_gltf, y_gltf, z_gltf) = (x_enu, z_enu, -y_enu)
```

即：东 → +X，天 → +Y，北 → −Z。该变换为旋转，保持右手系与朝向。

逆变换：

```
(x_enu, y_enu, z_enu) = (x_gltf, -z_gltf, y_gltf)
```

规则：
- 坐标轴转换**只在导出层（export）进行**，ingest 与 build 一律使用 ENU Z-up。
- OBJ 默认按 Z-up 导出（ENU 原样），并在导出说明中注明；如需 Y-up，通过参数 `--up-axis y` 应用同一转换规则。
- 前端 Three.js 为 Y-up，直接加载导出的 glTF 即可，不再做二次转换。
- 地面多边形的顶点顺序与三角面法线需保证朝上；导出后进行法线检查。

## 3. `campus_scene.json` 结构

### 3.1 顶层结构

```json
{
  "schema_version": "0.3",
  "name": "sample-campus",
  "crs": {
    "input": "EPSG:4326",
    "local": "ENU",
    "up_axis": "z",
    "unit": "meter"
  },
  "origin": { "lon": 120.00, "lat": 30.00, "alt": 0.0 },
  "bounds": { "min_x": -800, "min_y": -600, "max_x": 800, "max_y": 600 },
  "defaults": {
    "building_height": 12.0,
    "level_height": 3.2,
    "road_width": { "primary": 12.0, "secondary": 8.0, "residential": 6.0, "footway": 2.0, "default": 4.0 },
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

> 示例中的经纬度为示意值，实际由配置文件指定，不绑定特定学校。

### 3.2 顶层字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema_version` | string | 是 | 结构版本，当前 `"0.3"`（向后兼容 `"0.1"` / `"0.2"`）；不兼容变更时递增 |
| `name` | string | 是 | 场景名称（来自配置） |
| `crs` | object | 是 | 坐标系说明，见上 |
| `origin` | object | 是 | 原点经纬度 `lon`、`lat`，可选高程 `alt` |
| `bounds` | object | 是 | 场景在局部坐标中的包围范围（米） |
| `defaults` | object | 是 | 缺省参数：默认建筑高度、层高、各类道路宽度、默认屋顶 |
| `buildings` | array | 是 | 建筑列表，可为空 |
| `roads` | array | 是 | 道路列表 |
| `water` | array | 是 | 水体列表 |
| `green` | array | 是 | 绿地列表 |
| `campus_boundary` | object \| null | 否 | 校区整体外围轮廓与校门点位（v0.2 新增） |
| `landmarks` | array | 否 | 地标建筑物位置标注列表（v0.2 新增） |
| `terrain` | object \| null | 否 | 地形信息，MVP 为 `null`，M2 引入 DEM |
| `sources` | array | 否 | 数据来源与许可说明（如 OSM 的 ODbL） |

### 3.3 几何表示

- 坐标均为局部 ENU 米制，二维点写作 `[x, y]`。
- 多边形：`[[x, y], ...]`，首尾点可重复也可不重复，读取方需兼容；可含 `holes`。
- 线：`[[x, y], ...]`。

### 3.4 要素字段

**buildings**

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 唯一标识，如 `osm:way/123` |
| `name` | string \| null | 否 | 名称 |
| `polygon` | array | 是 | 外环坐标 |
| `holes` | array | 否 | 内环列表 |
| `height` | number \| null | 否 | 建筑高度（米）；缺失时按 `levels × level_height`，再缺失则用 `defaults.building_height` |
| `levels` | integer \| null | 否 | 层数 |
| `min_height` | number | 否 | 底部离地高度，默认 0 |
| `roof` | string | 否 | 屋顶样式，MVP 固定 `flat` |
| `tags` | object | 否 | 保留的原始属性 |
| `lod` | string | 否 | 细节层次：`lod1`（默认平顶挤出）或 `lod2`（精细外观建模） |
| `style` | object \| null | 否 | LOD2 外观样式配置（`preset`、`roof`、`facade`、`palette`） |
| `custom_asset` | string \| null | 否 | 可选外部精细 `.glb` 资产路径（存在时替换程序化网格） |

**roads**

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 唯一标识 |
| `name` | string \| null | 否 | 名称 |
| `line` | array | 是 | 中心线坐标 |
| `type` | string | 是 | 道路类型（primary / secondary / residential / footway …） |
| `width` | number \| null | 否 | 宽度（米）；缺失时按 `type` 查 `defaults.road_width` |

**water / green**

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 唯一标识 |
| `name` | string \| null | 否 | 名称 |
| `polygon` | array | 是 | 外环坐标 |
| `holes` | array | 否 | 内环列表 |
| `kind` | string | 否 | 子类型，如 `lake`、`grass`、`forest` |

**campus_boundary（v0.2 新增，用于校区整体外围框架）**

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `name` | string | 否 | 校区名称，如 `东南大学九龙湖校区` |
| `polygon` | array | 是 | 校区外围轮廓外环坐标 `[[x, y], ...]`（ENU 米制） |
| `gates` | array | 否 | 校门列表，每项 `{ "id": "gate-south", "name": "南门", "position": [x, y, 0] }` |

**landmarks（v0.2 新增，用于地标建筑物位置标注）**

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `id` | string | 是 | 唯一标识，如 `lm-library` |
| `name` | string | 是 | 地标中文名称，如 `李文正图书馆` |
| `category` | string | 是 | 类别：`library` / `teaching` / `landmark` / `canteen` / `dorm` / `gym` / `gate` / `lake` / `transit` / `other`（`transit` 用于地铁站等校外接驳点，允许位于 `campus_boundary` 外侧且 `building_id: null`） |
| `position` | array | 是 | 标注锚点 `[x, y, z]`（ENU Z-up 米制；`z` 建议为建筑顶面高度或 `0`） |
| `building_id` | string \| null | 否 | 关联的 `buildings[].id`，用于点击标注时同步高亮对应建筑 |
| `priority` | integer | 否 | 显示优先级：`1` 核心地标（默认常显），`2` 次级地标（按需/缩放显示），默认 `1` |
| `description` | string \| null | 否 | 简短中文说明 |
| `meta` | object \| null | 否 | 扩展元信息（如地铁站 `{ "line": "3号线", "color": "#009A44" }`） |

**road_graph.json（v0.3 新增，独立导航路网文件，由 `active_scene.json` 的 `road_graph` 字段指向）**

将导航路网独立为 `road_graph.json`（避免膨胀 `campus_scene.json`），由 Python 管线对 `roads` 做交叉口打断、端点吸附与主连通分量标注后导出，前端直接加载运行 A* / Dijkstra（零后端依赖）：

```json
{
  "schema_version": "0.2",
  "scene_name": "seu-jiulonghu-campus",
  "crs": { "input": "EPSG:4326", "local": "ENU", "up_axis": "z", "unit": "meter" },
  "walk_speed_mps": 1.35,
  "nodes": [
    { "id": 0, "x": 947.177, "y": -645.417, "in_main": true }
  ],
  "edges": [
    {
      "id": 0,
      "u": 0,
      "v": 1,
      "length_m": 1048.229,
      "road_type": "secondary",
      "name": "东南大学路",
      "walkable": true,
      "drivable": true,
      "geometry": [[947.177, -645.417], [570.704, -656.866]]
    }
  ],
  "landmark_nodes": {
    "lm:1": { "landmark_id": "lm:1", "name": "九龙湖", "node_id": 215, "access_distance_m": 50.41 }
  },
  "stats": { "node_count": 840 }
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `walk_speed_mps` | number | 否 | 默认步行速度（m/s，如 `1.35`），用于计算预计耗时 |
| `nodes[]` | array | 是 | `{ id: int, x: number, y: number, in_main: bool }`（ENU 米制；起终点吸附时优先选 `in_main == true` 防孤立断头路） |
| `edges[]` | array | 是 | `{ id: int, u: int, v: int, length_m: number, road_type: string, name: string\|null, walkable: bool, drivable: bool, geometry: [[x,y],...] }` |
| `landmark_nodes` | object | 否 | 按 `landmark_id` 索引的预挂接路网节点，加速地标间算路 |
**terrain（M2）**

| 字段 | 类型 | 说明 |
|---|---|---|
| `file` | string | 处理后的高程栅格路径 |
| `resolution` | number | 栅格分辨率（米） |
| `bounds` | object | 栅格范围 |

## 4. 配置文件

区域与参数通过配置指定，示例 `config/sample.yaml`：

```yaml
name: sample-campus
area:
  center: [120.00, 30.00]   # [lon, lat]，示意值
  radius: 800              # 米；或改用 bbox: [min_lon, min_lat, max_lon, max_lat]
inputs:
  osm: data/raw/sample.osm
  dem: null
output_dir: data/processed
```

## 5. 模块接口契约

### 5.1 命令行接口（CLI）

统一入口：`python -m campus3d <子命令>`

| 子命令 | 作用 | 主要参数 | 输出 |
|---|---|---|---|
| `ingest` | 导入并标准化 | `--config <yaml>`、`--out <dir>` | `<out>/campus_scene.json`（可选 `features.geojson`） |
| `build` | 生成三维网格 | `--scene <campus_scene.json>` | 内存网格；可选 `--dump <dir>` 保存中间结果 |
| `export` | 导出模型 | `--scene <campus_scene.json>`、`--format glb\|gltf\|obj`、`--out <dir>`、`--up-axis y\|z` | `.glb` / `.gltf` / `.obj` + `.mtl` |
| `run` | 一键执行 ingest → build → export | `--config <yaml>`、`--format` | 中间场景与导出文件 |

退出码：成功 `0`；参数错误 `2`；输入数据错误 `3`；处理失败 `1`。错误信息输出到 stderr，说明出错文件与原因。

### 5.2 Python 函数接口

```python
# campus3d/ingest.py
def ingest(config_path: str, out_dir: str) -> dict:
    """读取配置与原始数据，返回标准化场景 dict，并写出 campus_scene.json。"""

# campus3d/build.py
def build(scene: dict) -> "SceneMeshes":
    """根据标准化场景生成按类别分组的三角网格（ENU, Z-up）。"""

# campus3d/export.py
def export(meshes: "SceneMeshes", out_dir: str, fmt: str = "glb", up_axis: str = "y") -> list[str]:
    """导出模型，返回生成的文件路径列表。"""

# campus3d/scene.py
def validate_scene(scene: dict) -> list[str]:
    """校验 campus_scene.json，返回错误列表；为空表示通过。"""
```

`SceneMeshes` 约定：按类别（`buildings` / `roads` / `water` / `green`）分组的网格集合，每个网格携带 `id` 与属性，用于导出时分组和点击查看属性。

### 5.3 产物路径与前端加载约定（v0.2 统一）

- **场景目录规范**：每个场景输出到 `data/processed/<scene_id>/`，内部统一命名为 `campus_scene.json`、`campus_scene.glb`、`campus_scene.obj`（+ `.mtl`）及可选 `features.geojson`。
- **默认场景指针**：管线完成后更新 `data/processed/active_scene.json`：
  ```json
  {
    "scene_id": "seu_jiulonghu_outer",
    "scene_json": "seu_jiulonghu_outer/campus_scene.json",
    "glb": "seu_jiulonghu_outer/campus_scene.glb",
    "road_graph": "road_graph.json"
  }
  ```
- **前端加载顺序**：优先读取 `data/processed/active_scene.json` 指向的场景；不存在时回退到 `data/processed/campus_scene.glb` 或内置样例。
- **glTF 节点与分组**：每个节点的 `name` 为要素 `id`，`extras` 保存要素属性（类别、名称等）；节点按 `buildings`、`roads`、`water`、`green`（以及可选 `boundary`）分组，用于图层显隐。
- **地标标注渲染**：前端读取 `campus_scene.json` 的 `landmarks`（按 `(x, z, -y)` 转 Y-up）渲染 3D 浮标/文字标签，支持开关显隐、点击聚焦镜头与联动高亮 `building_id`。
- **地图式相机交互规范（v0.3）**：
  - 左键拖动：沿水平地面平移地图（`screenSpacePanning = false`），贴合主流地图软件习惯；
  - `Ctrl` + 左键拖动（及右键拖动）：旋转视角；
  - 滚轮：缩放；前端界面保留简短操作提示。
- **校园导航交互规范（v0.3）**：
  - 输入起点、终点：支持按地标/建筑名称搜索选择，以及点击 3D 场景直接选点；
  - 算路与展示：优先读取 `active_scene.json.road_graph` 指向的 `road_graph.json`（优先吸附 `in_main == true` 节点或 `landmark_nodes`；缺失时可回退从 `roads` 临时构图）运行 A* / Dijkstra，将起终点吸附到最近路网节点，渲染高亮 3D 路径线（Y-up 抬高约 `0.35m` 防遮挡）与起终点标记，并展示总距离（米）和步行/骑行预计耗时。

## 6. 变更记录

| 日期 | 变更 | 说明 |
|---|---|---|
| 初版 | 创建文档 | 定义 schema_version 0.1 |
| 2026-12-19 | 升级至 schema_version 0.2 | 新增 `campus_boundary`、`landmarks` 地标标注字段，统一 `data/processed/<scene_id>/` 与 `active_scene.json` 路径约定 |
| 2026-12-19 | 升级至 schema_version 0.3 | 新增 `routing_graph` 路网拓扑契约，约定地图式平移/Ctrl+旋转交互与前端导航规范 |
| 2026-12-19 | 补充交通接驳地标约定 | `landmarks.category` 新增 `transit` 及可选 `meta`（线路/色标），支持校外地铁站接入导航路网 |
| 2026-12-20 | 补充 LOD2 地标外观字段 | `buildings[]` 新增可选 `lod`、`style`、`custom_asset`，向后兼容 schema 0.3 |
