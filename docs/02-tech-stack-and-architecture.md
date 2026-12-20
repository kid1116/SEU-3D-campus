# 02 · 技术栈选型与系统架构

## 1. 选型前提

- 开发环境以 Windows 为主，团队熟悉 Python / C++、Git / GitHub、VS Code。
- 偏好务实、简洁、易维护的工程设计。
- 软件需要“生成三维模型 + 交互查看 + 导出 + 便于展示分享”。

## 2. 候选方案

| 方案 | 组成 | 简述 |
|---|---|---|
| **A（推荐）** | Python + Web / Three.js | Python 负责数据处理与几何生成（shapely / pyproj / trimesh），浏览器中用 Three.js 做 3D 交互查看与轻量编辑；前后端通过静态文件或轻量 FastAPI 通信 |
| B | Python + Open3D / PyVista / Blender | 以桌面脚本和离线建模为主，借助 Open3D / PyVista 可视化或 Blender 渲染 |
| C | C++ + Qt + OpenGL | 原生高性能桌面软件，自研渲染与交互 |

## 3. 对比

| 维度 | A：Python + Three.js | B：Python + Open3D / PyVista / Blender | C：C++ + Qt + OpenGL |
|---|---|---|---|
| 开发效率 | 高：几何库与 Web 生态成熟，代码量少 | 中高：离线脚本快，但交互界面需额外处理 | 低：需自行处理大量渲染、UI、内存细节 |
| Windows 环境配置成本 | 低：Python + Node.js 即可，浏览器无需额外安装 | 中：Blender 需单独安装并熟悉其 API；Open3D/PyVista 相对简单 | 高：编译器、Qt、OpenGL 驱动与打包配置繁琐 |
| 3D 渲染与交互体验 | 好：Three.js 生态丰富（控制器、拾取、glTF 加载） | 中：适合查看与渲染，交互定制能力有限 | 好且性能最高，但开发成本大 |
| 可维护性 | 好：前后端职责清晰，通过文件契约解耦 | 中：脚本易堆积，Blender 版本升级可能影响脚本 | 中偏低：代码量大，调试成本高 |
| 展示与分享成本 | 低：浏览器打开即可，易于部署到网页 | 较高：需在对方电脑安装软件 | 较高：需分发安装包 |
| C++ 扩展空间 | 有：后续可用 C++/pybind11 优化几何计算热点 | 有：Blender/Open3D 本身为 C++ 内核 | 天然支持，性能空间最大 |
| 主要不足 | 需兼顾前后端两种语言 | 交互与分享体验弱 | 开发周期长，超出 MVP 需要 |

## 4. 结论

**已确认方案 A（2026-12-19）：Python 建模管线 + Web / Three.js 交互前端。**

理由：
1. 几何处理依赖成熟的 Python GIS 库，开发效率高，符合团队已有 Python 能力。
2. Three.js 对 glTF 支持好，浏览器即可展示，分享成本最低。
3. 前后端以 `campus_scene.json` 和 glTF 文件为契约解耦，便于分工与维护。
4. 若后期出现性能瓶颈，可用 C++（pybind11）优化热点，不必一开始承担 C++ 桌面开发成本。

权衡与风险：
- 需要同时维护 Python 与前端两套代码；通过清晰的数据契约控制耦合。
- 浏览器端处理超大规模场景可能有性能上限；校园尺度（数平方公里）通常可接受，必要时做分块加载或 LOD。
- 方案 C 在极高性能或离线原生分发场景下更有优势，可作为远期备选，不作为 MVP 选择。

## 5. 系统分层架构（推荐方案 A）

```mermaid
flowchart LR
    subgraph 输入
        I1[OSM / GeoJSON]
        I2[可选 DEM]
        C[config: 区域与参数]
    end
    subgraph Python 后端
        D[数据接入层<br/>Data Ingestion]
        G[几何建模引擎<br/>Geometry Builder]
        E[场景契约与导出层<br/>Scene & Exporter]
    end
    subgraph 前端
        V[3D 可视化与交互层<br/>Viewer / Editor]
    end
    O1[glTF / GLB / OBJ]

    I1 --> D
    I2 --> D
    C --> D
    D -->|标准化要素| G
    G -->|网格| E
    E --> O1
    E -->|campus_scene.json| V
    O1 --> V
```

### 模块职责与边界

| 模块 | 职责 | 输入 | 输出 | 不负责 |
|---|---|---|---|---|
| 数据接入层 Data Ingestion | 读取 OSM / GeoJSON（及可选 DEM），筛选、清洗、分类，坐标投影到局部米制坐标系 | 原始数据文件、配置 | 标准化要素（内存对象或中间文件） | 生成三维网格 |
| 几何建模引擎 Geometry Builder | 将标准化要素挤出/缓冲为三维网格（建筑、道路、绿地、水体） | 标准化要素、默认参数 | 按类别分组的三角网格 | 读取原始数据、写最终文件 |
| 场景契约与导出层 Scene & Exporter | 组织 `campus_scene.json`，转换坐标轴（Z-up → Y-up），导出 glTF / GLB / OBJ | 网格与元数据 | `campus_scene.json`、`.glb` / `.gltf`、`.obj` + `.mtl` | 建模算法、界面交互 |
| 3D 可视化与交互层 Viewer / Editor | 浏览器中加载场景，提供相机控制、显隐、拾取查看属性，M2 起支持轻量编辑 | `campus_scene.json` 或 `.glb` | 用户视图、编辑后的参数（M2） | 数据清洗与几何生成 |

### 通信方式

- MVP 优先**静态文件**：Python 生成 `campus_scene.json` 与 `.glb`，前端直接加载。
- 需要从界面触发重建或保存编辑（M2）时，再引入**轻量 FastAPI** 服务，接口保持最小。

## 6. 主要依赖（建议）

| 用途 | 依赖 |
|---|---|
| OSM 解析 | `osmium` 或 `pyosmium`（或解析 Overpass JSON） |
| 几何运算 | `shapely`、`numpy` |
| 坐标投影 | `pyproj` |
| 网格与导出 | `trimesh`（支持 glTF / OBJ 导出） |
| DEM（M2） | `rasterio` |
| 后端服务（M2） | `fastapi` + `uvicorn` |
| 前端 | `three.js`、`Vite` |
| 测试 | `pytest` |

## 7. 变更记录

| 日期 | 变更 | 说明 |
|---|---|---|
| 初版 | 创建文档 | 确定推荐方案 A |
| 2026-12-19 | 锁定技术栈 | 用户确认采用方案 A（Python 建模管线 + Web/Three.js 前端） |
