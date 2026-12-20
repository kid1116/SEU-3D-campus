# SEU-3D-campus · v1.0.0 发布清单与说明

## 版本号与发布目标

- **版本**：`v1.0.0`
- **默认场景**：东南大学九龙湖校区全校区（`schema_version: "0.3"`）
- **发布形态**：
  1. **Web App（支持 PWA 安装）**：在 `app/` 补齐 `manifest.webmanifest` 与应用图标，构建时将 `data/processed/` 静态产物随 `app/dist/` 一起打包，支持通过 Edge / Chrome / Android 浏览器「安装为应用」独立窗口运行。
  2. **Windows 一键桌面启动包**：提供 `启动校园3D.bat`（检测本地 Python 启动静态服务并以 Edge/Chrome `--app` 独立窗口打开），无需安装 Node.js 即可双击运行。
  3. **GitHub Release（Tag `v1.0.0`）**：在 `kid1116/SEU-3D-campus` 打 `v1.0.0` 标签并发布版本说明与打包产物。

## v1.0.0 核心特性

- **全校区三维建模**：2.46 km² 外围轮廓、5 座校门（南/北/东/西/东北门）、240+ 栋建筑、460+ 段道路、九龙湖与月牙湾水体及绿地，支持导出 `.glb` / `.obj` / `campus_scene.json`。
- **地标与地铁接驳**：核心教学楼、图书馆、宿舍（已修正梅园 5C/5D）、体育馆、校门及周边两座地铁站（3号线·东大九龙湖校区站、5号线·九龙湖南站）3D 中文标注与一键聚焦。
- **主流地图交互与校内导航**：默认左键沿地面平移、`Ctrl + 左键`（及右键）旋转视角、滚轮缩放；基于单一连通主路网的 A* 最短路导航，支持任意地标/建筑/校门/地铁站间算路、3D 路径高亮与步行/骑行耗时预估。
- **离线质量保障**：五项全量自动化校验（`active_scene` / `scene` / `glb` / `obj` / `routing`）0 报错、0 建筑重叠、全地标 100% 可达。

## 发布前验收项（DoD）

- [ ] `campus_boundary.gates` 与 `landmarks` 新增**东北门**，重跑管线并验证全地标（含东北门与两座地铁站）100% 连通。
- [ ] `app/package.json` 与界面标题版本号升至 `1.0.0`，补齐 PWA `manifest.webmanifest`、图标及构建时打包 `data/processed/`，验证 `npm run build` 与 `npm run preview` 可离线独立加载。
- [ ] 根目录或发布包附带 Windows `启动校园3D.bat`（独立应用窗口启动脚本）。
- [ ] 全量离线校验与回归测试通过，刷新 v1.0.0 终版基线报告。
- [ ] 提交代码、打 `v1.0.0` Git Tag 并推送至 `kid1116/SEU-3D-campus` 创建 GitHub Release。
