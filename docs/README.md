# 校园环境 3D 建模软件 · 架构与设计文档

本目录存放「东南大学九龙湖校区 3D 建模软件」项目的范围边界、技术选型、数据契约、质量整改规范与版本文档。

## 文档索引

| 文档 | 内容 | 状态 |
|---|---|---|
| [01-scope-and-milestones.md](./01-scope-and-milestones.md) | 产品目标、核心功能边界、M1–M4 迭代里程碑 | 生效 |
| [02-tech-stack-and-architecture.md](./02-tech-stack-and-architecture.md) | 候选技术栈对比、方案 A（Python + Three.js + Electron）与系统分层架构 | 已确认 |
| [03-data-contracts.md](./03-data-contracts.md) | **模块间唯一接口依据**：坐标系、`campus_scene.json`（v0.4，向后兼容 0.1–0.3）、`road_graph.json`、统一 ID 映射与实体/网格分离契约 | **生效（v0.4）** |
| [04-mvp-tasks.md](./04-mvp-tasks.md) | MVP 阶段任务拆分、依赖关系与验收标准 | 已完成归档 |
| [05-quality-overhaul-architecture.md](./05-quality-overhaul-architecture.md) | v1.1.0 全面质量整改：架构审查发现、241 实体 vs 1,033 网格分离方案、Blender 精模替换机制与四阶段清单 | **生效** |
| [v1.2-landmark-modeling.md](./v1.2-landmark-modeling.md) | 地标建筑实景外观建模（LOD2）、原生米制 UV 与 PBR 材质规范 | 生效 |
| [release-v1.0.0.md](./release-v1.0.0.md) | v1.0.0 发布说明 | 已发布 |
| [release-v1.1.0.md](./release-v1.1.0.md) | v1.1.0 准备说明（导航漫游、Windows 自动化构建） | 当前版本 |
| [../CHANGELOG.md](../CHANGELOG.md) | 本轮质量整改的变更记录、界面删减、高度来源与未解决问题 | 进行中 |

## 共享工作区目录约定

```
/workspace/campus-3d/
├── docs/                # 架构设计、数据契约与任务文档（架构设计 Bot 维护）
├── config/              # 区域范围与建模参数配置
├── data/
│   ├── raw/             # 原始 OSM / DEM 数据
│   ├── references/      # 实景参考图、官方资料与资源索引（资源收集 Bot 维护）
│   ├── textures/        # CC0 PBR 贴图与 HDRI 天空盒
│   ├── custom_models/   # Blender 外部精细 .glb 替换资产（按 building_id 映射）
│   └── processed/       # campus_scene.json、road_graph.json、GLB、OBJ 等产物
├── pipeline/            # Python 数据接入、路网构建、3D 建模与导出管线
├── app/                 # Three.js + TypeScript + Electron 中文交互端
└── tests/               # 离线回归测试、几何/导航校验与性能基准报告
```

## 协作原则

1. **契约先行**：涉及 `campus_scene.json`、`road_graph.json`、坐标系、ID 映射或导出结构的变更，先更新 `03-data-contracts.md`，保证旧版场景向后兼容。
2. **证据优先**：真实建筑参数、出入口与道路通行权限均需注明来源与可信度（`confidence`），严禁编造数据。
3. **小步可追踪**：各成员在约定目录边界内并行推进，由总负责人统一核验、小批量提交并汇总验收报告。
