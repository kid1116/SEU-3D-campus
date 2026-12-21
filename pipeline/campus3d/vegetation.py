"""Deterministic 3D campus vegetation placement generator for the explore branch.

Reads data/processed/campus_scene.json and writes data/processed/vegetation.json:
  - roadside: main campus road avenues (street_tree + sparse roadside shrub)
  - lakeside: Jiulong Lake (九龙湖), Yueyawan (月牙湾) & pond shorelines (broadleaf_tree + shrub)
  - building_perimeter: landscaped shrubs & accent trees around campus buildings
  - forest / wood / scrub: woodland canopy and shrubland fill
  - strictly preserves central great lawn (osm:way/171397239), pitch/track sports fields,
    and zero overlap vs buildings, roads, and water bodies.
"""

from __future__ import annotations

import json
import math
import random
from pathlib import Path
from typing import Any

from shapely.geometry import LineString, MultiPolygon, Point, Polygon
from shapely.strtree import STRtree
from shapely.validation import make_valid


DEFAULT_ROAD_WIDTHS: dict[str, float] = {
    "motorway": 14.0,
    "primary": 12.0,
    "primary_link": 9.0,
    "secondary": 10.0,
    "tertiary": 8.5,
    "unclassified": 7.0,
    "residential": 6.5,
    "living_street": 5.5,
    "service": 5.0,
    "cycleway": 3.2,
    "footway": 2.4,
    "path": 2.0,
    "steps": 2.4,
}

ROADSIDE_TYPES = {"primary", "secondary", "tertiary", "unclassified", "residential"}

SPECIES_PALETTE: dict[str, list[str]] = {
    "broadleaf_tree": ["#3d6e3a", "#457840", "#356335", "#4c8044", "#4f7a3e", "#5b853e", "#3b7242"],
    "street_tree": ["#4e7c3b", "#588740", "#477537", "#628f44", "#6a8f3b", "#52813d"],
    "shrub": ["#3a6b35", "#467a3e", "#325f30", "#4f8242", "#3e7039", "#558644"],
}

LAKESIDE_PALETTE = ["#477d42", "#518a47", "#3f743c", "#5e9248", "#4a823f"]


def _safe_poly(coords: list[list[float]], holes: list[list[list[float]]] | None = None) -> Polygon | None:
    if not coords or len(coords) < 3:
        return None
    p = Polygon(coords, holes or [])
    if not p.is_valid:
        p = make_valid(p)
    if p.is_empty:
        return None
    if isinstance(p, Polygon):
        return p
    if isinstance(p, MultiPolygon):
        polys = [g for g in p.geoms if isinstance(g, Polygon) and g.area > 1e-3]
        return max(polys, key=lambda g: g.area) if polys else None
    polys = [g for g in getattr(p, "geoms", []) if isinstance(g, Polygon) and g.area > 1e-3]
    return max(polys, key=lambda g: g.area) if polys else None


def _green_kind(item: dict[str, Any]) -> str:
    tags = item.get("tags") or {}
    return str(tags.get("landuse") or tags.get("natural") or tags.get("leisure") or item.get("kind") or "unknown")


def _road_width(road: dict[str, Any]) -> float:
    w = road.get("width")
    if w is not None:
        try:
            wf = float(w)
            if wf > 0.5:
                return wf
        except (TypeError, ValueError):
            pass
    rtype = str(road.get("type") or (road.get("tags") or {}).get("highway") or "unclassified")
    return DEFAULT_ROAD_WIDTHS.get(rtype, 5.0)


def _is_central_lawn(item: dict[str, Any]) -> bool:
    gid = str(item.get("id") or "")
    name = str(item.get("name") or "")
    return gid == "osm:way/171397239" or ("大草坪" in name)


class _SpatialGrid:
    """Fast 2D hash grid for enforcing minimum spacing between instances."""

    def __init__(self, cell_size: float = 6.0) -> None:
        self.cell = cell_size
        self.buckets: dict[tuple[int, int], list[tuple[float, float, float]]] = {}

    def _key(self, x: float, y: float) -> tuple[int, int]:
        return (int(math.floor(x / self.cell)), int(math.floor(y / self.cell)))

    def can_place(self, x: float, y: float, min_dist: float) -> bool:
        r = int(math.ceil(min_dist / self.cell))
        kx, ky = self._key(x, y)
        for dx in range(-r, r + 1):
            for dy in range(-r, r + 1):
                for ox, oy, o_rad in self.buckets.get((kx + dx, ky + dy), ()):
                    req = max(min_dist, o_rad)
                    if (x - ox) ** 2 + (y - oy) ** 2 < req * req:
                        return False
        return True

    def add(self, x: float, y: float, min_dist: float) -> None:
        self.buckets.setdefault(self._key(x, y), []).append((x, y, min_dist))


def _jittered_grid_points(poly: Polygon | MultiPolygon, spacing: float, rng: random.Random) -> list[tuple[float, float]]:
    minx, miny, maxx, maxy = poly.bounds
    pts: list[tuple[float, float]] = []
    dy = spacing * 0.8660254
    row = 0
    y = miny + spacing * 0.4
    while y <= maxy - spacing * 0.2:
        x_off = (spacing * 0.5) if (row % 2 == 1) else 0.0
        x = minx + spacing * 0.4 + x_off
        while x <= maxx - spacing * 0.2:
            jx = x + rng.uniform(-0.30 * spacing, 0.30 * spacing)
            jy = y + rng.uniform(-0.30 * spacing, 0.30 * spacing)
            if poly.contains(Point(jx, jy)):
                pts.append((jx, jy))
            x += spacing
        y += dy
        row += 1
    return pts


def _sample_ring_points(
    ring_poly: Polygon | MultiPolygon,
    step: float,
    rng: random.Random,
    jitter: float = 0.6,
) -> list[tuple[float, float]]:
    """Sample points along the exterior boundary of a buffered ring polygon."""
    polys = [ring_poly] if isinstance(ring_poly, Polygon) else [
        g for g in getattr(ring_poly, "geoms", []) if isinstance(g, Polygon)
    ]
    pts: list[tuple[float, float]] = []
    for p in polys:
        ext = p.exterior
        length = ext.length
        if length < step * 0.8:
            continue
        d = rng.uniform(0.0, step * 0.6)
        while d < length:
            pt = ext.interpolate(d)
            pts.append((pt.x + rng.uniform(-jitter, jitter), pt.y + rng.uniform(-jitter, jitter)))
            d += step * rng.uniform(0.85, 1.15)
    return pts


def generate_vegetation(
    scene: dict[str, Any],
    seed: int = 20261221,
) -> dict[str, Any]:
    """Generate deterministic campus vegetation manifest for explore mode."""
    rng = random.Random(seed)

    cb_raw = scene.get("campus_boundary")
    cb_pts = cb_raw.get("polygon") if isinstance(cb_raw, dict) else cb_raw
    campus_poly = _safe_poly(cb_pts)
    if campus_poly is None:
        raise ValueError("campus_boundary polygon is missing or invalid")
    campus_inner = campus_poly.buffer(-2.0)

    # Hard clearance exclusion polygons
    bldg_tree_excl: list[Polygon] = []
    bldg_shrub_excl: list[Polygon] = []
    bldg_polys: list[tuple[str, Polygon]] = []
    for b in scene.get("buildings", []):
        p = _safe_poly(b.get("polygon") or [], b.get("holes"))
        if p is not None:
            bldg_polys.append((str(b.get("id") or ""), p))
            bldg_tree_excl.append(p.buffer(2.8))
            bldg_shrub_excl.append(p.buffer(1.4))

    road_tree_excl: list[Polygon] = []
    road_shrub_excl: list[Polygon] = []
    for r in scene.get("roads", []):
        pts = r.get("line") or []
        if len(pts) < 2:
            continue
        ln = LineString(pts)
        hw = _road_width(r) * 0.5
        road_tree_excl.append(ln.buffer(hw + 1.2, cap_style=1))
        road_shrub_excl.append(ln.buffer(hw + 1.1, cap_style=1))

    water_tree_excl: list[Polygon] = []
    water_shrub_excl: list[Polygon] = []
    water_polys: list[tuple[str, str, Polygon]] = []
    for w in scene.get("water", []):
        p = _safe_poly(w.get("polygon") or [], w.get("holes"))
        if p is not None:
            water_polys.append((str(w.get("id") or ""), str(w.get("name") or ""), p))
            water_tree_excl.append(p.buffer(2.0))
            water_shrub_excl.append(p.buffer(1.6))

    open_space_excl: list[Polygon] = []
    for g in scene.get("green", []):
        kind = _green_kind(g)
        if _is_central_lawn(g) or kind in ("pitch", "track"):
            p = _safe_poly(g.get("polygon") or [], g.get("holes"))
            if p is not None:
                open_space_excl.append(p.buffer(1.5))

    # Keep Li Wenzheng Library south entrance plaza sightline unobstructed
    library_plaza_excl = Polygon([(-175.0, 15.0), (-112.0, 15.0), (-112.0, 48.0), (-175.0, 48.0)])
    open_space_excl.append(library_plaza_excl)

    tree_excl_geoms = bldg_tree_excl + road_tree_excl + water_tree_excl + open_space_excl
    shrub_excl_geoms = bldg_shrub_excl + road_shrub_excl + water_shrub_excl + open_space_excl
    tree_excl_idx = STRtree(tree_excl_geoms)
    shrub_excl_idx = STRtree(shrub_excl_geoms)

    def _is_clear(x: float, y: float, is_tree: bool) -> bool:
        pt = Point(x, y)
        if not campus_inner.contains(pt):
            return False
        idx = tree_excl_idx if is_tree else shrub_excl_idx
        geoms = tree_excl_geoms if is_tree else shrub_excl_geoms
        for hit in idx.query(pt):
            if geoms[int(hit)].contains(pt):
                return False
        return True

    tree_grid = _SpatialGrid(cell_size=6.0)
    shrub_grid = _SpatialGrid(cell_size=3.0)
    instances: list[dict[str, Any]] = []

    def _add(
        x: float,
        y: float,
        species: str,
        source: str,
        source_id: str,
        height: float,
        crown_scale: float,
        palette: list[str] | None = None,
    ) -> None:
        idx = len(instances) + 1
        instances.append(
            {
                "id": f"veg:{idx:05d}",
                "species": species,
                "source": source,
                "source_id": source_id,
                "position": [round(x, 2), round(y, 2), 0.0],
                "rotation_z": round(rng.uniform(0.0, math.tau), 3),
                "height": round(height, 2),
                "crown_scale": round(crown_scale, 2),
                "color_tint": rng.choice(palette or SPECIES_PALETTE[species]),
            }
        )

    # 1. Roadside street trees along main campus roads (+ sparse roadside shrubs)
    for r in scene.get("roads", []):
        rtype = str(r.get("type") or (r.get("tags") or {}).get("highway") or "")
        tags = r.get("tags") or {}
        if tags.get("bridge") == "yes" or tags.get("tunnel") in ("yes", "building_passage"):
            continue
        if rtype not in ROADSIDE_TYPES:
            continue
        pts = r.get("line") or []
        if len(pts) < 2:
            continue
        clipped = LineString(pts).intersection(campus_inner)
        if clipped.is_empty:
            continue
        lines = [clipped] if isinstance(clipped, LineString) else [
            g for g in getattr(clipped, "geoms", []) if isinstance(g, LineString)
        ]
        hw = _road_width(r) * 0.5
        lateral = hw + 2.2
        step = 15.0
        rid = str(r.get("id") or "")

        for seg in lines:
            if seg.length < 20.0:
                continue
            d = step * 0.5
            while d <= seg.length - step * 0.35:
                p0 = seg.interpolate(max(0.0, d - 0.5))
                p1 = seg.interpolate(min(seg.length, d + 0.5))
                tx, ty = p1.x - p0.x, p1.y - p0.y
                tlen = math.hypot(tx, ty)
                if tlen > 1e-4:
                    nx, ny = -ty / tlen, tx / tlen
                    mid = seg.interpolate(d)
                    for side in (-1.0, 1.0):
                        px = mid.x + side * lateral * nx + rng.uniform(-0.3, 0.3)
                        py = mid.y + side * lateral * ny + rng.uniform(-0.3, 0.3)
                        if _is_clear(px, py, is_tree=True) and tree_grid.can_place(px, py, 5.5):
                            tree_grid.add(px, py, 5.5)
                            _add(
                                px,
                                py,
                                species="street_tree",
                                source="roadside",
                                source_id=rid,
                                height=rng.uniform(6.5, 9.5),
                                crown_scale=rng.uniform(0.88, 1.18),
                            )
                        # Occasional low shrub strip beside street trees
                        if rng.random() < 0.22:
                            sx = mid.x + side * (hw + 1.55) * nx + rng.uniform(-1.8, 1.8)
                            sy = mid.y + side * (hw + 1.55) * ny + rng.uniform(-1.8, 1.8)
                            if _is_clear(sx, sy, is_tree=False) and shrub_grid.can_place(sx, sy, 2.6):
                                shrub_grid.add(sx, sy, 2.6)
                                _add(
                                    sx,
                                    sy,
                                    species="shrub",
                                    source="roadside",
                                    source_id=rid,
                                    height=rng.uniform(1.0, 1.7),
                                    crown_scale=rng.uniform(0.85, 1.12),
                                )
                d += step

    # 2. Jiulong Lake (九龙湖), Yueyawan (月牙湾) & pond waterfront planting
    for wid, wname, wpoly in water_polys:
        is_major_lake = ("九龙湖" in wname) or (wpoly.area > 3000.0)
        tree_ring = wpoly.buffer(4.2 if is_major_lake else 3.2)
        shrub_ring = wpoly.buffer(2.3)

        for px, py in _sample_ring_points(tree_ring, step=14.0 if is_major_lake else 16.0, rng=rng, jitter=1.1):
            if _is_clear(px, py, is_tree=True) and tree_grid.can_place(px, py, 5.5):
                tree_grid.add(px, py, 5.5)
                _add(
                    px,
                    py,
                    species="lakeside_tree",
                    source="lakeside",
                    source_id=wid,
                    height=rng.uniform(6.2, 10.8),
                    crown_scale=rng.uniform(0.92, 1.20),
                    palette=LAKESIDE_PALETTE,
                )

        for px, py in _sample_ring_points(shrub_ring, step=9.5 if is_major_lake else 11.0, rng=rng, jitter=0.5):
            if _is_clear(px, py, is_tree=False) and shrub_grid.can_place(px, py, 2.6):
                shrub_grid.add(px, py, 2.6)
                _add(
                    px,
                    py,
                    species="shrub",
                    source="lakeside",
                    source_id=wid,
                    height=rng.uniform(1.0, 2.0),
                    crown_scale=rng.uniform(0.88, 1.18),
                )

    # 3. Building perimeter landscaping (foundation shrubs + courtyard accent trees)
    for bid, bpoly in bldg_polys:
        if bpoly.area < 120.0:
            continue
        shrub_ring = bpoly.buffer(2.1)
        for px, py in _sample_ring_points(shrub_ring, step=18.0, rng=rng, jitter=0.45):
            if rng.random() > 0.55:
                continue
            if _is_clear(px, py, is_tree=False) and shrub_grid.can_place(px, py, 3.0):
                shrub_grid.add(px, py, 3.0)
                _add(
                    px,
                    py,
                    species="shrub",
                    source="building_around",
                    source_id=bid,
                    height=rng.uniform(1.0, 1.9),
                    crown_scale=rng.uniform(0.85, 1.15),
                )

        if bpoly.area >= 400.0:
            tree_ring = bpoly.buffer(4.4)
            for px, py in _sample_ring_points(tree_ring, step=26.0, rng=rng, jitter=0.9):
                if rng.random() > 0.50:
                    continue
                if _is_clear(px, py, is_tree=True) and tree_grid.can_place(px, py, 6.0):
                    tree_grid.add(px, py, 6.0)
                    _add(
                        px,
                        py,
                        species="broadleaf_tree",
                        source="building_around",
                        source_id=bid,
                        height=rng.uniform(5.8, 9.8),
                        crown_scale=rng.uniform(0.86, 1.15),
                    )

    # 4. Forest, wood, and scrub polygons inside campus
    for g in scene.get("green", []):
        kind = _green_kind(g)
        if kind not in ("forest", "wood", "scrub"):
            continue
        poly = _safe_poly(g.get("polygon") or [], g.get("holes"))
        if poly is None:
            continue
        clipped = poly.intersection(campus_inner)
        if clipped.is_empty or clipped.area < 25.0:
            continue
        gid = str(g.get("id") or "")

        if kind in ("forest", "wood"):
            spacing = 9.5 if kind == "forest" else 14.5
            for px, py in _jittered_grid_points(clipped, spacing, rng):
                if _is_clear(px, py, is_tree=True) and tree_grid.can_place(px, py, 5.2):
                    tree_grid.add(px, py, 5.2)
                    _add(
                        px,
                        py,
                        species="broadleaf_tree",
                        source=kind,
                        source_id=gid,
                        height=rng.uniform(6.0, 12.0) if kind == "forest" else rng.uniform(5.5, 11.5),
                        crown_scale=rng.uniform(0.85, 1.20),
                    )
            for px, py in _jittered_grid_points(clipped, 26.0, rng):
                if _is_clear(px, py, is_tree=False) and shrub_grid.can_place(px, py, 2.8):
                    shrub_grid.add(px, py, 2.8)
                    _add(
                        px,
                        py,
                        species="shrub",
                        source=kind,
                        source_id=gid,
                        height=rng.uniform(1.0, 2.2),
                        crown_scale=rng.uniform(0.85, 1.18),
                    )
        elif kind == "scrub":
            for px, py in _jittered_grid_points(clipped, 5.0, rng):
                if _is_clear(px, py, is_tree=False) and shrub_grid.can_place(px, py, 2.4):
                    shrub_grid.add(px, py, 2.4)
                    if rng.random() < 0.10 and _is_clear(px, py, is_tree=True) and tree_grid.can_place(px, py, 5.5):
                        tree_grid.add(px, py, 5.5)
                        _add(
                            px,
                            py,
                            species="broadleaf_tree",
                            source="scrub",
                            source_id=gid,
                            height=rng.uniform(5.5, 7.6),
                            crown_scale=rng.uniform(0.85, 1.12),
                        )
                    else:
                        _add(
                            px,
                            py,
                            species="shrub",
                            source="scrub",
                            source_id=gid,
                            height=rng.uniform(1.0, 2.4),
                            crown_scale=rng.uniform(0.85, 1.20),
                        )

    by_species = {"broadleaf_tree": 0, "street_tree": 0, "lakeside_tree": 0, "shrub": 0}
    by_source = {
        "roadside": 0,
        "lakeside": 0,
        "building_around": 0,
        "forest": 0,
        "wood": 0,
        "scrub": 0,
    }
    for inst in instances:
        by_species[inst["species"]] = by_species.get(inst["species"], 0) + 1
        by_source[inst["source"]] = by_source.get(inst["source"], 0) + 1

    return {
        "schema_version": "0.1",
        "crs": "local_enu_m",
        "seed": seed,
        "summary": {
            "total": len(instances),
            "by_species": by_species,
            "by_source": by_source,
        },
        "instances": instances,
    }


def main() -> None:
    root = Path(__file__).resolve().parents[2]
    scene_path = root / "data" / "processed" / "campus_scene.json"
    out_path = root / "data" / "processed" / "vegetation.json"
    scene = json.loads(scene_path.read_text(encoding="utf-8"))
    result = generate_vegetation(scene)
    out_path.write_text(json.dumps(result, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[vegetation] wrote {out_path} ({out_path.stat().st_size} bytes)")
    print("[vegetation] summary:", json.dumps(result["summary"], ensure_ascii=False))


if __name__ == "__main__":
    main()
