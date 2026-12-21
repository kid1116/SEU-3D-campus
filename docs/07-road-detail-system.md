# 校园道路系统精细化建模规范（explore 分支）

> 适用工作区：`/workspace/campus-3d-explore`（`explore` 分支），不改动 `main` 分支，保持第三人称角色控制、碰撞、导航、植被与静态合批/LOD 正常运行。

## 1. 架构思路

- **离线 Shapely 几何生成 + 独立产物 `data/processed/road_details.glb`**：路口衔接、路缘石断口、斑马线定位与周边地砖/草坪过渡补全由 Python 管线（`pipeline/campus3d/roads_detail.py`）独立输出为 `data/processed/road_details.glb`，保持现有 `campus_scene.glb`、`campus_scene.obj`、`collision_walkable.json`、`road_graph.json` 与 `16/16` 离线回归零破坏；前端在加载完 `campus_scene.glb` 后异步叠加 `road_details.glb` 并替换/隐藏旧版平面道路网格，再统一进入 `staticBatch` 合批。
- **低 Draw Call 约束**：全部道路与铺装细部严格复用 **5 种命名材质**，前端 `staticBatch.ts` 自动按材质合批，总计仅增加约 `4~5` 次 Draw Calls。
- **零功能回归**：不改 `collision_walkable.json`、`road_graph.json`、`campus_scene.json` 结构与角色出生点，不影响建筑、导航和植被系统。

---

## 2. 统一地面高程分层（ENU Z-up，米）

严格按高程错开，杜绝第三人称贴地视角下的 Z-fighting：

| 层级 | Z 高程（m） | 对应要素 | 材质名（`export.py` / `sceneLoader.ts`） |
|---|---|---|---|
| 0 | `0.00` | 基底地坪（`viewport.ts`） | 现有基底 |
| 1 | `0.02` | 水体（`Z_WATER`） | `mat_water` |
| 2 | `0.035` | **校园地砖铺装补全层**（消除道路与建筑周边空白区） | `road_paving_plaza` |
| 3 | `0.05` | 绿地、大草坪、林地、运动场（`Z_GREEN`） | `mat_green` |
| 4 | `0.08` | **机动车道沥青路面**（`Z_ROAD`） | `road_asphalt`（沿用 `asphalt_road` PBR） |
| 5 | `0.09` | **校园步行道 / 广场地砖**（`footway` / `path` / `cycleway`） | `road_sidewalk`（沿用 `plaza_stone_paving` PBR） |
| 6 | `0.095` | **道路标线与斑马线**（中心线、边线、路口斑马线） | `road_marking_white` / `road_marking_yellow` |
| 7 | `0.11~0.14` | **路缘石（立面+顶面）与主干道两侧人行道** | `road_curb`（浅灰石材）/ `road_sidewalk` |

---

## 3. 各要素建模规则（数据与重建）

1. **道路分级**：
   - **机动车主/次干道**（`primary / secondary / tertiary / unclassified / residential` 且宽度 `>= 5.0 m`）：生成沥青机动车道 + 中心虚线/实线 + 双侧白边线 + 路缘石 + 两侧人行道（每侧 `1.6~2.2 m`，扣除建筑/水体/草坪冲突部分）。
   - **校内支路/内部车行道**（`service` / 窄 `unclassified`）：沥青路面 + 细路缘石，可选单侧或窄人行道。
   - **步行道与小径**（`footway / path / steps / cycleway`）：直接铺设 `road_sidewalk` 地砖材质，与周边广场地砖无缝衔接。
2. **路口与斑马线**：
   - 在两条及以上机动车道交汇节点（度 `>= 3`），对各接入路段在距交点 `radius + 1.5 m` 处：
     - **断开路缘石**（避免路缘石横穿路口）；
     - **生成白色斑马线**（条纹宽 `0.45 m`、间距 `0.45 m`、长 `3.0~3.5 m`，法线朝上，位于 `Z = 0.095 m`）。
3. **消除道路周围空白区（地砖铺装补全层）**：
   - 沿所有道路外扩缓冲（如 `4~8 m`）以及建筑轮廓外扩缓冲（如 `6~10 m`）求并集，再减去 `water`、`green`（含中央大草坪 `osm:way/171397239` 与 `pitch`/`track`）、`buildings` 与 `campus_boundary` 外部区域，生成连续的 `road_paving_plaza` 地砖过渡带（`Z = 0.035 m`），彻底消除道路与建筑之间露出的生硬灰白空白。

---

## 4. 前端材质与性能约定（渲染与交互）

- `sceneLoader.ts` 新增 5 个材质提示分支：
  - `road_asphalt` → 现有 `asphalt_road` PBR（深灰沥青，米制 UV 重复）；
  - `road_sidewalk` / `road_paving_plaza` → 现有 `plaza_stone_paving` PBR（暖灰/米灰地砖，米制 UV 重复，适度拉开两种色阶区分人行道与外围铺装）；
  - `road_curb` → 浅灰花岗岩石材（复用 `light_stone_facade` PBR，轻微明暗对比）；
  - `road_marking_white` / `road_marking_yellow` → 高对比哑光道路标线材质（`roughness: 0.78`，关闭 `castShadow`，必要时启用 `polygonOffset` 防止远距闪烁）。
- 全部归入 `layerGroups.roads`（铺装补全可归入 `roads` 或独立并入静态合批），由 `staticBatch.ts` 自动合批；距离 LOD 保持现有建筑细部与植被策略不变。
