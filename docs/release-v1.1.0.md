# SEU-3D-campus · v1.1.0 迭代规格与验收清单

## 版本范围（已确认）

1. **东北门导航连通修复**：打通「九龙湖校区东北门」与校内主干道及外围双龙大道/地铁 3 号线东大九龙湖校区站的真实路网连通，消除东北门进出绕远路问题。
2. **沿导航路径 3D 实景预演（Walkthrough）**：基于已规划路径支持一键播放、暂停、退出与进度拖动，提供两种视角：
   - **第一人称步行视角**：相机高度约 `1.7 m`，沿路径折线平滑移动并朝向前瞻点（`lookAhead ≈ 12–18 m`），自动平滑过弯；
   - **低空无人机跟拍视角**：后上方跟随（高度约 `25–35 m`，后撤约 `30–45 m`），兼顾路线全局与地标辨识；
   - 支持倍速切换（`1x / 2x / 4x`），播放中自动禁用冲突的手动拖拽，结束或点击退出后恢复默认左键平移 / `Ctrl`+拖动旋转交互。
   - 暴露前端测试钩子：`window.__CAMPUS3D_APP__.startWalkthrough(mode)` / `stopWalkthrough()` / `getWalkthroughState()`。
3. **GitHub Actions Windows 自动出包**：新增 `.github/workflows/release-win.yml`，推送 `v*` 标签时自动运行离线校验、前端生产构建与 Windows runner Electron 打包（`.exe`），并自动上传至对应 GitHub Release。

## 模块分工与验收标准（DoD）

- **数据与重建（`pipeline/`、`data/`）**：
  - 核查并补齐东北门（`gate:northeast`）直连校内主干道及 3 号线站口的拓扑接驳边，重跑全校 `campus_scene.json` 与 `road_graph.json`。
  - 验收：「3 号线东大九龙湖校区站 → 东北门 → 李文正图书馆」经东北门直达，不再绕行南门/北门，`max_long_pair_detour_ratio` 显著下降。
- **渲染与交互（`app/`）**：
  - 新增 `walkthrough` 漫游控制器与中文播放控制条（视角切换、倍速、进度条、开始/暂停/退出），`app/package.json` 与界面版本升至 `1.1.0`，通过 `npm run build`。
- **测试与验证（`tests/`）**：
  - 新增东北门专项路径回归用例（含「3 号线站 → 东北门」「东北门 → 李文正图书馆 / 教学楼 / 梅园宿舍」绕路比与距离合理性检查），并刷新 v1.1.0 同口径基线报告。
- **发布与 CI（`.github/workflows/`）**：
  - 配置并验证 Windows 自动打包工作流；终检全绿后提交并打 `v1.1.0` 标签发布。
