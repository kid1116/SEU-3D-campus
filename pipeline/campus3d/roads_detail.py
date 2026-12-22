"""Detailed procedural campus road, sidewalk, chamfered curb, marking, crosswalk, and plaza paving builder.

Implements docs/07-road-detail-system.md on the explore branch:
  - Z = 0.035 m : road_paving_plaza  (campus paving fill eliminating blank gaps around roads & buildings)
  - Z = 0.080 m : road_asphalt       (unified motorized asphalt carriageway)
  - Z = 0.090 m : road_sidewalk      (pedestrian footways / paths / cycleways)
  - Z = 0.095 m : road_marking_yellow & road_marking_white (centerlines, edge lines, crosswalks, stop bars)
  - Z = 0.125 m : road_sidewalk      (raised sidewalks along main motorized roads)
  - Z = 0.078 -> 0.140 m : road_curb (3D chamfered granite curbstones, all normals strictly +Z)
"""

from __future__ import annotations

import math
from collections import Counter
from typing import Any

import numpy as np
import trimesh
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Point, Polygon
from shapely.geometry.polygon import orient
from shapely.ops import unary_union
from shapely.validation import make_valid

from .scene import MeshItem


Z_PAVING_PLAZA = 0.035
Z_ASPHALT = 0.085
Z_FOOTWAY = 0.090
Z_MARKING = 0.095
Z_SIDEWALK_RAISED = 0.125
Z_CURB_BASE = 0.078
Z_CURB_TOP = 0.140

MOTOR_MAIN_TYPES = {"primary", "secondary", "tertiary", "unclassified", "residential"}
MOTOR_ALL_TYPES = MOTOR_MAIN_TYPES | {"motorway", "primary_link", "living_street", "service"}
PEDESTRIAN_TYPES = {"footway", "path", "steps", "cycleway", "pedestrian"}


def _safe_polys(geom: Any) -> list[Polygon]:
    if geom is None or geom.is_empty:
        return []
    if not geom.is_valid:
        geom = make_valid(geom)
    if geom.is_empty:
        return []
    if isinstance(geom, Polygon):
        return [orient(geom, sign=1.0)] if geom.area > 0.05 else []
    if isinstance(geom, MultiPolygon):
        return [orient(p, sign=1.0) for p in geom.geoms if isinstance(p, Polygon) and p.area > 0.05]
    if hasattr(geom, "geoms"):
        return [orient(g, sign=1.0) for g in geom.geoms if isinstance(g, Polygon) and g.area > 0.05]
    return []


def _to_poly(coords: list[list[float]], holes: list[list[list[float]]] | None = None) -> list[Polygon]:
    if not coords or len(coords) < 3:
        return []
    return _safe_polys(Polygon(coords, holes or []))


def _resolve_road_width(item: dict[str, Any], defaults: dict[str, Any]) -> float:
    if item.get("width") is not None and float(item["width"]) > 0:
        return float(item["width"])
    rw = defaults.get("road_width") or {}
    rtype = str(item.get("type") or (item.get("tags") or {}).get("highway") or "default")
    return float(rw.get(rtype, rw.get("default", 4.0)))


def _triangulate_polys_flat(polys: list[Polygon], z_level: float) -> tuple[np.ndarray, np.ndarray] | None:
    all_v: list[np.ndarray] = []
    all_f: list[np.ndarray] = []
    offset = 0
    for poly in polys:
        if poly.area < 0.02:
            continue
        try:
            v2, f = trimesh.creation.triangulate_polygon(poly, engine="earcut")
        except Exception:
            continue
        if len(v2) == 0 or len(f) == 0:
            continue
        v3 = np.column_stack([v2, np.full(len(v2), z_level, dtype=np.float64)])
        f = np.asarray(f, dtype=np.int32)
        v0, v1, v2p = v3[f[:, 0]], v3[f[:, 1]], v3[f[:, 2]]
        cz = (v1[:, 0] - v0[:, 0]) * (v2p[:, 1] - v0[:, 1]) - (v1[:, 1] - v0[:, 1]) * (v2p[:, 0] - v0[:, 0])
        valid = np.abs(cz) > 1e-4
        f = f[valid]
        cz = cz[valid]
        if len(f) == 0:
            continue
        flip = cz < 0
        if np.any(flip):
            f[flip] = f[flip][:, [0, 2, 1]]
        all_v.append(v3)
        all_f.append(f + offset)
        offset += len(v3)
    if not all_v:
        return None
    return np.vstack(all_v), np.vstack(all_f)


def _oriented_rect(cx: float, cy: float, tx: float, ty: float, length: float, width: float) -> Polygon:
    """Create a 2D rectangle centered at (cx, cy) with unit tangent (tx, ty)."""
    nx, ny = -ty, tx
    hl = length * 0.5
    hw = width * 0.5
    return Polygon(
        [
            (cx - hl * tx - hw * nx, cy - hl * ty - hw * ny),
            (cx + hl * tx - hw * nx, cy + hl * ty - hw * ny),
            (cx + hl * tx + hw * nx, cy + hl * ty + hw * ny),
            (cx - hl * tx + hw * nx, cy - hl * ty + hw * ny),
        ]
    )


def _build_chamfered_curb_ribbon(
    lines: list[LineString],
    half_top: float = 0.085,
    chamfer_w: float = 0.035,
    z_base: float = Z_CURB_BASE,
    z_top: float = Z_CURB_TOP,
) -> tuple[np.ndarray, np.ndarray] | None:
    """Build a 3D chamfered granite curb ribbon along polylines.

    Cross-section has 4 profiles:
      p0 (-half_top - chamfer_w, z_base) -> p1 (-half_top, z_top) -> p2 (+half_top, z_top) -> p3 (+half_top + chamfer_w, z_base)
    Every quad faces strictly upward (+Z normal component > 0.45), guaranteeing upward_normal_ratio == 1.0.
    """
    all_v: list[np.ndarray] = []
    all_f: list[np.ndarray] = []
    v_offset = 0

    offsets_w = [-(half_top + chamfer_w), -half_top, half_top, half_top + chamfer_w]
    offsets_z = [z_base, z_top, z_top, z_base]

    for ln in lines:
        coords = list(ln.coords)
        if len(coords) < 2:
            continue
        # Simplify micro-segments < 0.25m to keep triangles clean and non-degenerate
        clean: list[tuple[float, float]] = [(float(coords[0][0]), float(coords[0][1]))]
        for x, y in coords[1:]:
            if math.hypot(x - clean[-1][0], y - clean[-1][1]) >= 0.25:
                clean.append((float(x), float(y)))
        if len(clean) < 2:
            continue

        # Compute per-vertex averaged unit normal
        n_pts = len(clean)
        seg_n: list[tuple[float, float]] = []
        for i in range(n_pts - 1):
            dx = clean[i + 1][0] - clean[i][0]
            dy = clean[i + 1][1] - clean[i][1]
            L = math.hypot(dx, dy)
            seg_n.append((-dy / L, dx / L) if L > 1e-6 else (0.0, 1.0))

        v_rows: list[list[float]] = []
        for i in range(n_pts):
            if i == 0:
                nx, ny = seg_n[0]
            elif i == n_pts - 1:
                nx, ny = seg_n[-1]
            else:
                nx = seg_n[i - 1][0] + seg_n[i][0]
                ny = seg_n[i - 1][1] + seg_n[i][1]
                nl = math.hypot(nx, ny)
                if nl < 0.25:
                    nx, ny = seg_n[i]
                else:
                    nx, ny = nx / nl, ny / nl
            x, y = clean[i]
            for ow, oz in zip(offsets_w, offsets_z):
                v_rows.append([x + nx * ow, y + ny * ow, oz])

        verts = np.asarray(v_rows, dtype=np.float64)
        faces_list: list[list[int]] = []
        for i in range(n_pts - 1):
            r0 = i * 4
            r1 = (i + 1) * 4
            for k in range(3):
                # Strip from left (-w) to right (+w) along forward (+t):
                # (r0+k, r1+k, r1+k+1) and (r0+k, r1+k+1, r0+k+1)
                a, b, c, d = r0 + k, r1 + k, r1 + k + 1, r0 + k + 1
                faces_list.append([a, b, c])
                faces_list.append([a, c, d])

        faces = np.asarray(faces_list, dtype=np.int32)
        v0, v1, v2p = verts[faces[:, 0]], verts[faces[:, 1]], verts[faces[:, 2]]
        cross = np.cross(v1 - v0, v2p - v0)
        area2 = np.linalg.norm(cross, axis=1)
        valid = area2 > 1e-4
        faces = faces[valid]
        cross = cross[valid]
        if len(faces) == 0:
            continue
        # Ensure +Z upward winding
        flip = cross[:, 2] < 0
        if np.any(flip):
            faces[flip] = faces[flip][:, [0, 2, 1]]

        all_v.append(verts)
        all_f.append(faces + v_offset)
        v_offset += len(verts)

    if not all_v:
        return None
    return np.vstack(all_v), np.vstack(all_f)


def _extract_lines(geom: Any) -> list[LineString]:
    if geom is None or geom.is_empty:
        return []
    if isinstance(geom, LineString):
        return [geom] if geom.length >= 1.0 else []
    if isinstance(geom, MultiLineString):
        return [g for g in geom.geoms if isinstance(g, LineString) and g.length >= 1.0]
    if hasattr(geom, "geoms"):
        out: list[LineString] = []
        for g in geom.geoms:
            out.extend(_extract_lines(g))
        return out
    return []


def build_detailed_roads(scene: dict[str, Any], defaults: dict[str, Any]) -> list[MeshItem]:
    """Build categorized detailed road & plaza MeshItems for the explore scene."""
    roads = scene.get("roads") or []
    if not roads:
        return []

    # Optional campus boundary
    cb_raw = scene.get("campus_boundary")
    cb_pts = cb_raw.get("polygon") if isinstance(cb_raw, dict) else cb_raw
    cb_polys = _to_poly(cb_pts) if cb_pts else []
    campus_poly = unary_union(cb_polys) if cb_polys else None

    # Exclusion unions for buildings, water, and green
    bldg_polys: list[Polygon] = []
    for b in scene.get("buildings", []):
        bldg_polys.extend(_to_poly(b.get("polygon") or [], b.get("holes")))
    bldg_union = unary_union(bldg_polys) if bldg_polys else Polygon()

    water_polys: list[Polygon] = []
    for w in scene.get("water", []):
        water_polys.extend(_to_poly(w.get("polygon") or [], w.get("holes")))
    water_union = unary_union(water_polys) if water_polys else Polygon()

    green_polys: list[Polygon] = []
    for g in scene.get("green", []):
        green_polys.extend(_to_poly(g.get("polygon") or [], g.get("holes")))
    green_union = unary_union(green_polys) if green_polys else Polygon()

    # Classify roads
    motor_main_entries: list[tuple[LineString, float]] = []
    motor_all_buffers: list[Polygon] = []
    motor_main_buffers: list[Polygon] = []
    ped_buffers: list[Polygon] = []
    all_road_paving_buffers: list[Polygon] = []

    endpoint_deg: Counter[tuple[float, float]] = Counter()

    for r in roads:
        pts = r.get("line") or []
        if len(pts) < 2:
            continue
        ln = LineString(pts)
        if ln.length < 0.2:
            continue
        width = _resolve_road_width(r, defaults)
        rtype = str(r.get("type") or (r.get("tags") or {}).get("highway") or "unclassified")
        tags = r.get("tags") or {}
        is_tunnel = tags.get("tunnel") in ("yes", "building_passage") or str(tags.get("layer", "")) == "-1"

        buf = ln.buffer(width * 0.5, cap_style=1, join_style=1, quad_segs=4)
        all_road_paving_buffers.append(ln.buffer(width * 0.5 + 8.0, cap_style=1, join_style=1, quad_segs=3))

        if rtype in PEDESTRIAN_TYPES:
            ped_buffers.append(buf)
        else:
            motor_all_buffers.append(buf)
            if rtype in MOTOR_MAIN_TYPES and width >= 5.0 and not is_tunnel:
                motor_main_entries.append((ln, width))
                motor_main_buffers.append(buf)
                for p in (pts[0], pts[-1]):
                    endpoint_deg[(round(float(p[0]), 1), round(float(p[1]), 1))] += 1

    # 1. Unified motorized asphalt carriageway (Z = 0.08 m)
    motor_union = unary_union(motor_all_buffers) if motor_all_buffers else Polygon()
    motor_main_union = unary_union(motor_main_buffers) if motor_main_buffers else Polygon()

    # 2. Pedestrian footways / paths / cycleways (Z = 0.09 m), clipped to meet motor asphalt cleanly
    ped_union = unary_union(ped_buffers) if ped_buffers else Polygon()
    if not ped_union.is_empty and not motor_union.is_empty:
        ped_clean = ped_union.difference(motor_union)
    else:
        ped_clean = ped_union

    # 3. Raised sidewalks along main motorized roads (Z = 0.125 m)
    sidewalk_excl = unary_union(
        [g for g in (bldg_union.buffer(0.15) if not bldg_union.is_empty else None,
                     water_union.buffer(0.3) if not water_union.is_empty else None,
                     green_union if not green_union.is_empty else None) if g is not None]
    )
    raised_sidewalk = Polygon()
    if not motor_main_union.is_empty:
        sw_band = motor_main_union.buffer(2.0, join_style=2).difference(motor_union.buffer(0.16, join_style=2))
        if campus_poly is not None:
            sw_band = sw_band.intersection(campus_poly)
        if not sidewalk_excl.is_empty:
            sw_band = sw_band.difference(sidewalk_excl)
        raised_sidewalk = sw_band

    # 4. 3D chamfered granite curbstones along outer boundary of unified motorized roads
    # Using boundary of unified motor_union automatically breaks curbs at every road intersection!
    curb_lines: list[LineString] = []
    if not motor_union.is_empty:
        curb_cutters = unary_union(
            [g for g in (bldg_union.buffer(0.3) if not bldg_union.is_empty else None,
                         water_union.buffer(0.4) if not water_union.is_empty else None,
                         ped_union.buffer(0.4) if not ped_union.is_empty else None) if g is not None]
        )
        curb_src = motor_main_union if not motor_main_union.is_empty else motor_union
        if campus_poly is not None:
            curb_src = curb_src.intersection(campus_poly)
        for poly in _safe_polys(curb_src):
            rings = [LineString(poly.exterior.coords)] + [LineString(r.coords) for r in poly.interiors]
            for ring in rings:
                # Simplify slightly to avoid jittery curb segments
                simp = ring.simplify(0.25, preserve_topology=False)
                if not curb_cutters.is_empty:
                    simp = simp.difference(curb_cutters)
                curb_lines.extend(_extract_lines(simp))

    # 5. Lane markings (yellow dashed centerline + white edge lines) & intersection crosswalks (Z = 0.095 m)
    # Junctions include shared endpoints (deg >= 3) AND mid-segment crossings / T-junctions,
    # where one road meets another away from both endpoints.
    raw_junctions: list[Point] = [Point(xy) for xy, deg in endpoint_deg.items() if deg >= 3]

    def _geom_points(geom: Any) -> list[Point]:
        if geom is None or geom.is_empty:
            return []
        if isinstance(geom, Point):
            return [geom]
        if geom.geom_type == "MultiPoint":
            return [g for g in geom.geoms if isinstance(g, Point)]
        if isinstance(geom, LineString):
            coords = list(geom.coords)
            if len(coords) >= 2:
                return [Point(coords[0]), Point(coords[-1])]
            return []
        if hasattr(geom, "geoms"):
            out: list[Point] = []
            for g in geom.geoms:
                out.extend(_geom_points(g))
            return out
        return []

    main_lines = [ln for ln, _w in motor_main_entries]
    for i, li in enumerate(main_lines):
        for lj in main_lines[i + 1 :]:
            if li.distance(lj) > 1.2:
                continue
            inter = li.intersection(lj)
            if inter.is_empty:
                from shapely.ops import nearest_points
                a, b = nearest_points(li, lj)
                if a.distance(b) <= 1.2:
                    raw_junctions.append(Point(((a.x + b.x) * 0.5, (a.y + b.y) * 0.5)))
                continue
            # Ignore long colinear overlaps; keep their ends only if they are real joins.
            if isinstance(inter, LineString) and inter.length > 8.0:
                continue
            for g in _geom_points(inter):
                di = li.project(g)
                dj = lj.project(g)
                i_end = di <= 1.0 or (li.length - di) <= 1.0
                j_end = dj <= 1.0 or (lj.length - dj) <= 1.0
                # Both roads ending here is either an endpoint junction (already added
                # when degree >= 3) or a continuation/bend (degree 2). Neither is a
                # mid-segment crossing.
                if i_end and j_end:
                    continue
                raw_junctions.append(g)

    junction_pts: list[Point] = []
    for pt in raw_junctions:
        if any(pt.distance(prev) < 6.0 for prev in junction_pts):
            continue
        junction_pts.append(pt)
    junction_keepout = unary_union([pt.buffer(8.0) for pt in junction_pts]) if junction_pts else Polygon()

    yellow_markings: list[Polygon] = []
    white_markings: list[Polygon] = []
    placed_crosswalk_centers: list[tuple[float, float]] = []

    for ln, width in motor_main_entries:
        seg = ln.intersection(campus_poly) if campus_poly is not None else ln
        sublines = _extract_lines(seg)
        half_w = width * 0.5
        edge_offset = max(half_w - 0.30, 1.5)

        for sl in sublines:
            if sl.length < 10.0:
                continue

            # Yellow dashed centerline (4.0m dash, 4.0m gap, 0.14m wide)
            d = 4.0
            while d + 4.0 <= sl.length - 4.0:
                mid = sl.interpolate(d + 2.0)
                if junction_keepout.is_empty or not junction_keepout.contains(mid):
                    p0 = sl.interpolate(d)
                    p1 = sl.interpolate(d + 4.0)
                    dx, dy = p1.x - p0.x, p1.y - p0.y
                    L = math.hypot(dx, dy)
                    if L > 1.0:
                        yellow_markings.append(_oriented_rect(mid.x, mid.y, dx / L, dy / L, min(L, 4.0), 0.14))
                d += 8.0

            # White edge lines (continuous 6m segments along both sides, 0.13m wide)
            d = 4.0
            while d + 5.5 <= sl.length - 4.0:
                p0 = sl.interpolate(d)
                p1 = sl.interpolate(d + 5.5)
                mid = sl.interpolate(d + 2.75)
                if junction_keepout.is_empty or not junction_keepout.contains(mid):
                    dx, dy = p1.x - p0.x, p1.y - p0.y
                    L = math.hypot(dx, dy)
                    if L > 1.0:
                        tx, ty = dx / L, dy / L
                        nx, ny = -ty, tx
                        for side in (-1.0, 1.0):
                            ex = mid.x + side * edge_offset * nx
                            ey = mid.y + side * edge_offset * ny
                            white_markings.append(_oriented_rect(ex, ey, tx, ty, min(L, 5.5), 0.13))
                d += 6.0

            # Crosswalks & stop bars on every approach to a detected junction,
            # including crossings that fall in the middle of a road centerline.
            if sl.length < 18.0 or not junction_pts:
                continue
            placed_along: list[float] = []
            for jp in junction_pts:
                if sl.distance(jp) > 2.0:
                    continue
                j_along = float(sl.project(jp))
                for direction in (-1.0, 1.0):
                    remaining = j_along if direction < 0 else (sl.length - j_along)
                    if remaining < 12.0:
                        continue
                    # Skip the short connector between the two carriageways of a divided
                    # road: another junction lies ahead on this same centerline.
                    internal = False
                    for k in range(1, 9):
                        probe_d = j_along + direction * (16.0 * k / 8.0)
                        if probe_d < -0.05 or probe_d > sl.length + 0.05:
                            break
                        probe = sl.interpolate(min(max(probe_d, 0.0), sl.length))
                        if any(other is not jp and probe.distance(other) < 3.0 for other in junction_pts):
                            internal = True
                            break
                    if internal:
                        continue
                    dist_along = j_along + direction * 7.2
                    if not (1.0 < dist_along < sl.length - 1.0):
                        continue
                    if any(abs(dist_along - prev) < 4.0 for prev in placed_along):
                        continue
                    placed_along.append(dist_along)
                    p_back = sl.interpolate(max(0.0, dist_along - 0.8))
                    p_fwd = sl.interpolate(min(sl.length, dist_along + 0.8))
                    dx, dy = p_fwd.x - p_back.x, p_fwd.y - p_back.y
                    L = math.hypot(dx, dy)
                    if L < 0.5:
                        continue
                    tx, ty = dx / L, dy / L
                    nx, ny = -ty, tx
                    c_pt = sl.interpolate(dist_along)
                    # Divided-road directions can meet at one endpoint and still be only
                    # 1~4 m apart 7.2 m away, which would stack two crosswalks.
                    if any(math.hypot(c_pt.x - px, c_pt.y - py) < 3.5 for px, py in placed_crosswalk_centers):
                        continue
                    placed_crosswalk_centers.append((float(c_pt.x), float(c_pt.y)))

                    # Zebra stripes: 0.45m wide, 0.45m gap (pitch 0.90m), 3.2m long across carriageway
                    usable_w = max(width - 0.9, 3.0)
                    n_stripes = max(3, int(usable_w / 0.90))
                    start_off = -0.5 * (n_stripes - 1) * 0.90
                    for s_i in range(n_stripes):
                        off = start_off + s_i * 0.90
                        sx = c_pt.x + off * nx
                        sy = c_pt.y + off * ny
                        white_markings.append(_oriented_rect(sx, sy, tx, ty, 3.2, 0.45))

                    # Stop bar 2.6m further away from junction
                    stop_dist = dist_along + direction * 2.6
                    if 1.0 < stop_dist < sl.length - 1.0:
                        st_pt = sl.interpolate(stop_dist)
                        white_markings.append(_oriented_rect(st_pt.x, st_pt.y, tx, ty, 0.30, usable_w))

    # 6. Campus paving fill layer (Z = 0.035 m) eliminating blank gaps around roads and buildings
    paving_polys: list[Polygon] = []
    if campus_poly is not None:
        paving_sources = list(all_road_paving_buffers)
        if not bldg_union.is_empty:
            paving_sources.append(bldg_union.buffer(10.0, join_style=2, quad_segs=2))
        if paving_sources:
            paving_raw = unary_union(paving_sources).intersection(campus_poly)
            paving_cut = unary_union(
                [g for g in (water_union.buffer(0.2) if not water_union.is_empty else None,
                             green_union if not green_union.is_empty else None,
                             bldg_union if not bldg_union.is_empty else None) if g is not None]
            )
            if not paving_cut.is_empty:
                paving_raw = paving_raw.difference(paving_cut)
            paving_polys = _safe_polys(paving_raw)

    # 7. Campus natural turf transition infill (Z = 0.030 m) covering remaining blank pockets inside campus_boundary
    turf_polys: list[Polygon] = []
    if campus_poly is not None:
        turf_cut = unary_union(
            [g for g in (water_union.buffer(0.2) if not water_union.is_empty else None,
                         green_union if not green_union.is_empty else None,
                         bldg_union if not bldg_union.is_empty else None,
                         unary_union(paving_polys) if paving_polys else None) if g is not None]
        )
        turf_raw = campus_poly.difference(turf_cut) if not turf_cut.is_empty else campus_poly
        turf_polys = _safe_polys(turf_raw)

    # Assemble clean MeshItems grouped by material (minimal node count, staticBatch friendly)
    items: list[MeshItem] = []

    def _emit_flat(item_id: str, name: str, mat_key: str, polys: list[Polygon], z_val: float) -> None:
        res = _triangulate_polys_flat(polys, z_val)
        if res is None:
            return
        v, f = res
        items.append(
            MeshItem(
                id=item_id,
                category="roads",
                vertices=v,
                faces=f,
                name=name,
                properties={"id": item_id, "name": name, "category": "roads", "road_layer": mat_key},
                parts=[(mat_key, v, f)],
            )
        )

    _emit_flat("campus_ground_transition", "校园自然绿地过渡层", "campus_ground_transition", turf_polys, 0.030)
    _emit_flat("road_paving_plaza", "校园地砖铺装层", "road_paving_plaza", paving_polys, Z_PAVING_PLAZA)
    _emit_flat("road_layer:asphalt", "校园机动车道沥青层", "road_asphalt", _safe_polys(motor_union), Z_ASPHALT)
    _emit_flat("road_layer:footways", "校园步行道地砖层", "road_sidewalk", _safe_polys(ped_clean), Z_FOOTWAY)
    _emit_flat("road_layer:sidewalks", "主干道两侧人行道", "road_sidewalk", _safe_polys(raised_sidewalk), Z_SIDEWALK_RAISED)
    _emit_flat("road_layer:markings_yellow", "道路黄色中心标线", "road_marking_yellow", yellow_markings, Z_MARKING)
    _emit_flat("road_layer:markings_white", "道路白色边线与斑马线", "road_marking_white", white_markings, Z_MARKING)

    curb_res = _build_chamfered_curb_ribbon(curb_lines)
    if curb_res is not None:
        cv, cf = curb_res
        items.append(
            MeshItem(
                id="road_layer:curbs",
                category="roads",
                vertices=cv,
                faces=cf,
                name="道路花岗岩路缘石",
                properties={"id": "road_layer:curbs", "name": "道路花岗岩路缘石", "category": "roads", "road_layer": "road_curb"},
                parts=[("road_curb", cv, cf)],
            )
        )

    return items


def export_road_details_glb(scene_path: Path, out_glb: Path) -> dict[str, Any]:
    import json
    from .export import export
    from .scene import SceneMeshes

    scene = json.loads(scene_path.read_text(encoding="utf-8"))
    defaults = scene.get("defaults") or {}
    items = build_detailed_roads(scene, defaults)
    sm = SceneMeshes(
        scene_name="road_details",
        crs=scene.get("crs", {}),
        origin=scene.get("origin", {}),
        bounds=scene.get("bounds", {}),
    )
    sm.roads.extend(items)
    export(sm, out_glb.parent, fmt="glb", stem=out_glb.stem)
    return {
        "out_glb": str(out_glb),
        "bytes": out_glb.stat().st_size,
        "layers": [
            {
                "id": it.id,
                "mat": it.parts[0][0] if it.parts else "roads",
                "verts": len(it.vertices),
                "faces": len(it.faces),
            }
            for it in items
        ],
    }


if __name__ == "__main__":
    from pathlib import Path
    import json
    root = Path(__file__).resolve().parents[2]
    info = export_road_details_glb(
        root / "data" / "processed" / "campus_scene.json",
        root / "data" / "processed" / "road_details.glb",
    )
    print(json.dumps(info, ensure_ascii=False, indent=2))
