# 校园环境 3D 建模软件 · 前端视口与交互 (`app/`)

基于 **Vite + TypeScript + Three.js** 实现的全中文 3D 视口查看与轻量编辑前端，严格遵循 `/workspace/campus-3d/docs/03-data-contracts.md`（`schema_version: "0.1"`）。

## 快速启动

```bash
cd /workspace/campus-3d/app
npm install
npm run dev      # 启动开发服务（默认 http://localhost:5173）
npm run build    # TypeScript 类型检查 + 生产构建
```

## 已实现功能

- **场景加载**：自动优先加载 `/workspace/campus-3d/data/processed/campus_scene.glb`（或 `.json`），未产出时自动回退至内置九龙湖核心切片离线示意样例；支持按钮与拖放导入 `.glb` / `.gltf` / `campus_scene.json`。
- **相机漫游与视角切换**：阻尼轨道漫游，支持默认透视、正交俯视、南北东西立面、聚焦选中对象及一键重置视角。
- **图层与光照管理**：建筑/道路/水体/绿地四大图层显隐与数量统计；4 种光照预设、太阳高度角/方位角调节、阴影与网格/坐标轴开关。
- **对象选中与编辑**：点击高亮并展示中文属性（名称、编号、层数、extras/tags），支持实时调整建筑高度、切换材质预设/自定义颜色、单独隐藏/显示。
- **模型导出与扩展预留**：支持一键导出 `.glb`、`.obj` 及编辑后的 `campus_scene.json`；通过 `window.__CAMPUS3D_APP__` 暴露性能指标读取与扩展面板注册接口。
