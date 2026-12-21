"""Scene schema validation and intermediate mesh data structures."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

import numpy as np


CATEGORIES = ("buildings", "roads", "water", "green")


@dataclass
class MeshItem:
    """Single feature triangle mesh in local ENU (Z-up) coordinates."""

    id: str
    category: str
    vertices: np.ndarray  # (N, 3) float64/float32 in ENU Z-up
    faces: np.ndarray  # (M, 3) int32
    name: str | None = None
    properties: dict[str, Any] = field(default_factory=dict)
    parts: list[tuple[str, np.ndarray, np.ndarray]] = field(default_factory=list)


@dataclass
class SceneMeshes:
    """Categorized meshes built from a standardized campus_scene.json."""

    scene_name: str
    crs: dict[str, Any]
    origin: dict[str, Any]
    bounds: dict[str, Any]
    buildings: list[MeshItem] = field(default_factory=list)
    roads: list[MeshItem] = field(default_factory=list)
    water: list[MeshItem] = field(default_factory=list)
    green: list[MeshItem] = field(default_factory=list)

    def by_category(self) -> dict[str, list[MeshItem]]:
        return {
            "buildings": self.buildings,
            "roads": self.roads,
            "water": self.water,
            "green": self.green,
        }

    def total_items(self) -> int:
        return sum(len(v) for v in self.by_category().values())


def _is_point_2d(pt: Any) -> bool:
    return (
        isinstance(pt, (list, tuple))
        and len(pt) == 2
        and all(isinstance(v, (int, float)) and np.isfinite(v) for v in pt)
    )


def _validate_ring(ring: Any, path: str, errors: list[str]) -> None:
    if not isinstance(ring, list) or len(ring) < 3:
        errors.append(f"{path}: ring must be a list of at least 3 [x, y] points")
        return
    for idx, pt in enumerate(ring):
        if not _is_point_2d(pt):
            errors.append(f"{path}[{idx}]: invalid 2D coordinate {pt!r}")
            return


def validate_scene(scene: dict[str, Any]) -> list[str]:
    """Validate campus_scene.json against schema_version 0.1.

    Returns a list of error strings; empty list means valid.
    """
    errors: list[str] = []
    if not isinstance(scene, dict):
        return ["scene must be a JSON object"]

    required_top = [
        "schema_version",
        "name",
        "crs",
        "origin",
        "bounds",
        "defaults",
        "buildings",
        "roads",
        "water",
        "green",
    ]
    for key in required_top:
        if key not in scene:
            errors.append(f"missing required top-level field: {key}")

    if scene.get("schema_version") not in ("0.1", "0.2", "0.3", "0.4"):
        errors.append(f"unsupported schema_version: {scene.get('schema_version')!r}")

    crs = scene.get("crs")
    if isinstance(crs, dict):
        if crs.get("local") != "ENU" or crs.get("up_axis") != "z" or crs.get("unit") != "meter":
            errors.append(f"crs must be local=ENU, up_axis=z, unit=meter; got {crs!r}")
    else:
        errors.append("crs must be an object")

    origin = scene.get("origin")
    if isinstance(origin, dict):
        for k in ("lon", "lat"):
            if not isinstance(origin.get(k), (int, float)):
                errors.append(f"origin.{k} must be numeric")
    else:
        errors.append("origin must be an object")

    bounds = scene.get("bounds")
    if isinstance(bounds, dict):
        for k in ("min_x", "min_y", "max_x", "max_y"):
            if not isinstance(bounds.get(k), (int, float)):
                errors.append(f"bounds.{k} must be numeric")
    else:
        errors.append("bounds must be an object")

    defaults = scene.get("defaults")
    if not isinstance(defaults, dict):
        errors.append("defaults must be an object")

    seen_ids: set[str] = set()

    for cat in ("buildings", "water", "green"):
        items = scene.get(cat)
        if not isinstance(items, list):
            errors.append(f"{cat} must be a list")
            continue
        for i, item in enumerate(items):
            prefix = f"{cat}[{i}]"
            if not isinstance(item, dict):
                errors.append(f"{prefix}: must be an object")
                continue
            fid = item.get("id")
            if not isinstance(fid, str) or not fid:
                errors.append(f"{prefix}: missing non-empty string id")
            elif fid in seen_ids:
                errors.append(f"{prefix}: duplicate id {fid!r}")
            else:
                seen_ids.add(fid)
            _validate_ring(item.get("polygon"), f"{prefix}.polygon", errors)
            holes = item.get("holes")
            if holes is not None:
                if not isinstance(holes, list):
                    errors.append(f"{prefix}.holes must be a list")
                else:
                    for h_idx, hole in enumerate(holes):
                        _validate_ring(hole, f"{prefix}.holes[{h_idx}]", errors)
            if cat == "buildings":
                h = item.get("height")
                if h is not None and (not isinstance(h, (int, float)) or h <= 0):
                    errors.append(f"{prefix}.height must be > 0 or null")
                lv = item.get("levels")
                if lv is not None and (not isinstance(lv, (int, float)) or lv <= 0):
                    errors.append(f"{prefix}.levels must be > 0 or null")

    roads = scene.get("roads")
    if not isinstance(roads, list):
        errors.append("roads must be a list")
    else:
        for i, item in enumerate(roads):
            prefix = f"roads[{i}]"
            if not isinstance(item, dict):
                errors.append(f"{prefix}: must be an object")
                continue
            fid = item.get("id")
            if not isinstance(fid, str) or not fid:
                errors.append(f"{prefix}: missing non-empty string id")
            elif fid in seen_ids:
                errors.append(f"{prefix}: duplicate id {fid!r}")
            else:
                seen_ids.add(fid)
            line = item.get("line")
            if not isinstance(line, list) or len(line) < 2:
                errors.append(f"{prefix}.line: must be a list of at least 2 [x, y] points")
            else:
                for idx, pt in enumerate(line):
                    if not _is_point_2d(pt):
                        errors.append(f"{prefix}.line[{idx}]: invalid 2D coordinate {pt!r}")
                        break
            if not isinstance(item.get("type"), str) or not item["type"]:
                errors.append(f"{prefix}.type: must be a non-empty string")
            w = item.get("width")
            if w is not None and (not isinstance(w, (int, float)) or w <= 0):
                errors.append(f"{prefix}.width: must be > 0 or null")

    return errors
