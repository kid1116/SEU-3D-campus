# campus-3d 离线回归测试与性能基准

遵循 `docs/03-data-contracts.md`（schema v0.1），不依赖外部网络或重型第三方库，仅需 Python 3 + NumPy 即可离线复跑。

## 目录说明

- `validators/scene_validator.py`：`campus_scene.json` 结构、ENU 坐标尺度、多边形自交与建筑二维重叠校验。
- `validators/mesh_validator.py`：`.glb`（Y-up）与 `.obj`（Z-up）容器合法性、NaN/越界索引、退化三角形、建筑闭合性（破面/边界边）、法线朝向（有符号体积 / 地面朝上比例）及三维 AABB 重叠校验。
- `validators/benchmark.py`：同口径性能基准（文件大小、解析与校验耗时中位数、内存峰值、顶点数/三角面数/节点数）与基线对比工具（自动拒绝不同 `dataset_id` 或不同 `metric_schema_version` 的跨口径对比）。
- `fixtures/jiulonghu_mini_scene.json`：东南大学九龙湖校区核心区离线小样例（李文正图书馆 + 九龙湖水体 + 教学楼 + 主干道 + 草坪）。
- `test_offline_regression.py`：离线回归单测（同时校验正向通过与负向故障注入）。
- `run_validation.py`：针对真实产出物的一键校验与基线记录入口。

## 运行方式

```bash
# 运行离线回归测试
python3 /workspace/campus-3d/tests/test_offline_regression.py

# 对真实建模产物执行几何校验与性能基准
python3 /workspace/campus-3d/tests/run_validation.py \
  --scene /workspace/campus-3d/data/processed/campus_scene.json \
  --glb /workspace/campus-3d/data/processed/campus.glb \
  --dataset-id seu-jiulonghu-core \
  --label mvp-v1 \
  --out /workspace/campus-3d/tests/reports/mvp-v1.json
```
