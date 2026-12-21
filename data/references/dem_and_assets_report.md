# 校园高程数据（DEM）可行性与合法 CC0 资产清单

更新日期：2026-12-21

## 一、公开 DEM 高程数据可行性评估

| 数据集 | 空间分辨率 | 类型 | 许可协议 | 针对九龙湖校区的评估结论 |
| --- | --- | --- | --- | --- |
| **Copernicus DEM GLO-30** | 30 m | DSM（表面模型，含建筑与树冠回波） | Copernicus 免费开放许可（需署名） | 开放 30 m 数据中精度最优；但九龙湖校区地处南京江宁平原且经人工平整，30 m DSM 会把密集教学楼与树林回波误判为地形起伏，直接抬升地面反而导致建筑悬空或道路异常坡度。 |
| **SRTM 1-arcsec** | 30 m | DSM（2000 年采集） | Public Domain | 采集早于九龙湖校区建设（2006 年启用），不反映现状场地标高。 |
| **ALOS AW3D30** | 30 m | DSM | 免费注册开放使用（需署名） | 与 GLO-30 类似，分辨率不足以刻画校内微地形与台阶。 |

**落地建议**：
1. 数据契约中保留 `elevation` 可选字段（默认 `0.0 m`，相对基准面），预留后续接入高精度实测高程（≤ 2 m 激光雷达/测绘 DEM）的能力；
2. 现阶段**不建议**用 30 m 公开 DSM 直接生成校园起伏地形，以免引入建筑悬空与道路穿模；仅当获得校方测绘高程或高精度局部标高（如湖岸驳岸、图书馆南侧大台阶 `4.8 m`）时再启用。

## 二、可合法打包发布的 CC0 材质、植被与校园公共设施资产

1. **已验证落盘并可直接打包（CC0-1.0）**：
   - `/workspace/campus-3d/data/textures/` 下已有 **7 套 1K PBR 贴图**（`light_stone_facade`、`red_brick_facade`、`fair_faced_concrete_wall`、`plaza_stone_paving`、`asphalt_road`、`campus_lawn_grass`、`dark_metal_aluminum`）与 **2 套 1K 晴天 HDRI**（`noon_grass_1k.hdr`、`kloofendal_43d_clear_puresky_1k.hdr`），总计 `26.35 MB`，全部来源于 Poly Haven，协议为 `CC0-1.0`。
2. **建议用于 P1 环境细节（InstancedMesh）的外部 CC0 轻量模型源**：
   - **行道树 / 灌木 / 校园绿化**：[Poly Haven 3D Models (CC0)](https://polyhaven.com/models/nature) 与 [Quaternius Ultimate Stylized / Nature Pack (CC0)](https://quaternius.com/)（低面数 glTF，适合 Three.js `InstancedMesh` 批量渲染，单棵树建议控制在 `200–600` 面以内）。
   - **路灯 / 长椅 / 垃圾桶 / 斑马线与交通设施**：[Kenney City Kit / Nature Kit (CC0)](https://kenney.nl/assets) 与 [Poly Haven Props (CC0)](https://polyhaven.com/models)（标准低模 glTF，零版权风险）。
   - **严格版权红线**：`/workspace/campus-3d/data/references/` 下所有东大官网、校史馆及公开网络实拍图均标记 `can_bundle_in_release: false`，**仅限内部建模校准，严禁打入发布包或公开分发**。
