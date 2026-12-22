# 角色地面贴合、上下台阶与树干碰撞架构规范（explore 分支）

> 适用工作区：`/workspace/campus-3d-explore`（`explore` 分支，基线 `b41d8f9`），不改动 `main` 分支。

## 1. 现状根因

1. **硬编码地面高度 `z = 0`**：`explore.ts` 将落地平面写死为 `0.0 m`，而场景实际可走表面分布在不同高程（草地过渡 `0.030 m`、广场铺装 `0.035 m`、草坪 `0.050 m`、沥青路面 `0.085 m`、步行道 `0.090 m`、抬升人行道 `0.125 m`、路缘石 `0.140 m` 及建筑入口台阶/台基），导致角色在人行道与路面上鞋底陷入 `8.5~14 cm`，且 `character.ts` 中写死 `y = 0.035` 的接触阴影被路面遮挡。
2. **缺少树干碰撞**：`vegetation.ts` 中的 `5,104` 株乔木（`broadleaf_tree` / `street_tree` / `lakeside_tree`）仅有实例化渲染网格，未注册到角色碰撞系统，漫游时会直接穿树。

---

## 2. 模块设计与接口约定

### 2.1 地面高度与台阶采样器（新增 `app/src/core/groundCollision.ts`）
- **可站立网格集合**：收录 `road_details.glb` 全部地面/路面/人行道/路缘石/铺装网格、`campus_scene.glb` 绿地/道路及建筑台阶底座（兼容 `staticBatch` 后的可见合批网格与未合批可见网格），严格排除角色自身、`__sky_dome__`、`__vegetation__`、`__selection_outline__` 与隐藏的 `SOURCE_LAYER` 源网格。
- **向下射线多点采样**：以 `(x, curZ + MAX_STEP_UP, -y)` 为起点向下发射 `Raycaster`（中心点 + 脚底半径内 4 点采样取最高有效落点），返回 `groundZ`。
- **台阶与跌落阈值**：
  - `MAX_STEP_UP = 0.42 m`：支持自然迈上 `0.14 m` 路缘石与常规建筑台阶，同时阻挡 `> 0.45 m` 垂直墙体；
  - `MAX_STEP_DOWN = 0.35 m`：下路缘石/下台阶平顺贴地，超过落差则切为腾空下落态。

### 2.2 树干圆柱碰撞（2D 均匀空间哈希）
- **数据源**：由 `vegetation.ts` 暴露 `getTrunkColliders(): TrunkCollider[]`（仅包含乔木：`broadleaf_tree`、`street_tree`、`lakeside_tree`，每项 `{ x, y, radius }`，其中 `radius = clamp(baseTrunkRadius, 0.16, 0.38)`，与实际渲染树干底径一致）。
- **空间索引**：在 `groundCollision.ts` 或 `explore.ts` 建立 `16 m × 16 m` 均匀网格哈希，每帧只查询角色所在格及周围 `3×3` 格（`O(1)` 开销）。
- **滑移解算**：角色圆（`PLAYER_RADIUS = 0.38 m`）与树干圆重叠时沿连线法向推出，允许贴树滑动而非卡死，并与现有 `collision_walkable` 建筑/水体/边界滑墙联合迭代（2~3 次迭代收敛）。

### 2.3 角色物理与鞋底贴地校准（`explore.ts` + `character.ts`）
- **鞋底零点校准**：核查 `character.ts` 站立姿态下鞋底最低点，确保严格对齐局部 `y = 0.000 m`（消除任何固定陷地或悬空偏移）。
- **实时贴地与阴影分离**：`character.setTransform(posX, posY, posZ, yaw, groundZ)`：
  - 角色本体置于实际高度 `posZ`（地面行走时平顺跟随 `groundZ`，跳跃/下落时受重力运动并在 `posZ <= groundZ` 精准着陆）；
  - 接触阴影独立贴在 `groundZ + 0.012 m`，按离地净空 `clearance = Math.max(0, posZ - groundZ)` 缩放大小与透明度。
- **状态可观测字段**：在 `ExploreState` / `getExploreState()` 中暴露 `groundZ`、`clearance`、`trunkColliderCount`，便于测试脚本直接验证不同地面高程、上下台阶、跳跃落地与树干阻挡。

---

## 3. 验收要点（测试与验证）

1. **不同地面高度自然贴合**：在大草坪（`~0.05 m`）、广场地砖（`~0.035 m`）、沥青路面（`~0.085 m`）、抬升人行道（`~0.125 m`）、路缘石（`~0.14 m`）及建筑台阶处，鞋底无陷入、无悬空，接触阴影可见。
2. **上下台阶与跳跃落地**：跨越路缘石与台阶平顺无卡顿；在人行道/草坪/台阶上起跳均精准落回对应 `groundZ`。
3. **树干与建筑碰撞**：直行撞向主干道行道树与林地乔木时被稳定阻挡并可沿树干边缘平滑绕行，不穿树、不穿建筑墙体；无明显 Draw Calls 或性能回退。

---

## 4. 补充裁定（对齐数据侧与测试侧实测）

1. **高程查询方案**：采用**前端运行时对真实可走网格做向下射线采样**（含 `__ground__` `-0.10 m`、`road_details.glb`、绿地/道路及地标台阶网格），不离线另导高程面，保证「所见即所得」且无两套口径漂移。
2. **数据侧（`pipeline/campus3d/collision.py`）职责**：重点核对并放行**李文正图书馆南侧 8 级大台阶、九龙湖体育馆东西侧 6 级大台阶、至善亭分层台基**等真实可走台阶区域（2D 阻挡多边形只包封闭建筑主体墙体与柱子，不再把台阶入口整体封死），保持 `collision_walkable.json` 向后兼容。
3. **树干碰撞单一真相源**：由前端 `vegetation.ts` 直接按渲染底径公式从 `vegetation.json` 导出 `5,104` 株乔木碰撞圆，`collision_walkable.json` 不重复冗余存储。
4. **鞋底零点实测修正**：`character.ts` 待机骨骼链路当前鞋底最低点为局部 `y = -0.007 m`，需补齐 `+0.007 m` 偏移使鞋底严丝合缝贴合 `groundZ`。
