# SEU-3D-campus · 东南大学九龙湖校区 3D 建模软件

基于 **Python 程序化建模管线 + Three.js + TypeScript + Electron** 的校园环境 3D 建模工程，面向东南大学九龙湖校区，支持从 OSM 地理数据自动生成校园三维场景、默认标注主要地标、校园路径导航，并导出标准 glTF (`.glb`) / OBJ 模型。当前版本为 `1.1.0`。

## 目录结构

```text
SEU-3D-campus/
├── docs/       # 架构设计、技术栈选型、数据契约（schema v0.4，向后兼容 0.1–0.3）与任务拆分
├── CHANGELOG.md
├── config/     # 校区范围与建模参数配置（核心区 / 全校区）
├── data/
│   ├── raw/        # 原始 OSM 数据
│   └── processed/  # 标准化场景 JSON、地标清单、GeoJSON 与 3D 导出产物
├── pipeline/   # Python 数据清洗、坐标转换与程序化建模管线
├── app/        # Vite + TypeScript + Three.js 全中文 3D 交互前端
└── tests/      # 离线回归测试、几何质量校验与性能基准报告
```

## 快速开始

### 1. 启动 Web 3D 视口
```bash
cd app
npm install
npm run dev
```

### 2. 运行 Python 建模管线
```bash
cd pipeline
pip install -r requirements.txt
python -m campus3d --help
```

### 3. 运行离线回归测试
```bash
pytest tests/test_offline_regression.py
```

详细文档见 [`docs/README.md`](docs/README.md)。

## 本轮界面与数据口径

- 默认只标注主要地标。左侧「地标建筑标注」「视角切换」「光照与环境」和右侧「属性与编辑」已移除。图层管理、校园路径导航、导入、导出和重置视角保留。
- 高度来源见 `docs/03-data-contracts.md`：官方米数标 `official`，只有官方层数标 `official_levels`。
- 本轮整改记录见 [`CHANGELOG.md`](CHANGELOG.md)。
