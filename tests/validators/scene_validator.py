"""Offline validator for campus_scene.json (docs/03-data-contracts.md v0.1 & v0.2)
and data/processed/active_scene.json."""

from __future__ import annotations

import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any


REQUIRED_TOP_KEYS = (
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
)

SUPPORTED_SCHEMA_VERSIONS = ("0.1", "0.2", "0.3", "0.4")

VALID_LANDMARK_CATEGORIES = {
    "library",
    "teaching",
    "landmark",
    "canteen",
    "dorm",
    "gym",
    "gate",
    "lake",
    "transit",
    "other",
}


@dataclass
class ValidationReport:
    ok: bool = True
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    metrics: dict[str, Any] = field(default_factory=dict)

    def add_error(self, msg: str) -> None:
        self.errors.append(msg)
        self.ok = False

    def add_warning(self, msg: str) -> None:
        self.warnings.append(msg)

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.ok,
            "error_count": len(self.errors),
            "warning_count": len(self.warnings),
            "errors": self.errors,
            "warnings": self.warnings,
            "metrics": self.metrics,
        }


def _strip_closing_point(ring: list[list[float]]) -> list[tuple[float, float]]:
    pts = [(float(p[0]), float(p[1])) for p in ring]
    if len(pts) >= 2 and math.isclose(pts[0][0], pts[-1][0], abs_tol=1e-9) and math.isclose(pts[0][1], pts[-1][1], abs_tol=1e-9):
        pts = pts[:-1]
    return pts


def _polygon_signed_area(pts: list[tuple[float, float]]) -> float:
    n = len(pts)
    if n < 3:
        return 0.0
    area2 = 0.0
    for i in range(n):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % n]
        area2 += x1 * y2 - x2 * y1
    return 0.5 * area2


def _orient(a: tuple[float, float], b: tuple[float, float], c: tuple[float, float]) -> float:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _segments_properly_intersect(
    a1: tuple[float, float],
    a2: tuple[float, float],
    b1: tuple[float, float],
    b2: tuple[float, float],
    eps: float = 1e-9,
) -> bool:
    o1 = _orient(a1, a2, b1)
    o2 = _orient(a1, a2, b2)
    o3 = _orient(b1, b2, a1)
    o4 = _orient(b1, b2, a2)
    return (o1 * o2 < -eps) and (o3 * o4 < -eps)


def _polygon_self_intersects(pts: list[tuple[float, float]]) -> bool:
    n = len(pts)
    if n < 4:
        return False
    edges = [(pts[i], pts[(i + 1) % n]) for i in range(n)]
    for i in range(n):
        for j in range(i + 2, n):
            if i == 0 and j == n - 1:
                continue
            if _segments_properly_intersect(edges[i][0], edges[i][1], edges[j][0], edges[j][1]):
                return True
    return False


def _point_in_polygon(pt: tuple[float, float], poly: list[tuple[float, float]]) -> bool:
    x, y = pt
    inside = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if ((y1 > y) != (y2 > y)) and (x < (x2 - x1) * (y - y1) / (y2 - y1 + 1e-18) + x1):
            inside = not inside
    return inside


def _bbox_of_pts(pts: list[tuple[float, float]]) -> tuple[float, float, float, float]:
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return min(xs), min(ys), max(xs), max(ys)


def _bboxes_overlap(a: tuple[float, float, float, float], b: tuple[float, float, float, float], tol: float = 1e-3) -> bool:
    return not (a[2] <= b[0] + tol or b[2] <= a[0] + tol or a[3] <= b[1] + tol or b[3] <= a[1] + tol)


def _polygons_overlap(poly_a: list[tuple[float, float]], poly_b: list[tuple[float, float]]) -> bool:
    na, nb = len(poly_a), len(poly_b)
    for i in range(na):
        a1, a2 = poly_a[i], poly_a[(i + 1) % na]
        for j in range(nb):
            b1, b2 = poly_b[j], poly_b[(j + 1) % nb]
            if _segments_properly_intersect(a1, a2, b1, b2):
                return True
    cx_a = sum(p[0] for p in poly_a) / na
    cy_a = sum(p[1] for p in poly_a) / na
    if _point_in_polygon((cx_a, cy_a), poly_b):
        return True
    cx_b = sum(p[0] for p in poly_b) / nb
    cy_b = sum(p[1] for p in poly_b) / nb
    if _point_in_polygon((cx_b, cy_b), poly_a):
        return True
    for p in poly_a:
        if _point_in_polygon(p, poly_b):
            return True
    for p in poly_b:
        if _point_in_polygon(p, poly_a):
            return True
    return False



def _point_distance_to_polygon(x: float, y: float, poly: list[tuple[float, float]]) -> float:
    """Planar distance from a point to a polygon outline. Inside counts as 0."""
    if len(poly) < 3:
        return math.inf
    if _point_in_polygon((x, y), poly):
        return 0.0
    best = math.inf
    n = len(poly)
    for i in range(n):
        ax, ay = poly[i]
        bx, by = poly[(i + 1) % n]
        dx, dy = bx - ax, by - ay
        length2 = dx * dx + dy * dy
        t = 0.0 if length2 == 0 else max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / length2))
        best = min(best, math.hypot(x - (ax + t * dx), y - (ay + t * dy)))
    return best


def _convex_hull(points: list[tuple[float, float]]) -> list[tuple[float, float]]:
    pts = sorted(set((float(p[0]), float(p[1])) for p in points))
    if len(pts) <= 2:
        return pts

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: list[tuple[float, float]] = []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper: list[tuple[float, float]] = []
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def _point_distance_to_bbox(x: float, y: float, bb: tuple[float, float, float, float]) -> float:
    dx = max(bb[0] - x, 0.0, x - bb[2])
    dy = max(bb[1] - y, 0.0, y - bb[3])
    return math.hypot(dx, dy)


def validate_scene_dict(
    scene: dict[str, Any],
    bounds_tolerance_m: float = 5.0,
    landmark_building_max_drift_m: float = 15.0,
) -> ValidationReport:
    report = ValidationReport()

    if not isinstance(scene, dict):
        report.add_error("Root JSON must be an object.")
        return report

    for key in REQUIRED_TOP_KEYS:
        if key not in scene:
            report.add_error(f"Missing required top-level key: '{key}'.")

    if not report.ok:
        return report

    sv = scene.get("schema_version")
    if sv not in SUPPORTED_SCHEMA_VERSIONS:
        report.add_warning(f"Unexpected schema_version: {sv!r} (supported: {SUPPORTED_SCHEMA_VERSIONS}).")

    crs = scene["crs"]
    if crs.get("input") != "EPSG:4326":
        report.add_error(f"crs.input must be 'EPSG:4326', got {crs.get('input')!r}.")
    if crs.get("local") != "ENU":
        report.add_error(f"crs.local must be 'ENU', got {crs.get('local')!r}.")
    if crs.get("up_axis") != "z":
        report.add_error(f"crs.up_axis must be 'z', got {crs.get('up_axis')!r}.")
    if crs.get("unit") != "meter":
        report.add_error(f"crs.unit must be 'meter', got {crs.get('unit')!r}.")

    origin = scene["origin"]
    lon, lat = origin.get("lon"), origin.get("lat")
    if not isinstance(lon, (int, float)) or not (-180.0 <= lon <= 180.0):
        report.add_error(f"Invalid origin.lon: {lon!r}.")
    if not isinstance(lat, (int, float)) or not (-90.0 <= lat <= 90.0):
        report.add_error(f"Invalid origin.lat: {lat!r}.")

    bounds = scene["bounds"]
    for bk in ("min_x", "min_y", "max_x", "max_y"):
        if bk not in bounds or not isinstance(bounds[bk], (int, float)):
            report.add_error(f"Invalid or missing bounds.{bk}.")
    if report.ok:
        span_x = bounds["max_x"] - bounds["min_x"]
        span_y = bounds["max_y"] - bounds["min_y"]
        if span_x <= 0 or span_y <= 0:
            report.add_error(f"Non-positive bounds span: ({span_x}, {span_y}).")
        elif span_x < 1.0 or span_y < 1.0:
            report.add_error(
                f"Bounds span ({span_x:.4f}m x {span_y:.4f}m) looks like degrees instead of ENU meters."
            )
        elif span_x > 50000.0 or span_y > 50000.0:
            report.add_warning(f"Bounds span ({span_x:.1f}m x {span_y:.1f}m) exceeds typical campus scale.")

    seen_ids: set[str] = set()
    building_polys: list[tuple[str, list[tuple[float, float]], tuple[float, float, float, float]]] = []
    building_bbox_by_id: dict[str, tuple[float, float, float, float]] = {}
    building_outline_by_id: dict[str, list[tuple[float, float]]] = {}
    out_of_bounds_count = 0

    def _check_points_in_bounds(fid: str, pts: list[tuple[float, float]]) -> None:
        nonlocal out_of_bounds_count
        if not all(bk in bounds for bk in ("min_x", "min_y", "max_x", "max_y")):
            return
        for x, y in pts:
            if not (math.isfinite(x) and math.isfinite(y)):
                report.add_error(f"Feature '{fid}' contains non-finite coordinate ({x}, {y}).")
                return
            if (
                x < bounds["min_x"] - bounds_tolerance_m
                or x > bounds["max_x"] + bounds_tolerance_m
                or y < bounds["min_y"] - bounds_tolerance_m
                or y > bounds["max_y"] + bounds_tolerance_m
            ):
                out_of_bounds_count += 1
                report.add_error(
                    f"Feature '{fid}' coordinate ({x:.2f}, {y:.2f}) is outside scene bounds "
                    f"[{bounds['min_x']}, {bounds['max_x']}] x [{bounds['min_y']}, {bounds['max_y']}]."
                )
                return

    # Validate buildings
    for idx, b in enumerate(scene["buildings"]):
        fid = b.get("id")
        if not isinstance(fid, str) or not fid:
            report.add_error(f"buildings[{idx}] missing valid string 'id'.")
            continue
        if fid in seen_ids:
            report.add_error(f"Duplicate feature id: '{fid}'.")
        seen_ids.add(fid)

        ring = b.get("polygon")
        if not isinstance(ring, list) or len(ring) < 3:
            report.add_error(f"Building '{fid}' polygon must have at least 3 vertices.")
            continue
        pts = _strip_closing_point(ring)
        if len(pts) < 3:
            report.add_error(f"Building '{fid}' has fewer than 3 unique vertices.")
            continue
        area = abs(_polygon_signed_area(pts))
        if area < 1e-2:
            report.add_error(f"Building '{fid}' has degenerate footprint area ({area:.6f} m^2).")
        if _polygon_self_intersects(pts):
            report.add_error(f"Building '{fid}' footprint polygon is self-intersecting.")
        _check_points_in_bounds(fid, pts)

        height = b.get("height")
        levels = b.get("levels")
        min_height = b.get("min_height", 0.0)
        if height is not None and (not isinstance(height, (int, float)) or height <= 0):
            report.add_error(f"Building '{fid}' has invalid height: {height!r}.")
        if levels is not None and (not isinstance(levels, int) or levels <= 0):
            report.add_error(f"Building '{fid}' has invalid levels: {levels!r}.")
        if min_height is not None and (not isinstance(min_height, (int, float)) or min_height < 0):
            report.add_error(f"Building '{fid}' has invalid min_height: {min_height!r}.")

        bb = _bbox_of_pts(pts)
        building_polys.append((fid, pts, bb))
        building_bbox_by_id[fid] = bb
        outline = list(pts)
        style = b.get("style") if isinstance(b.get("style"), dict) else {}
        pair = style.get("pair_polygon") if isinstance(style, dict) else None
        if isinstance(pair, list) and len(pair) >= 3:
            pair_pts = []
            for q in pair:
                if isinstance(q, (list, tuple)) and len(q) >= 2:
                    pair_pts.append((float(q[0]), float(q[1])))
            if len(pair_pts) >= 3:
                # Paired gatehouses: distance is to the convex hull of both wings.
                outline = _convex_hull(list(pts) + pair_pts)
        building_outline_by_id[fid] = outline

    # Building 2D overlaps
    overlap_pairs: list[tuple[str, str]] = []
    for i in range(len(building_polys)):
        id_a, poly_a, bb_a = building_polys[i]
        for j in range(i + 1, len(building_polys)):
            id_b, poly_b, bb_b = building_polys[j]
            if _bboxes_overlap(bb_a, bb_b) and _polygons_overlap(poly_a, poly_b):
                overlap_pairs.append((id_a, id_b))
                report.add_error(f"Building footprint overlap detected between '{id_a}' and '{id_b}'.")

    # Validate roads
    for idx, r in enumerate(scene["roads"]):
        fid = r.get("id")
        if not isinstance(fid, str) or not fid:
            report.add_error(f"roads[{idx}] missing valid string 'id'.")
            continue
        if fid in seen_ids:
            report.add_error(f"Duplicate feature id: '{fid}'.")
        seen_ids.add(fid)
        line = r.get("line")
        if not isinstance(line, list) or len(line) < 2:
            report.add_error(f"Road '{fid}' line must have at least 2 points.")
            continue
        pts = [(float(p[0]), float(p[1])) for p in line]
        _check_points_in_bounds(fid, pts)
        if not isinstance(r.get("type"), str) or not r["type"]:
            report.add_error(f"Road '{fid}' missing string 'type'.")
        width = r.get("width")
        if width is not None and (not isinstance(width, (int, float)) or width <= 0):
            report.add_error(f"Road '{fid}' has invalid width: {width!r}.")

    # Validate water & green
    for cat in ("water", "green"):
        for idx, feat in enumerate(scene[cat]):
            fid = feat.get("id")
            if not isinstance(fid, str) or not fid:
                report.add_error(f"{cat}[{idx}] missing valid string 'id'.")
                continue
            if fid in seen_ids:
                report.add_error(f"Duplicate feature id: '{fid}'.")
            seen_ids.add(fid)
            ring = feat.get("polygon")
            if not isinstance(ring, list) or len(ring) < 3:
                report.add_error(f"{cat} '{fid}' polygon must have at least 3 vertices.")
                continue
            pts = _strip_closing_point(ring)
            if len(pts) < 3 or abs(_polygon_signed_area(pts)) < 1e-2:
                report.add_error(f"{cat} '{fid}' has degenerate polygon.")
                continue
            if _polygon_self_intersects(pts):
                report.add_error(f"{cat} '{fid}' polygon is self-intersecting.")
            _check_points_in_bounds(fid, pts)

    # v0.2: campus_boundary
    boundary = scene.get("campus_boundary")
    gate_count = 0
    boundary_area_m2 = None
    if boundary is not None:
        if not isinstance(boundary, dict):
            report.add_error("campus_boundary must be an object or null.")
        else:
            b_ring = boundary.get("polygon")
            if not isinstance(b_ring, list) or len(b_ring) < 3:
                report.add_error("campus_boundary.polygon must have at least 3 vertices.")
            else:
                b_pts = _strip_closing_point(b_ring)
                boundary_area_m2 = round(abs(_polygon_signed_area(b_pts)), 2)
                if len(b_pts) < 3 or boundary_area_m2 < 100.0:
                    report.add_error(f"campus_boundary.polygon area ({boundary_area_m2} m^2) is too small.")
                if _polygon_self_intersects(b_pts):
                    report.add_error("campus_boundary.polygon is self-intersecting.")
                _check_points_in_bounds("campus_boundary", b_pts)

            gates = boundary.get("gates") or []
            if not isinstance(gates, list):
                report.add_error("campus_boundary.gates must be an array.")
            else:
                gate_count = len(gates)
                for g_idx, g in enumerate(gates):
                    gid = g.get("id")
                    if not isinstance(gid, str) or not gid:
                        report.add_error(f"campus_boundary.gates[{g_idx}] missing valid 'id'.")
                        continue
                    if gid in seen_ids:
                        report.add_error(f"Duplicate id in campus_boundary.gates: '{gid}'.")
                    seen_ids.add(gid)
                    pos = g.get("position")
                    if not isinstance(pos, list) or len(pos) != 3 or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in pos):
                        report.add_error(f"Gate '{gid}' position must be finite [x, y, z].")
                    else:
                        _check_points_in_bounds(gid, [(float(pos[0]), float(pos[1]))])

    # v0.2: landmarks
    landmarks = scene.get("landmarks")
    landmark_count = 0
    linked_landmarks = 0
    transit_landmarks = 0
    if landmarks is not None:
        if not isinstance(landmarks, list):
            report.add_error("landmarks must be an array.")
        else:
            landmark_count = len(landmarks)
            for lm_idx, lm in enumerate(landmarks):
                lid = lm.get("id")
                if not isinstance(lid, str) or not lid:
                    report.add_error(f"landmarks[{lm_idx}] missing valid string 'id'.")
                    continue
                if lid in seen_ids:
                    report.add_error(f"Duplicate landmark id: '{lid}'.")
                seen_ids.add(lid)

                if not isinstance(lm.get("name"), str) or not lm["name"].strip():
                    report.add_error(f"Landmark '{lid}' missing non-empty string 'name'.")
                cat = lm.get("category")
                if cat not in VALID_LANDMARK_CATEGORIES:
                    report.add_error(f"Landmark '{lid}' invalid category: {cat!r}.")
                elif cat == "transit":
                    transit_landmarks += 1

                meta = lm.get("meta")
                if meta is not None:
                    if not isinstance(meta, dict):
                        report.add_error(f"Landmark '{lid}' meta must be an object or null.")
                    else:
                        for mk in ("line", "color"):
                            if mk in meta and meta[mk] is not None and (not isinstance(meta[mk], str) or not meta[mk].strip()):
                                report.add_error(f"Landmark '{lid}' meta.{mk} must be a non-empty string.")

                prio = lm.get("priority", 1)
                if prio not in (1, 2):
                    report.add_error(f"Landmark '{lid}' priority must be 1 or 2, got {prio!r}.")

                pos = lm.get("position")
                if not isinstance(pos, list) or len(pos) != 3 or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in pos):
                    report.add_error(f"Landmark '{lid}' position must be finite [x, y, z].")
                    continue
                lx, ly, lz = float(pos[0]), float(pos[1]), float(pos[2])
                if lz < -1.0:
                    report.add_error(f"Landmark '{lid}' has negative Z elevation ({lz:.2f}m).")
                _check_points_in_bounds(lid, [(lx, ly)])

                bid = lm.get("building_id")
                if bid is not None:
                    if bid not in building_bbox_by_id:
                        report.add_error(f"Landmark '{lid}' references missing building_id '{bid}'.")
                    else:
                        linked_landmarks += 1
                        outline = building_outline_by_id.get(bid)
                        if outline:
                            drift = _point_distance_to_polygon(lx, ly, outline)
                        else:
                            drift = _point_distance_to_bbox(lx, ly, building_bbox_by_id[bid])
                        if drift > landmark_building_max_drift_m:
                            report.add_error(
                                f"Landmark '{lid}' ({lm.get('name')}) is {drift:.1f}m away from linked building '{bid}' "
                                f"(limit {landmark_building_max_drift_m}m)."
                            )

    report.metrics = {
        "schema_version": sv,
        "building_count": len(scene["buildings"]),
        "road_count": len(scene["roads"]),
        "water_count": len(scene["water"]),
        "green_count": len(scene["green"]),
        "building_overlap_pairs": len(overlap_pairs),
        "out_of_bounds_features": out_of_bounds_count,
        "has_campus_boundary": boundary is not None,
        "campus_boundary_area_m2": boundary_area_m2,
        "gate_count": gate_count,
        "landmark_count": landmark_count,
        "linked_landmark_count": linked_landmarks,
        "transit_landmark_count": transit_landmarks,
    }
    return report


def validate_scene_file(path: str | Path) -> ValidationReport:
    p = Path(path)
    if not p.exists():
        r = ValidationReport()
        r.add_error(f"Scene file not found: {p}")
        return r
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except Exception as exc:
        r = ValidationReport()
        r.add_error(f"Failed to parse JSON {p}: {exc}")
        return r
    return validate_scene_dict(data)


def validate_active_scene_pointer(processed_dir: str | Path) -> ValidationReport:
    """Validate data/processed/active_scene.json per docs/03-data-contracts.md v0.2."""
    report = ValidationReport()
    pdir = Path(processed_dir)
    ptr_file = pdir / "active_scene.json"
    if not ptr_file.exists():
        report.add_error(f"active_scene.json not found in {pdir}")
        return report
    try:
        ptr = json.loads(ptr_file.read_text(encoding="utf-8"))
    except Exception as exc:
        report.add_error(f"Failed to parse {ptr_file}: {exc}")
        return report

    for k in ("scene_id", "scene_json", "glb"):
        if not isinstance(ptr.get(k), str) or not ptr[k].strip():
            report.add_error(f"active_scene.json missing valid string '{k}'.")
    if not report.ok:
        return report

    scene_p = pdir / ptr["scene_json"]
    glb_p = pdir / ptr["glb"]
    if not scene_p.exists():
        report.add_error(f"active_scene.json points to missing scene_json: {scene_p}")
    if not glb_p.exists():
        report.add_error(f"active_scene.json points to missing glb: {glb_p}")

    report.metrics = {
        "scene_id": ptr["scene_id"],
        "scene_json": str(scene_p),
        "glb": str(glb_p),
    }
    return report
