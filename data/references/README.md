# 东南大学九龙湖校区 地标参考图与建筑参数

本目录为「校园环境 3D 建模软件」项目收集的核心地标公开实景参考图与公开建筑参数，供数据与重建、渲染与交互模块调用。

- `landmarks.json`：各地标的公开建筑参数、建模要点与来源（`status`：verified=公开文字来源核实；partial=仅据实景图观察或来源不完整；unverified=未公开/待核实，value 为 null）。
- `manifest.json`：每张图片的相对路径、所属地标、角度/用途、格式、分辨率、字节数、来源页面与文件直链、协议/版权、作者、核验状态。
- 各地标子目录：已逐张人工查看核验的图片（内容匹配、无水印、PIL 可解码）。

## 资产清单

| 地标 | 目录 | 文件数 | 其中补充/辅助 | 体积 |
|---|---|---|---|---|
| 李文正图书馆 | `li_wenzheng_library/` | 9 | 5 | 17.02 MB |
| 九龙湖体育馆 | `jiulonghu_gymnasium/` | 8 | 6 | 20.90 MB |
| 焦廷标馆 | `jiao_tingbiao_hall/` | 1 | 0 | 3.94 MB |
| 圆形报告厅 | `circular_auditorium/` | 1 | 0 | 3.79 MB |
| 南门 | `south_gate/` | 3 | 0 | 10.29 MB |
| 北门（补充） | `north_gate/` | 1 | 0 | 2.76 MB |
| 西门（补充） | `west_gate/` | 1 | 0 | 0.82 MB |
| 合计 | | 24 | | 59.51 MB |

### 李文正图书馆

| 文件 | 角度/用途 | 分辨率 | 大小 | 协议 | 备注 |
|---|---|---|---|---|---|
| `li_wenzheng_library/front_south_entrance_from_lawn.jpg` | 南立面正面（主入口），从大草坪向北拍摄 | 4032x3024 | 5.04 MB | CC BY-SA 4.0 |  |
| `li_wenzheng_library/front_south_facade_with_118_logo.jpg` | 南立面正面远景（前景为118周年校庆纪念牌） | 4032x3024 | 4.63 MB | CC BY-SA 4.0 | 前景纪念牌遮挡部分台阶/台地 |
| `li_wenzheng_library/oblique_southeast_corner_plaza.jpg` | 东南转角斜视，含东侧广场与孔子像 | 4032x3024 | 4.28 MB | CC BY-SA 4.0 |  |
| `li_wenzheng_library/aerial_oblique_northwest_roof_courtyards.png` | 西北侧高空斜俯视（航拍） | 1920x562 | 2.13 MB | 版权归东南大学/东南大学教育基金会所有，仅作项目内部建模参考，不再分发 | 全景横幅，高562px；图片为教育基金会「东南大学九龙湖体育馆」页面的栏目配图（内容为李文正图书馆航拍） |
| `li_wenzheng_library/plans/floor_plan_F1.png` | 李文正图书馆 1 层平面图（图书馆官网） | 750x377 | 0.23 MB | 版权归东南大学图书馆所有，仅作项目内部建模参考 | 补充；平面图非实景照片，作为辅助参考 |
| `li_wenzheng_library/plans/floor_plan_F2.png` | 李文正图书馆 2 层平面图（图书馆官网） | 750x376 | 0.17 MB | 版权归东南大学图书馆所有，仅作项目内部建模参考 | 补充；平面图非实景照片，作为辅助参考 |
| `li_wenzheng_library/plans/floor_plan_F3.png` | 李文正图书馆 3 层平面图（图书馆官网） | 750x375 | 0.19 MB | 版权归东南大学图书馆所有，仅作项目内部建模参考 | 补充；平面图非实景照片，作为辅助参考 |
| `li_wenzheng_library/plans/floor_plan_F4.png` | 李文正图书馆 4 层平面图（图书馆官网） | 750x376 | 0.18 MB | 版权归东南大学图书馆所有，仅作项目内部建模参考 | 补充；平面图非实景照片，作为辅助参考 |
| `li_wenzheng_library/plans/floor_plan_F5.png` | 李文正图书馆 5 层平面图（图书馆官网） | 750x375 | 0.17 MB | 版权归东南大学图书馆所有，仅作项目内部建模参考 | 补充；平面图非实景照片，作为辅助参考 |

### 九龙湖体育馆

| 文件 | 角度/用途 | 分辨率 | 大小 | 协议 | 备注 |
|---|---|---|---|---|---|
| `jiulonghu_gymnasium/aerial_oblique_with_plaza_and_annexes.jpg` | 高空斜俯视，含主馆、两侧副馆与入口广场 | 3774x2830 | 2.81 MB | CC BY-SA 4.0 | 文件名含 Stadium，但 Commons 描述为「东南大学九龙湖校区体育馆俯瞰」 |
| `jiulonghu_gymnasium/front_main_entrance_plaza.jpg` | 主入口正面，隔广场与花坛拍摄（建成初期） | 5616x3744 | 17.73 MB | 版权归东南大学所有，仅作项目内部建模参考，不再分发 |  |
| `jiulonghu_gymnasium/front_plaza_with_annexes_lowres.jpg` | 主入口正面，广场及两侧副馆 | 500x375 | 0.05 MB | 版权归东南大学所有，仅作项目内部建模参考，不再分发 | 补充；宽仅500px，低于600px建议值，仅作补充角度参考 |
| `jiulonghu_gymnasium/front_plaza_lampposts_lowres.jpg` | 主入口正面，广场灯柱前景 | 500x332 | 0.08 MB | 版权归东南大学所有，仅作项目内部建模参考，不再分发 | 补充；宽仅500px，低于600px建议值，仅作补充角度参考 |
| `jiulonghu_gymnasium/annex_facade_lowres.jpg` | 副馆（训练馆）立面近景 | 500x238 | 0.05 MB | 版权归东南大学所有，仅作项目内部建模参考，不再分发 | 补充；宽仅500px，低于600px建议值，仅作补充角度参考 |
| `jiulonghu_gymnasium/distant_view_lowres.jpg` | 远景（隔场地远眺主馆） | 500x333 | 0.05 MB | 版权归东南大学所有，仅作项目内部建模参考，不再分发 | 补充；宽仅500px，低于600px建议值，仅作补充角度参考 |
| `jiulonghu_gymnasium/elevated_oblique_annexes_lowres.jpg` | 高处斜视，主馆与副馆、道路 | 500x333 | 0.07 MB | 版权归东南大学所有，仅作项目内部建模参考，不再分发 | 补充；宽仅500px，低于600px建议值，仅作补充角度参考 |
| `jiulonghu_gymnasium/oblique_side_flagpoles_lowres.jpg` | 斜侧面，前景旗杆与道路 | 500x276 | 0.06 MB | 版权归东南大学所有，仅作项目内部建模参考，不再分发 | 补充；宽仅500px，低于600px建议值，仅作补充角度参考 |

### 焦廷标馆

| 文件 | 角度/用途 | 分辨率 | 大小 | 协议 | 备注 |
|---|---|---|---|---|---|
| `jiao_tingbiao_hall/aerial_student_hall_complex.jpg` | 高空斜俯视大学生活动中心-焦廷标馆综合体 | 4032x3024 | 3.94 MB | CC BY-SA 4.0 | 同一综合体也包含圆形报告厅，circular_auditorium 通过 manifest 的 related_landmarks 引用 |

### 圆形报告厅

| 文件 | 角度/用途 | 分辨率 | 大小 | 协议 | 备注 |
|---|---|---|---|---|---|
| `circular_auditorium/southwest_view_circular_hall_and_auditorium.jpg` | 西南向地面视角，圆形报告厅与礼堂及大台阶、广场 | 4032x3024 | 3.79 MB | CC BY-SA 4.0 |  |

### 南门

| 文件 | 角度/用途 | 分辨率 | 大小 | 协议 | 备注 |
|---|---|---|---|---|---|
| `south_gate/south_gate_frontal_dusk.jpg` | 南门外广场向北看，黄昏 | 4912x3264 | 4.03 MB | CC BY-SA 3.0 |  |
| `south_gate/south_gate_frontal_day.jpg` | 南门正面白天 | 4912x3264 | 3.90 MB | CC BY-SA 3.0 |  |
| `south_gate/south_gate_panorama_dusk.jpg` | 南门全景（黄昏，横向全景） | 8192x1856 | 2.36 MB | CC BY-SA 3.0 |  |

### 北门（补充）

| 文件 | 角度/用途 | 分辨率 | 大小 | 协议 | 备注 |
|---|---|---|---|---|---|
| `north_gate/north_gate_exterior.jpg` | 北门外侧（补充） | 3648x2736 | 2.76 MB | CC BY-SA 3.0 | 阴天，画面偏暗 |

### 西门（补充）

| 文件 | 角度/用途 | 分辨率 | 大小 | 协议 | 备注 |
|---|---|---|---|---|---|
| `west_gate/west_gate_close.jpg` | 西门近景（补充；Commons 描述为 West Gate） | 2272x1704 | 0.82 MB | CC BY-SA 4.0 |  |

## 协议与使用说明

- Wikimedia Commons 图片均为 CC BY-SA 3.0 / 4.0，需署名作者并按相同方式共享；作者见 manifest.json 的 `author` 字段。
- 东南大学官网/教育基金会/图书馆官网图片版权归学校所有，仅作项目内部建模参考，不建议对外再分发。
- 参考图只用于建模对照与材质判断，不应直接作为贴图烘焙进发布模型，除非确认授权。

## 使用建议

- 首批精修：李文正图书馆、九龙湖体育馆。图书馆可用 3 张地面视角确定南立面柱廊、塔楼与台阶比例，用航拍确定屋顶与两座内庭；1–5 层平面图用于内庭位置与出入口判断。
- 体育馆高分辨率图仅 2 张（航拍 + 主入口正面），另有 6 张宽 500px 的官方低分辨率补充图，可用于角度补充但不适合细部材质采样。
- 圆形报告厅与焦廷标馆同属大学生活动中心-焦廷标馆综合体，航拍图 `jiao_tingbiao_hall/aerial_student_hall_complex.jpg` 可共用（manifest 中以 `related_landmarks` 标注）。

## 缺失角度与缺口

- 李文正图书馆：缺正北立面（背面）地面近景、正东/正西立面正视、入口大楼梯近景细部；航拍为 1920x562 横幅。地面图均为南侧/东南侧。
- 九龙湖体育馆：缺高分辨率背面、侧面近景与屋顶细部；实际建筑高度未公开。
- 焦廷标馆：仅 1 张航拍，缺地面立面近景；立面材质无文字来源。
- 圆形报告厅：仅 1 张西南向地面图 + 共用航拍；层数、高度未公开。
- 南门：3 张均为门外正面/全景，缺校内侧背面；尺寸未公开。东门未收集到合格图片。北门、西门各 1 张补充。
- 部分新闻来源（搜狐转载、中国经济网转载）在收集时已抓取存档，但原始 URL 未留存，landmarks.json 中以来源名称标注。
