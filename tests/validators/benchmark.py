"""Reproducible offline performance benchmark and report comparison tool.

Strict metric-consistency rule:
- Every report carries `metric_schema_version` and `dataset_id`.
- `compare_reports` refuses to compare reports with different schemas or datasets
  so apples-to-oranges numbers are never misrepresented as improvements.
"""

from __future__ import annotations

import json
import sys
try:
    import resource
except ImportError:  # Windows does not ship the Unix `resource` module
    resource = None  # type: ignore[assignment]
import time
import tracemalloc
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .mesh_validator import validate_glb_file, validate_obj_file
from .scene_validator import validate_scene_file


METRIC_SCHEMA_VERSION = "0.1"

# Direction of improvement: "lower" means smaller is better, "higher" means larger is better
METRIC_DIRECTIONS: dict[str, str] = {
    "scene_load_ms": "lower",
    "glb_validate_ms": "lower",
    "obj_validate_ms": "lower",
    "peak_tracemalloc_mb": "lower",
    "glb_bytes": "lower",
    "scene_json_bytes": "lower",
    "triangle_count": "neutral",
    "vertex_count": "neutral",
    "node_count": "neutral",
    "fps_avg": "higher",
    "fps_p5": "higher",
}



def _get_process_max_rss_mb() -> float | None:
    """Return peak resident set size in MiB across Linux, macOS, and Windows."""
    if resource is not None:
        raw = float(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
        # macOS reports ru_maxrss in bytes; Linux reports kilobytes.
        if sys.platform == "darwin":
            return round(raw / (1024.0 * 1024.0), 2)
        return round(raw / 1024.0, 2)

    if sys.platform == "win32":
        try:
            import ctypes
            from ctypes import wintypes

            class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", wintypes.DWORD),
                    ("PageFaultCount", wintypes.DWORD),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            counters = PROCESS_MEMORY_COUNTERS()
            counters.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
            h_proc = ctypes.windll.kernel32.GetCurrentProcess()
            if ctypes.windll.psapi.GetProcessMemoryInfo(h_proc, ctypes.byref(counters), counters.cb):
                return round(counters.PeakWorkingSetSize / (1024.0 * 1024.0), 2)
        except Exception:
            return None
    return None


def run_offline_benchmark(
    *,
    dataset_id: str,
    scene_json_path: str | Path,
    glb_path: str | Path | None = None,
    obj_path: str | Path | None = None,
    repeats: int = 5,
    label: str = "run",
    out_path: str | Path | None = None,
) -> dict[str, Any]:
    scene_p = Path(scene_json_path)
    glb_p = Path(glb_path) if glb_path else None
    obj_p = Path(obj_path) if obj_path else None

    # Measure scene JSON load & validation (median of `repeats`)
    scene_times: list[float] = []
    tracemalloc.start()
    scene_report = None
    for _ in range(repeats):
        t0 = time.perf_counter()
        scene_report = validate_scene_file(scene_p)
        scene_times.append((time.perf_counter() - t0) * 1000.0)
    _, scene_peak_bytes = tracemalloc.get_traced_memory()
    tracemalloc.stop()

    glb_times: list[float] = []
    glb_peak_bytes = 0
    glb_report = None
    if glb_p and glb_p.exists():
        tracemalloc.start()
        for _ in range(repeats):
            t0 = time.perf_counter()
            glb_report = validate_glb_file(glb_p)
            glb_times.append((time.perf_counter() - t0) * 1000.0)
        _, glb_peak_bytes = tracemalloc.get_traced_memory()
        tracemalloc.stop()

    obj_times: list[float] = []
    obj_report = None
    if obj_p and obj_p.exists():
        for _ in range(repeats):
            t0 = time.perf_counter()
            obj_report = validate_obj_file(obj_p)
            obj_times.append((time.perf_counter() - t0) * 1000.0)

    def _median(vals: list[float]) -> float | None:
        if not vals:
            return None
        s = sorted(vals)
        return round(s[len(s) // 2], 4)

    max_rss_mb = _get_process_max_rss_mb()
    peak_tracemalloc_mb = round(max(scene_peak_bytes, glb_peak_bytes) / (1024 * 1024), 4)

    metrics: dict[str, Any] = {
        "scene_json_bytes": scene_p.stat().st_size if scene_p.exists() else None,
        "scene_load_ms": _median(scene_times),
        "glb_bytes": glb_p.stat().st_size if (glb_p and glb_p.exists()) else None,
        "glb_validate_ms": _median(glb_times),
        "obj_bytes": obj_p.stat().st_size if (obj_p and obj_p.exists()) else None,
        "obj_validate_ms": _median(obj_times),
        "peak_tracemalloc_mb": peak_tracemalloc_mb,
        "process_max_rss_mb": max_rss_mb,
        "vertex_count": glb_report.metrics.get("vertex_count") if glb_report else None,
        "triangle_count": glb_report.metrics.get("triangle_count") if glb_report else None,
        "node_count": glb_report.metrics.get("node_count") if glb_report else None,
    }

    report: dict[str, Any] = {
        "metric_schema_version": METRIC_SCHEMA_VERSION,
        "dataset_id": dataset_id,
        "label": label,
        "repeats": repeats,
        "timestamp_utc": datetime.now(timezone.utc).isoformat(),
        "metrics": metrics,
        "validation": {
            "scene_ok": scene_report.ok if scene_report else None,
            "glb_ok": glb_report.ok if glb_report else None,
            "obj_ok": obj_report.ok if obj_report else None,
        },
    }

    if out_path is not None:
        out_p = Path(out_path)
        out_p.parent.mkdir(parents=True, exist_ok=True)
        out_p.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")

    return report


def compare_reports(
    baseline: dict[str, Any],
    current: dict[str, Any],
    rel_threshold: float = 0.05,
) -> dict[str, Any]:
    """Compare two benchmark reports, refusing mismatched schemas or datasets."""
    if baseline.get("metric_schema_version") != current.get("metric_schema_version"):
        raise ValueError(
            f"Incompatible metric_schema_version: {baseline.get('metric_schema_version')} vs {current.get('metric_schema_version')}"
        )
    if baseline.get("dataset_id") != current.get("dataset_id"):
        raise ValueError(
            f"Cannot compare different datasets: {baseline.get('dataset_id')} vs {current.get('dataset_id')}"
        )

    improved: list[dict[str, Any]] = []
    regressed: list[dict[str, Any]] = []
    unchanged: list[dict[str, Any]] = []

    b_metrics = baseline.get("metrics", {})
    c_metrics = current.get("metrics", {})

    for key, direction in METRIC_DIRECTIONS.items():
        bv = b_metrics.get(key)
        cv = c_metrics.get(key)
        if bv is None or cv is None:
            continue
        delta = cv - bv
        rel = (delta / bv) if bv != 0 else (0.0 if delta == 0 else float("inf"))
        entry = {
            "metric": key,
            "baseline": bv,
            "current": cv,
            "delta": round(delta, 4),
            "rel_pct": round(rel * 100.0, 2) if rel != float("inf") else None,
        }
        if direction == "neutral" or abs(rel) < rel_threshold:
            unchanged.append(entry)
        elif (direction == "lower" and delta < 0) or (direction == "higher" and delta > 0):
            improved.append(entry)
        else:
            regressed.append(entry)

    return {
        "dataset_id": baseline["dataset_id"],
        "baseline_label": baseline.get("label"),
        "current_label": current.get("label"),
        "improved": improved,
        "regressed": regressed,
        "unchanged": unchanged,
    }
