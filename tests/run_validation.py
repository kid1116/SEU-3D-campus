"""CLI entry point to validate real campus_scene.json / .glb / .obj artifacts and record benchmarks."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

from validators.benchmark import compare_reports, run_offline_benchmark
from validators.mesh_validator import validate_glb_file, validate_obj_file
from validators.scene_validator import validate_scene_file


def main() -> int:
    parser = argparse.ArgumentParser(description="campus-3d 离线几何校验与性能基准工具")
    parser.add_argument("--scene", type=Path, required=True, help="campus_scene.json 路径")
    parser.add_argument("--glb", type=Path, default=None, help=".glb 模型路径")
    parser.add_argument("--obj", type=Path, default=None, help=".obj 模型路径")
    parser.add_argument("--dataset-id", type=str, default="seu-jiulonghu-core", help="数据集标识（用于同口径对比）")
    parser.add_argument("--label", type=str, default="run", help="本次测试标签")
    parser.add_argument("--out", type=Path, default=None, help="基准报告 JSON 输出路径")
    parser.add_argument("--compare", type=Path, default=None, help="基线报告 JSON 路径，用于对比变好/变差")
    parser.add_argument("--repeats", type=int, default=5, help="基准重复次数")
    args = parser.parse_args()

    ok = True
    s_rep = validate_scene_file(args.scene)
    print(f"[SCENE] ok={s_rep.ok} errors={len(s_rep.errors)} warnings={len(s_rep.warnings)} metrics={s_rep.metrics}")
    for e in s_rep.errors:
        print(f"  ERROR: {e}")
    ok = ok and s_rep.ok

    if args.glb:
        g_rep = validate_glb_file(args.glb)
        print(f"[GLB]   ok={g_rep.ok} errors={len(g_rep.errors)} warnings={len(g_rep.warnings)} metrics={g_rep.metrics}")
        for e in g_rep.errors:
            print(f"  ERROR: {e}")
        ok = ok and g_rep.ok

    if args.obj:
        o_rep = validate_obj_file(args.obj)
        print(f"[OBJ]   ok={o_rep.ok} errors={len(o_rep.errors)} warnings={len(o_rep.warnings)} metrics={o_rep.metrics}")
        for e in o_rep.errors:
            print(f"  ERROR: {e}")
        ok = ok and o_rep.ok

    bench = run_offline_benchmark(
        dataset_id=args.dataset_id,
        scene_json_path=args.scene,
        glb_path=args.glb,
        obj_path=args.obj,
        repeats=args.repeats,
        label=args.label,
        out_path=args.out,
    )
    print(f"[BENCH] {json.dumps(bench['metrics'], ensure_ascii=False)}")

    if args.compare and args.compare.exists():
        base = json.loads(args.compare.read_text(encoding="utf-8"))
        diff = compare_reports(base, bench)
        print(f"[DIFF] improved={diff['improved']}")
        print(f"[DIFF] regressed={diff['regressed']}")

    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
