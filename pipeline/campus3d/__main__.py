"""CLI entry point: python -m campus3d <ingest|build|export|run>."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .build import build
from .export import export
from .ingest import ingest
from .scene import validate_scene


def _load_scene(scene_path: str) -> dict:
    p = Path(scene_path)
    if not p.exists():
        print(f"Error: scene file not found: {p}", file=sys.stderr)
        sys.exit(3)
    with open(p, "r", encoding="utf-8") as f:
        scene = json.load(f)
    errs = validate_scene(scene)
    if errs:
        print(f"Error: invalid scene {p}: {errs[:5]}", file=sys.stderr)
        sys.exit(3)
    return scene


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m campus3d",
        description="校园环境 3D 程序化建模管线 (ingest / build / export / run)",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_ingest = sub.add_parser("ingest", help="导入并标准化原始地理数据为 campus_scene.json")
    p_ingest.add_argument("--config", required=True, help="YAML 配置文件路径")
    p_ingest.add_argument("--out", default=None, help="输出目录（默认读取配置 output_dir）")

    p_build = sub.add_parser("build", help="从 campus_scene.json 生成三维网格并输出统计")
    p_build.add_argument("--scene", required=True, help="campus_scene.json 路径")
    p_build.add_argument("--dump", default=None, help="可选：保存中间网格统计 JSON 的目录")

    p_export = sub.add_parser("export", help="从 campus_scene.json 构建并导出 3D 模型")
    p_export.add_argument("--scene", required=True, help="campus_scene.json 路径")
    p_export.add_argument("--format", dest="fmt", default="glb", choices=["glb", "gltf", "obj"], help="导出格式")
    p_export.add_argument("--out", required=True, help="输出目录")
    p_export.add_argument("--up-axis", dest="up_axis", default=None, choices=["y", "z"], help="向上轴（glTF默认y，OBJ默认z）")

    p_run = sub.add_parser("run", help="一键执行 ingest -> build -> export")
    p_run.add_argument("--config", required=True, help="YAML 配置文件路径")
    p_run.add_argument("--format", dest="fmt", default="glb", choices=["glb", "gltf", "obj", "all"], help="导出格式（all 同时导出 glb 与 obj）")
    p_run.add_argument("--out", default=None, help="输出目录（默认读取配置 output_dir）")
    p_run.add_argument("--up-axis", dest="up_axis", default=None, choices=["y", "z"], help="可选覆盖导出向上轴")

    args = parser.parse_args(argv)

    try:
        if args.command == "ingest":
            scene = ingest(args.config, args.out)
            print(
                f"[ingest] {scene['name']}: buildings={len(scene['buildings'])}, "
                f"roads={len(scene['roads'])}, water={len(scene['water'])}, green={len(scene['green'])}"
            )
            return 0

        if args.command == "build":
            scene = _load_scene(args.scene)
            meshes = build(scene)
            stats = {
                cat: {
                    "items": len(items),
                    "vertices": int(sum(len(m.vertices) for m in items)),
                    "faces": int(sum(len(m.faces) for m in items)),
                }
                for cat, items in meshes.by_category().items()
            }
            print(f"[build] {meshes.scene_name}: {json.dumps(stats, ensure_ascii=False)}")
            if args.dump:
                dump_dir = Path(args.dump)
                dump_dir.mkdir(parents=True, exist_ok=True)
                with open(dump_dir / "build_stats.json", "w", encoding="utf-8") as f:
                    json.dump(stats, f, ensure_ascii=False, indent=2)
            return 0

        if args.command == "export":
            scene = _load_scene(args.scene)
            meshes = build(scene)
            files = export(meshes, args.out, fmt=args.fmt, up_axis=args.up_axis)
            print(f"[export] wrote: {files}")
            return 0

        if args.command == "run":
            import yaml
            cfg_p = Path(args.config).resolve()
            with open(cfg_p, "r", encoding="utf-8") as f:
                cfg = yaml.safe_load(f)
            scene = ingest(args.config, args.out)
            out_dir = args.out or str((cfg_p.parent / cfg.get("output_dir", "processed")).resolve())
            stem = cfg.get("output_stem")
            meshes = build(scene)
            fmts = ["glb", "obj"] if args.fmt == "all" else [args.fmt]
            written: list[str] = []
            for f_item in fmts:
                written.extend(export(meshes, out_dir, fmt=f_item, up_axis=args.up_axis, stem=stem))
            print(
                f"[run] {scene['name']}: buildings={len(meshes.buildings)}, "
                f"roads={len(meshes.roads)}, water={len(meshes.water)}, green={len(meshes.green)}"
            )
            print(f"[run] outputs: {written}")
            return 0

    except (FileNotFoundError, ValueError) as exc:
        print(f"Input error: {exc}", file=sys.stderr)
        return 3
    except Exception as exc:
        print(f"Processing error: {exc}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
