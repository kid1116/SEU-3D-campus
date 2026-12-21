# 校园环境 3D 建模软件 · 文档索引

## 项目目标（一句话）

导入校园范围的 OSM / GeoJSON 数据，程序化生成建筑、道路、绿地、水体等校园三维场景，支持在浏览器中交互浏览，并导出 glTF / OBJ 模型。

## 文档导航

| 文档 | 内容 | 适合读者 |
|---|---|---|
| [01-scope-and-milestones.md](01-scope-and-milestones.md) | 核心功能边界（MVP 必做 / 明确不做）与里程碑 M0–M3 及其验收标准 | 全员，确定“做什么、不做什么” |
| [02-tech-stack-and-architecture.md](02-tech-stack-and-architecture.md) | 技术栈对比与选型、系统分层架构、模块划分 | 开发人员 |
| [03-data-contracts.md](03-data-contracts.md) | 数据流、坐标系约定、`campus_scene.json` 结构、CLI / 函数接口契约 | 开发人员，模块间对接的唯一依据 |
| [04-mvp-tasks.md](04-mvp-tasks.md) | M1（MVP）任务拆分：目标、契约、验收、依赖 | 开发人员，排期与分工 |

建议阅读顺序：01 → 02 → 03 → 04。

## 目录约定

```
campus-3d/
├── docs/                 # 项目文档（本目录）
├── config/               # 配置：区域（bbox / 中心点）、默认参数、样式，不硬编码特定学校
├── data/
│   ├── raw/              # 原始输入：OSM / GeoJSON / 可选 DEM
│   ├── references/       # 实拍参考图与公开建筑参数（landmarks.json）
│   ├── textures/         # CC0 建筑 PBR 贴图与晴天 HDRI
│   ├── custom_models/    # 预留外部单体精模 .glb（按 building_id 替换）
│   ├── processed/        # 标准化中间场景 campus_scene.json
│   └── export/           # 导出结果：.glb / .gltf / .obj
├── pipeline/             # Python 数据清洗与程序化建模管线（ingest / build / export / cli）
├── app/                  # 前端 / 客户端 3D 视口渲染与交互界面（Three.js 等）
├── tests/                # 离线回归测试、几何质量校验、性能基准与测试报告
└── scripts/              # 一键运行、数据下载等辅助脚本
```

说明：以上代码目录为规划，M0 阶段创建；文档目录先于代码建立。示例数据使用通用校园或任意标准 OSM 区域，区域通过配置文件指定。

## 文档维护规范

1. **重大变更先更新契约，再改代码**：凡涉及数据格式、坐标系、模块接口、功能边界或技术栈的变更，先修改 `03-data-contracts.md`（或 `01` / `02`），经讨论确认后再改代码。
2. **单一事实来源**：数据格式与接口以 `03-data-contracts.md` 为准；代码与文档冲突时，先确认哪一方有误再统一。
3. **保持简洁**：文档只记录决策、依据与约定，不复制代码；新增里程碑或范围变更时同步更新 `01`。
4. **变更记录**：重大修改在对应文档末尾的“变更记录”中注明日期与原因。
5. **语言**：文档与界面默认使用中文。

| [v1.3-first-person-explore.md](v1.3-first-person-explore.md) | 第一人称室外探索、按键、碰撞与大地图约定 | 开发与测试 |
