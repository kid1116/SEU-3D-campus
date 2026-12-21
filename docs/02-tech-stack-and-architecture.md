# 02 · 技术栈选型与系统架构

## 1. 选型前提

- 开发环境以 Windows 为主，团队熟悉 Python / C++、Git / GitHub、VS Code。
- 偏好务实、简洁、易维护的工程设计。
- 软件需要“生成三维模型 + 交互查看与导航漫游 + 导出 + 跨平台桌面分发（Windows `.exe`）”。

## 2. 候选方案

| 方案 | 组成 | 简述 |
|---|---|---|
| **A（已采用）** | Python + Three.js + TypeScript + Electron | Python 负责数据处理、路网构建与几何生成（shapely / pyproj / trimesh）；前端以 Three.js + TypeScript 做 3D 交互、导航与编辑，通过 Electron 打包 Windows 桌面安装包与便携版 |
| B | Python + Open3D / PyVista / Blender | 以桌面脚本和离线建模为主，借助 Open3D / PyVista 可视化或 Blender 渲染 |
| C | C++ + Qt + OpenGL | 原生高性能桌面软件，自研渲染与交互 |

## 3. 对比

| 维度 | A：Python + Three.js + Electron | B：Python + Open3D / PyVista / Blender | C：C++ + Qt + OpenGL |
|---|---|---|---|
| 开发效率 | 高：几何库与 Web 生态成熟，代码量少 | 中高：离线脚本快，但交互界面需额外处理 | 低：需自行处理大量渲染、UI、内存细节 |
| Windows 环境配置成本 | 低：Python + Node.js 即可，支持 GitHub Actions 自动构建 `.exe` | 中：Blender 需单独安装并熟悉其 API | 高：编译器、Qt、OpenGL 驱动与打包配置繁琐 |
| 3D 渲染与交互体验 | 好：Three.js 生态丰富（PBR、HDRI、InstancedMesh、LOD、glTF 加载） | 中：适合查看与渲染，交互定制能力有限 | 好且性能最高，但开发成本大 |
| 可维护性 | 好：前后端通过 JSON + glTF 契约解耦 | 中：脚本易堆积 | 中偏低：代码量大，调试成本高 |
| 外部精模扩展 | 好：支持按 `building_id` 接入 Blender 导出的 `.glb` 替换指定建筑 | 原生 | 需自建资产管线 |

## 4. 结论

**已确认并持续沿用方案 A：Python 程序化建模管线 + Three.js + TypeScript + Electron。**

本轮 v1.1.0 质量整改明确**保留现有架构、不整体重构**，重点消除模块边界模糊、实体/网格计数混淆、材质过度克隆和导航路网契约漂移。

## 5. 系统分层架构

```mermaid
flowchart LR
    subgraph 输入与外部资产
        I1[OSM / GeoJSON]
        I2[可选 DEM 高程]
        I3[参考资料与校准表]
        I4[data/custom_models/*.glb<br/>Blender 精细模型]
        C[config/*.yaml]
    end
    subgraph Python 建模管线 pipeline/campus3d
        D[数据接入层<br/>ingest.py]
        N[导航路网构建<br/>nav_graph.py]
        G[几何建模引擎<br/>build.py / landmarks_mesh.py<br/>buildings_lod2_extra.py]
        E[场景契约与导出层<br/>scene.py / export.py]
    end
    subgraph 渲染与交互端 app/
        V[Three.js + TypeScript + Electron<br/>sceneLoader / selector / navigation / roaming]
    end
    O1[campus_scene.glb / .obj]
    O2[campus_scene.json + road_graph.json]

    I1 --> D
    I2 --> D
    I3 --> D
    C --> D
    D --> N
    D --> G
    I4 --> G
    N --> O2
    G --> E
    E --> O1
    E --> O2
    O1 --> V
    O2 --> V
```

### 模块职责与边界

| 模块 | 职责 | 维护目录 | 不负责 |
|---|---|---|---|
| 数据接入与路网（Ingestion & Routing） | 清洗 OSM/参考资料/可选 DEM、投影 ENU、维护建筑出入口/别名/高度来源与可信度、构建带通行权限和相交检测的 `road_graph.json` | `pipeline/campus3d/ingest.py`, `nav_graph.py`, `data/` | 生成三维网格、前端渲染 |
| 几何建模引擎（Geometry Builder） | 程序化生成 LOD1/LOD1.5/LOD2 网格，或按 `building_id` 载入 `data/custom_models/*.glb` 替换指定建筑 | `pipeline/campus3d/build.py`, `landmarks_mesh.py`, `buildings_lod2_extra.py` | 界面交互 |
| 场景契约与导出（Scene & Exporter） | 校验 `campus_scene.json`（v0.4，向后兼容 0.1–0.3）、执行 Z-up → Y-up 转换、保留 `entity_id` 与 `part` 结构导出 GLB/OBJ | `pipeline/campus3d/scene.py`, `export.py` | 建模细节、前端交互 |
| 3D 渲染与交互（Viewer / Editor） | 以实体为单位加载/计数/选中/编辑/导出，复用共享 PBR 材质与 InstancedMesh/LOD 优化渲染，执行四级搜索、贴路导航与防穿墙漫游 | `app/src/` | 数据清洗与离线几何生成 |
| 自动化测试与验证（QA） | 离线回归、几何真穿模判定、导航相交与绕路检测、性能基准与 Linux/Windows CI | `tests/`, `.github/workflows/` | 业务功能开发 |

## 6. 主要依赖

| 用途 | 依赖 |
|---|---|
| 几何与投影 | `shapely`、`numpy`、`pyproj` |
| 网格与导出 | `trimesh`（glTF/GLB 与 OBJ 导出及外部 `.glb` 载入） |
| DEM（按需引入） | `rasterio`（评估中，未引入前 `terrain: null`） |
| 前端与桌面端 | `three`、`TypeScript`、`Vite`、`Electron`、`electron-builder` |
| 测试与验证 | `pytest`、`Playwright`（视觉/性能抓图） |

## 7. 变更记录

| 日期 | 变更 | 说明 |
|---|---|---|
| 初版 | 创建文档 | 确定推荐方案 A |
| 2026-12-19 | 锁定技术栈 | 用户确认采用方案 A（Python 建模管线 + Web/Three.js 前端） |
| 2026-12-21 | 对齐现行架构 | 同步 Electron 桌面端、独立 `road_graph.json`、`buildings_lod2_extra.py` 与 `data/custom_models/` Blender 精模替换流程 |
