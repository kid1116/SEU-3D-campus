# 大地图地标快速传送架构规范（explore 分支）

> 适用工作区：`/workspace/campus-3d-explore`（`explore` 分支，基线 `05f0bfb`），不改动 `main`。

## 1. 现状
- `bigmap.ts` 的 `BigMapOverlay` 在画布上绘制 `campus_scene.json` 的 `31` 个 `landmarks`（含 `2` 个湖泊、`5` 个校门、`2` 个地铁站），`priority <= 2` 的显示名称；目前画布没有点击命中逻辑。
- 多数建筑类地标的 `position` 位于建筑轮廓内部（如李文正图书馆 `[-143.42, 81.95]`），湖泊地标位于水面上，因此**不能直接传送到地标坐标**。
- `explore.ts` 已有 `teleport(x, y, yaw?)`（会采样 `groundZ` 并贴地），私有 `blocked(x, y)` 已覆盖建筑、水体、边界、校门通道和 `5,104` 株树干，私有 `findSpawn` 会螺旋搜索但失败时回退到原点，不能直接用于传送。

## 2. 交互流程
1. 大地图打开时，鼠标点击地标圆点或名称，命中半径约 `12 px`（多个命中取最近者）；命中后高亮该地标并在旁边弹出小卡片，显示「地标名称」+「传送到这里」按钮 +「取消」。
2. 点击空白处、按 `Esc` 或点「取消」关闭卡片；`Esc` 在卡片打开时只关卡片，不关大地图。
3. 点击「传送到这里」：全屏黑色遮罩淡出（约 `220 ms`）→ 黑屏期间完成落点计算与传送 → 关闭大地图 → 淡入（约 `280 ms`）恢复第三人称探索。过渡期间屏蔽移动、跳跃和地图按键，防止重复触发。
4. 若找不到安全落点，不移动角色，关闭卡片并在大地图上提示「附近没有可安全落脚的位置」。

## 3. 安全落点计算（`ExploreController` 新增公开方法）
```ts
public findSafeTeleportPoint(targetX: number, targetY: number): { x: number; y: number } | null;
public teleportNear(targetX: number, targetY: number): { x: number; y: number } | null;
```
- 从目标点向外按环搜索：半径 `0 ~ 150 m`，步长 `2 m`，每环 `24` 个方向；取第一个满足全部条件的点，即离地标最近的安全点。
- 安全条件（全部满足）：
  1. `!blocked(x, y)`：复用现有判定，含建筑（含 `PLAYER_RADIUS = 0.38 m` 外扩）、水体、校园边界、树干；校门通道按现有规则放行。
  2. 地面可站立：`sampleGroundHeight` 命中有效表面，且该点与角色半径内四向采样的高度差 `<= 0.60 m`（`MAX_STEP_HEIGHT`），避免落在陡坡、墙顶边缘或悬空处。
  3. 相机不卡墙：以朝向地标的背后 `~3 m` 处检查 `cameraPointHitsBuilding`，不满足则换下一个候选点。
- 搜索失败返回 `null`，**不得回退到被阻挡的原点**。
- `teleportNear` 调用 `findSafeTeleportPoint`，成功后调用现有 `teleport(x, y, yaw)`，`yaw` 取从落点指向地标的方向，使角色落地后面向目标；同时清零速度、`grounded = true`、重置地面缓存。

## 4. 模块分工
- `bigmap.ts`：保存本次绘制的投影参数（`bounds`、`scale`、`ox`、`oy`），提供画布坐标到 ENU 的反算与地标命中、选中卡片；通过回调 `onTeleportRequest(landmark)` 通知外部，不直接操作角色。
- `explore.ts`：实现 `findSafeTeleportPoint` / `teleportNear`，并提供传送后关闭大地图的入口（复用 `setMapOpen(false)`）。
- `main.ts`：串联点击回调、淡入淡出遮罩（新增一个固定定位的黑色 `div`，CSS `opacity` 过渡）、过渡期输入屏蔽。
- 数据侧：无需改动 `campus_scene.json`、`collision_walkable.json` 或管线。

## 5. 验收要点
- 逐个点击全部 `31` 个地标并传送：落点均不在建筑内部、水体、树干或边界外；落点 `blocked == false`，鞋底贴地误差与上一轮同口径。
- 图书馆、体育馆等地标落在建筑外侧附近；九龙湖、月牙湾落在岸边；校门落在通道附近可行走处。
- 淡入淡出可见，结束后大地图自动关闭并恢复第三人称控制；性能与 `05f0bfb` 同口径不回退，离线回归 `16/16` 通过，控制台 `0` 报错。

## 6. 补充裁定：校外地标与落点来源
- 落点继续由前端运行时搜索，不新增离线落点文件，避免与 `collision_walkable.json`、植被数据出现两套口径。
- 实测 `lm:25`（地铁 3 号线·东大九龙湖校区站）在校园边界外约 `197 m`，`lm:26`（地铁 5 号线·九龙湖南站）在边界外约 `110 m`。搜索半径上限由 `150 m` 放宽到 `250 m`，仍取最近安全点，且安全点必须在校园可行走范围内。
- 若落点离地标超过 `30 m`，传送卡片与落地提示标注「已传送至最近的校内位置」，让用户知道落点不是地标本身。
