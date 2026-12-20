# 外部轻量素材与开源图生 3D 工作流清单

> 核验时间：2026-12-20（PT）。下列链接均在核验时返回 HTTP 200；Poly Haven 模型的 glTF 组成文件逐个用 HEAD 请求确认可下载。
> 本文件只做清单与建议，**没有下载任何模型文件**，`data/textures/` 目录保持只放贴图与 HDRI。

## 1. 轻量植物与校园小品（免费商用 / CC0）

### 1.1 Poly Haven 模型（CC0-1.0，写实扫描风格）

Poly Haven 的 glTF 不是单个文件：1k 版本通常由 `.gltf` + `.bin` + `diff` / `nor_gl` / `arm` 三张贴图组成（共 5 个文件）。下表体积是这些文件的合计。Three.js 的 `GLTFLoader` 会按 `.gltf` 内的相对路径自动加载其余文件，所以要保持同一目录结构。

| 用途 | 资产 | 三角面数 | 1k glTF 合计体积 | 页面 | 直接下载（.gltf 入口） | 建议 |
|---|---|---|---|---|---|---|
| 长椅 | painted_wooden_bench | 630 | 1.99 MB | https://polyhaven.com/a/painted_wooden_bench | https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/painted_wooden_bench/painted_wooden_bench_1k.gltf | 面数极低，适合大量实例化摆放 |
| 路灯 | street_lamp_02 | 20,338 | 1.87 MB | https://polyhaven.com/a/street_lamp_02 | https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/street_lamp_02/street_lamp_02_1k.gltf | 体积 < 2 MB；沿道路实例化时建议先减面 |
| 路灯（备选） | street_lamp_01 | 30,610 | 2.17 MB | https://polyhaven.com/a/street_lamp_01 | https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/street_lamp_01/street_lamp_01_1k.gltf | 略超 2 MB |
| 灌木 | shrub_03 | 16,955 | 1.63 MB | https://polyhaven.com/a/shrub_03 | https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/shrub_03/shrub_03_1k.gltf | 灌木中面数最低，优先 |
| 灌木 | shrub_04 | 47,813 | 1.91 MB | https://polyhaven.com/a/shrub_04 | https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/shrub_04/shrub_04_1k.gltf | 需减面或只少量使用 |
| 灌木 | shrub_02 | 52,317 | 1.97 MB | https://polyhaven.com/a/shrub_02 | https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/shrub_02/shrub_02_1k.gltf | 同上 |
| 地被植物 | fern_02 | 6,232 | 1.15 MB | https://polyhaven.com/a/fern_02 | https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/fern_02/fern_02_1k.gltf | 花坛、建筑周边绿化 |
| 户外桌椅 | outdoor_table_chair_set_01 | 9,828 | 1.24 MB | https://polyhaven.com/a/outdoor_table_chair_set_01 | https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/outdoor_table_chair_set_01/outdoor_table_chair_set_01_1k.gltf | 广场、湖边休憩区 |
| 花坛/种植箱 | planter_box_01 | 8,094 | 2.34 MB | https://polyhaven.com/a/planter_box_01 | https://dl.polyhaven.org/file/ph-assets/Models/gltf/1k/planter_box_01/planter_box_01_1k.gltf | 入口广场点缀 |

**不建议直接使用的 Poly Haven 模型**（体积或面数过大，不符合全校 GLB ≤ 5 MB 的预算）：
- `tree_small_02`：1k glTF 约 101 MB，约 465 万面；
- `jacaranda_tree`：1k glTF 约 215 MB，约 31 万面；
- `shrub_01`：1k 约 6.9 MB，约 28 万面。

Poly Haven 的树木基本是高精度扫描，**行道树建议改用下面的低多边形 CC0 模型包**，或在 Blender 中程序化生成后减面。

### 1.2 低多边形 CC0 模型包（适合行道树、路灯、指示牌等批量小品）

| 来源 | 内容 | 格式 | 协议 | 页面（已核验 200） | 适用 |
|---|---|---|---|---|---|
| Kenney Nature Kit | 330 个自然类资产（树、灌木、岩石、植被） | 下载包（页面标注 3D） | CC0 | https://kenney.nl/assets/nature-kit | 行道树、灌木的轻量低模 |
| Kenney City Kit (Roads) | 90 个道路类资产 | 下载包 | CC0 | https://kenney.nl/assets/city-kit-roads | 道路、路缘、路灯等街道小品的低模参考 |
| Quaternius Ultimate Stylized Nature | 63 个模型 | FBX / OBJ / Blend / glTF | CC0 | https://quaternius.com/packs/ultimatestylizednature.html | 风格化树木与灌木，含 glTF |
| Quaternius Stylized Nature MegaKit | 116 个模型 | FBX / OBJ / Blend / glTF | CC0 | https://quaternius.com/packs/stylizednaturemegakit.html | 更多树种与植被变体 |
| Quaternius Ultimate Nature | 150 个模型 | FBX / OBJ / Blend | CC0 | https://quaternius.com/packs/ultimatenature.html | 树木、灌木（需在 Blender 转 glTF） |
| Quaternius Downtown City MegaKit | 315 个模型 | FBX / Blend / glTF | CC0 | https://quaternius.com/packs/downtowncitymegakit.html | 城市街道小品（长椅、路灯、指示牌等可从中挑选） |
| Quaternius Modular Streets | 25 个模型 | FBX / OBJ / Blend | CC0 | https://quaternius.com/packs/modularstreets.html | 街道模块 |

说明：
- Kenney 与 Quaternius 的下载按钮由页面脚本提供，本次只核验了页面可访问与页面上标注的 CC0 协议，没有下载压缩包，也没有逐个检查包内文件。
- 低多边形包是风格化外观，和写实扫描贴图混用时风格可能不统一；建议统一做减面、重新指定简单材质，或只当作占位与比例参考。
- 这些站点没有石墩、指示牌的专门单项资源。石墩可以用简单圆柱/方柱几何体加 `light_stone_facade` 贴图程序化生成；指示牌可以用薄板几何体加文字贴图生成。

### 1.3 下载与整理建议
- 如需落盘，建议新建 `data/models/<asset_id>/`，不要和贴图混放；每个 glTF 连同 `.bin` 与贴图一起保存。
- 实例化：同一模型多次摆放时使用 `THREE.InstancedMesh`，避免重复加载。
- 预算参考：v1.2 文档要求单栋 LOD2 地标 ≤ 3,000 面、全校 GLB ≤ 5 MB，小品应尽量控制在每个几百到几千面。

## 2. 开源 / 免费图生 3D（Image-to-3D）工具与校园建模工作流

| 工具 | 链接（已核验 200） | 协议 | 硬件需求（官方 README 说明） | 在本项目中的适用场景与建议 |
|---|---|---|---|---|
| **TripoSR** | https://github.com/VAST-AI-Research/TripoSR · https://huggingface.co/stabilityai/TripoSR | MIT（代码与预训练模型） | 单张图片默认约 6 GB 显存 | 单图快速出粗模，速度快、门槛低；适合路灯、石墩、雕塑等单体小品的初稿。几何细节一般，背面靠推断，之后需要在 Blender 中清理、减面 |
| **TripoSG** | https://github.com/VAST-AI-Research/TripoSG | MIT | 至少 8 GB 显存的 CUDA GPU | TripoSR 的后续模型，形状质量更好；同样适合单体小品 |
| **TRELLIS** | https://github.com/microsoft/TRELLIS · https://huggingface.co/microsoft/TRELLIS-image-large | MIT（部分子模块另有协议） | NVIDIA GPU，至少 16 GB 显存（在 A100 / A6000 上验证） | 图像或文本生成 3D，可输出网格、3D 高斯等；适合有独立主体的建筑局部或小品。校园建筑常被树木遮挡，建议先裁剪、去背景 |
| **TRELLIS.2** | https://github.com/microsoft/TRELLIS.2 | MIT（nvdiffrast、nvdiffrec 依赖另有协议） | NVIDIA GPU，至少 24 GB 显存 | 新一代版本，支持 PBR 材质输出；显存要求高，适合有高端 GPU 时做精细小品 |
| **Hunyuan3D-2** | https://github.com/Tencent-Hunyuan/Hunyuan3D-2 · https://huggingface.co/tencent/Hunyuan3D-2 | 腾讯混元社区许可（**非 OSI 开源协议**）：仅限指定地区使用（不含欧盟、英国、韩国）；产品月活超过 100 万需另行申请授权 | 形状生成 6 GB 显存；形状加纹理合计 16 GB | 形状加纹理质量较高，适合地标局部构件（柱廊、屋顶构件）与小品。使用前需确认许可的地区与用途条款 |
| **Hunyuan3D-2.1** | https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1 · https://huggingface.co/tencent/Hunyuan3D-2.1 | 腾讯混元 3D 2.1 社区许可（同上，非 OSI 开源） | 形状 10 GB；纹理 21 GB；合计 29 GB | 可输出 PBR 纹理，但显存需求最高 |
| **InstantMesh** | https://github.com/TencentARC/InstantMesh · https://huggingface.co/TencentARC/InstantMesh | Apache-2.0 | README 未给出具体显存数字；支持用双 GPU 运行 demo 以节省显存 | 单图先生成多视图再重建网格，适合小品与独立物体 |
| **Shap-E** | https://github.com/openai/shap-e | MIT | README 未说明 | 较早的文本/图像生成 3D 基线，质量低于上述新模型，只建议做对比实验 |
| **SAM 3D Objects** | https://github.com/facebookresearch/sam-3d-objects | SAM License（自定义许可，非 MIT/CC0） | README 未说明 | 可以从含遮挡的照片中分割并重建物体；许可需单独审阅 |
| **Blender + OSM（本项目 pipeline）** | 项目内 `pipeline/` | 项目自身 | CPU 即可 | 校园整体体块的主力方案：OSM 轮廓 → 程序化 LOD1/LOD2。外部生成模型通过 `custom_asset` 按 `building_id` 替换 |
| **Blosm（Blender 插件）** | https://github.com/vvoovv/blosm | GPL（源码）；通过 Gumroad 分发，可自愿付费 | Blender | 在 Blender 中导入 OSM 建筑、地形、道路做手工精修的参考底图 |
| Maps Models Importer | https://github.com/eliemichel/MapsModelsImporter | GPL-3.0 | Blender + RenderDoc | 从 Google Maps / Earth 截取三维数据。**地图数据有版权与使用条款限制，不建议用于可分发或商用成果**，仅作形状参考时也需谨慎 |

### 2.1 推荐工作流（九龙湖地标 + 校园小品）

1. **校园整体与地标主体**：继续用 OSM 轮廓加程序化 LOD2（`landmarks_mesh.py`）。建筑是规则几何体，程序化方法比图生 3D 更可控，也更容易满足面数与体积预算。
2. **地标细节补充**：用多角度实景参考图（`data/references/`）在 Blender 中手工精修，导出 `.glb` 后通过 `custom_asset` 接入。
3. **图生 3D 的合理用途**：独立、可完整拍摄的单体对象，例如雕塑、石碑、特色路灯、校门局部装饰。
   - 低显存（6–8 GB）：TripoSR / TripoSG（MIT）。
   - 中高显存（≥16 GB）：TRELLIS（MIT）或 InstantMesh（Apache-2.0）。
   - Hunyuan3D 系列质量好，但属于社区许可，商用或分发前要核对条款。
4. **输入准备**：单张照片尽量主体居中、背景干净、光照均匀；可先用去背景工具得到透明背景图。
5. **后处理**：Blender 中清理背面、重新拓扑或减面（Decimate），统一比例与朝向（glTF 为 Y-up），烘焙或替换为本目录的 CC0 PBR 贴图，再用 Draco / Meshopt 压缩后导出 `.glb`。
6. **验收**：按 `tests/` 的网格校验检查法线、闭合性、面数与体积。

### 2.2 协议注意
- 优先 MIT / Apache-2.0 / CC0 的工具与素材。
- 生成模型的输出是否可商用，取决于工具许可和**输入图片的版权**。网络照片（如校方官网、新闻图片）通常保留版权，只宜作为参考，不宜直接当作可贴图或可分发的成果。
