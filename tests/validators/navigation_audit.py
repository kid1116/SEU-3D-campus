"""Deep geometric navigation & entrance audit for campus_scene.json.

Checks:
1. Landmark / building entrance snapping to routing_graph (supports `entrances` when present,
   falls back to landmark `position` for legacy scenes).
2. Access-line and road-edge intersection against building footprints & water polygons,
   computing exact piercing length in meters.
3. All-pairs landmark reachability, detour ratios, and route-building / route-water piercing.
4. Focused audits for teaching buildings (教学楼1-8), 5 campus gates, and 2 metro stations.
"""

from __future__ import annotations

import math
from typing import Any

from .routing_validator import build_adjacency, dijkstra, shortest_path


def _point_in_polygon(px: float, py: float, poly: list[list[float]]) -> bool:
    inside = False
    n = len(poly)
    if n < 3:
        return False
    j = n - 1
    for i in range(n):
        xi, yi = float(poly[i][0]), float(poly[i][1])
        xj, yj = float(poly[j][0]), float(poly[j][1])
        if ((yi > py) != (yj > py)) and (px < (xj - xi) * (py - yi) / (yj - yi + 1e-15) + xi):
            inside = not inside
        j = i
    return inside


def _segment_polygon_piercing_length(
    p0: tuple[float, float],
    p1: tuple[float, float],
    poly: list[list[float]],
    poly_bbox: tuple[float, float, float, float] | None = None,
) -> float:
    """Return exact length (in meters) of segment p0->p1 lying strictly inside `poly`."""
    x0, y0 = p0
    x1, y1 = p1
    dx, dy = x1 - x0, y1 - y0
    seg_len = math.hypot(dx, dy)
    if seg_len < 1e-6 or len(poly) < 3:
        return 0.0

    if poly_bbox is not None:
        minx, miny, maxx, maxy = poly_bbox
        if max(x0, x1) < minx or min(x0, x1) > maxx or max(y0, y1) < miny or min(y0, y1) > maxy:
            return 0.0

    # Collect all intersection parameters t in [0, 1] along segment p0->p1
    ts: list[float] = [0.0, 1.0]
    n = len(poly)
    for i in range(n):
        ax, ay = float(poly[i][0]), float(poly[i][1])
        bx, by = float(poly[(i + 1) % n][0]), float(poly[(i + 1) % n][1])
        ex, ey = bx - ax, by - ay
        denom = dx * ey - dy * ex
        if abs(denom) < 1e-12:
            continue
        rx, ry = ax - x0, ay - y0
        t = (rx * ey - ry * ex) / denom
        u = (rx * dy - ry * dx) / denom
        if -1e-9 <= t <= 1.0 + 1e-9 and -1e-9 <= u <= 1.0 + 1e-9:
            ts.append(max(0.0, min(1.0, t)))

    ts.sort()
    inside_len = 0.0
    for a, b in zip(ts, ts[1:]):
        if b - a < 1e-7:
            continue
        tm = 0.5 * (a + b)
        mx, my = x0 + tm * dx, y0 + tm * dy
        if _point_in_polygon(mx, my, poly):
            inside_len += (b - a) * seg_len
    return inside_len


def _poly_bbox(poly: list[list[float]]) -> tuple[float, float, float, float]:
    xs = [float(p[0]) for p in poly]
    ys = [float(p[1]) for p in poly]
    return (min(xs), min(ys), max(xs), max(ys))


def _resolve_landmark_access_point(
    lm: dict[str, Any],
    bmap: dict[str, dict[str, Any]],
) -> tuple[tuple[float, float], str]:
    """Return ((x, y), source_type) preferring real `entrances` when available."""
    lm_entrances = lm.get("entrances")
    if isinstance(lm_entrances, list) and lm_entrances:
        first = lm_entrances[0]
        pos = first.get("position") if isinstance(first, dict) else first
        if isinstance(pos, list) and len(pos) >= 2:
            return (float(pos[0]), float(pos[1])), "landmark_entrance"

    bid = lm.get("building_id")
    if bid and bid in bmap:
        b_entrances = bmap[bid].get("entrances")
        if isinstance(b_entrances, list) and b_entrances:
            first = b_entrances[0]
            pos = first.get("position") if isinstance(first, dict) else first
            if isinstance(pos, list) and len(pos) >= 2:
                return (float(pos[0]), float(pos[1])), "building_entrance"

    pos = lm.get("position") or [0.0, 0.0]
    return (float(pos[0]), float(pos[1])), "landmark_position"



def _classify_building_pierce(edge: dict[str, Any], building: dict[str, Any]) -> str:
    """Label a road/building intersection without dropping it from the report.

    tunnel=True is recorded, but it does not clear a crossing of a teaching
    building, gym, office, or restaurant. Those stay visible for review.
    """
    bid = str(building.get("id") or "")
    name = str(building.get("name") or "")
    tags = building.get("tags") or {}
    if bid.startswith("gate_struct:") or tags.get("landmark_category") == "gate" or tags.get("barrier") == "gate":
        return "gate_passage"
    if "地铁" in name or tags.get("building") == "train_station" or str(tags.get("layer")) == "-1":
        return "metro_station_footprint"
    if edge.get("tunnel"):
        return "tunnel_tagged_building_crossing"
    if edge.get("bridge"):
        return "bridge_tagged_building_crossing"
    return "building_crossing"


def _count_classes(items: list[dict[str, Any]]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for item in items:
        key = str(item.get("class") or "unclassified")
        counts[key] = counts.get(key, 0) + 1
    return counts


def audit_navigation(
    scene: dict[str, Any],
    *,
    pierce_tol_m: float = 0.5,
    detour_warn_ratio: float = 2.5,
    min_detour_check_dist_m: float = 40.0,
) -> dict[str, Any]:
    """Run full geometric & topological navigation audit on a campus_scene dict."""
    graph = scene.get("routing_graph") or {}
    nodes = graph.get("nodes") or []
    edges = graph.get("edges") or []
    buildings = scene.get("buildings") or []
    water_list = scene.get("water") or []
    landmarks = scene.get("landmarks") or []

    node_pos: dict[str, tuple[float, float]] = {
        n["id"]: (float(n["pos"][0]), float(n["pos"][1]))
        for n in nodes
        if isinstance(n.get("id"), str) and isinstance(n.get("pos"), list) and len(n["pos"]) >= 2
    }
    bmap = {b["id"]: b for b in buildings if isinstance(b.get("id"), str)}
    b_polys: list[tuple[str, str, list[list[float]], tuple[float, float, float, float]]] = []
    for b in buildings:
        poly = b.get("polygon") or []
        if len(poly) >= 3:
            b_polys.append((b.get("id", ""), b.get("name", ""), poly, _poly_bbox(poly)))

    w_polys: list[tuple[str, str, list[list[float]], tuple[float, float, float, float]]] = []
    for w in water_list:
        poly = w.get("polygon") or []
        if len(poly) >= 3:
            w_polys.append((w.get("id", ""), w.get("name", ""), poly, _poly_bbox(poly)))

    # 1. Road edges piercing buildings or water
    edge_building_pierces: list[dict[str, Any]] = []
    edge_water_pierces: list[dict[str, Any]] = []
    for e in edges:
        coords = e.get("coords")
        if not isinstance(coords, list) or len(coords) < 2:
            u, v = e.get("from"), e.get("to")
            if u in node_pos and v in node_pos:
                coords = [list(node_pos[u]), list(node_pos[v])]
            else:
                continue
        pts = [(float(c[0]), float(c[1])) for c in coords]
        for bid, bname, poly, bbox in b_polys:
            plen = sum(_segment_polygon_piercing_length(a, b, poly, bbox) for a, b in zip(pts, pts[1:]))
            if plen > pierce_tol_m:
                edge_building_pierces.append({
                    "edge_id": e.get("id"),
                    "road_type": e.get("road_type"),
                    "building_id": bid,
                    "building_name": bname,
                    "pierce_m": round(plen, 2),
                    "bridge": bool(e.get("bridge")),
                    "tunnel": bool(e.get("tunnel")),
                    "class": _classify_building_pierce(e, bmap.get(bid) or {"id": bid, "name": bname}),
                })
        for wid, wname, poly, bbox in w_polys:
            plen = sum(_segment_polygon_piercing_length(a, b, poly, bbox) for a, b in zip(pts, pts[1:]))
            if plen > pierce_tol_m:
                edge_water_pierces.append({
                    "edge_id": e.get("id"),
                    "road_type": e.get("road_type"),
                    "water_id": wid,
                    "water_name": wname,
                    "pierce_m": round(plen, 2),
                    "bridge": bool(e.get("bridge")),
                    "tunnel": bool(e.get("tunnel")),
                    "class": "bridge" if e.get("bridge") else "water_crossing",
                })

    # 2. Landmark access-line check
    node_items = list(node_pos.items())
    lm_records: list[dict[str, Any]] = []
    access_building_pierces: list[dict[str, Any]] = []
    access_water_pierces: list[dict[str, Any]] = []

    declared_access: dict[str, dict[str, Any]] = {}
    raw_ln = graph.get("landmark_nodes")
    if isinstance(raw_ln, list):
        for item in raw_ln:
            if isinstance(item, dict) and item.get("landmark_id"):
                declared_access[str(item["landmark_id"])] = item

    for lm in landmarks:
        lid = lm.get("id", "")
        lname = lm.get("name", "")
        own_bid = lm.get("building_id")
        acc_xy, acc_src = _resolve_landmark_access_point(lm, bmap)
        declared = declared_access.get(str(lid))
        declared_line = None
        if declared is not None:
            ep = declared.get("entrance_pos")
            if isinstance(ep, list) and len(ep) >= 2:
                acc_xy = (float(ep[0]), float(ep[1]))
                acc_src = "landmark_nodes.entrance_pos"
            line = declared.get("access_line")
            if isinstance(line, list) and len(line) >= 2:
                declared_line = [(float(p[0]), float(p[1])) for p in line if isinstance(p, list) and len(p) >= 2]
        # Prefer explicit entrance node_id if present in scene contract, else nearest node
        explicit_nid = None
        if declared is not None and declared.get("node_id") in node_pos:
            explicit_nid = declared.get("node_id")
        if explicit_nid is None and isinstance(lm.get("entrances"), list) and lm["entrances"]:
            first = lm["entrances"][0]
            if isinstance(first, dict) and first.get("node_id") in node_pos:
                explicit_nid = first["node_id"]
        if explicit_nid is None and own_bid and own_bid in bmap:
            b_ent = bmap[own_bid].get("entrances")
            if isinstance(b_ent, list) and b_ent and isinstance(b_ent[0], dict) and b_ent[0].get("node_id") in node_pos:
                explicit_nid = b_ent[0]["node_id"]

        if explicit_nid is not None:
            snap_nid = explicit_nid
            snap_xy = node_pos[snap_nid]
            snap_d = math.hypot(acc_xy[0] - snap_xy[0], acc_xy[1] - snap_xy[1])
        else:
            snap_nid, snap_d = min(
                ((nid, math.hypot(acc_xy[0] - nx, acc_xy[1] - ny)) for nid, (nx, ny) in node_items),
                key=lambda t: t[1],
            )
            snap_xy = node_pos[snap_nid]

        lm_records.append({
            "id": lid,
            "name": lname,
            "category": lm.get("category", ""),
            "building_id": own_bid,
            "access_xy": acc_xy,
            "access_source": acc_src,
            "snap_node": snap_nid,
            "snap_dist_m": round(snap_d, 2),
        })

        access_segments = list(zip(declared_line, declared_line[1:])) if declared_line and len(declared_line) >= 2 else [(acc_xy, snap_xy)]
        for bid, bname, poly, bbox in b_polys:
            if bid == own_bid:
                continue
            plen = sum(_segment_polygon_piercing_length(a, b, poly, bbox) for a, b in access_segments)
            if plen > pierce_tol_m:
                access_building_pierces.append({
                    "landmark_id": lid,
                    "landmark_name": lname,
                    "snap_node": snap_nid,
                    "snap_dist_m": round(snap_d, 2),
                    "pierced_building_id": bid,
                    "pierced_building_name": bname,
                    "pierce_m": round(plen, 2),
                })

        for wid, wname, poly, bbox in w_polys:
            plen = sum(_segment_polygon_piercing_length(a, b, poly, bbox) for a, b in access_segments)
            if plen > pierce_tol_m:
                access_water_pierces.append({
                    "landmark_id": lid,
                    "landmark_name": lname,
                    "snap_node": snap_nid,
                    "pierced_water_id": wid,
                    "pierced_water_name": wname,
                    "pierce_m": round(plen, 2),
                })

    # 3. All-pairs landmark reachability & detour ratios
    adj = build_adjacency(graph)
    total_pairs = 0
    reachable_pairs = 0
    same_node_pairs: list[dict[str, Any]] = []
    high_detour_pairs: list[dict[str, Any]] = []
    key_pairs_report: dict[str, dict[str, Any]] = {}

    focus_pairs = {
        ("教学楼3", "教学楼7"),
        ("教学楼5", "教学楼2"),
        ("教学楼5", "教学楼4"),
        ("九龙湖校区南门", "李文正图书馆"),
        ("九龙湖校区东门", "九龙湖体育馆"),
        ("九龙湖校区东北门", "地铁3号线·东大九龙湖校区站"),
        ("九龙湖校区西门", "地铁5号线·九龙湖南站"),
    }

    for i, a in enumerate(lm_records):
        dists = dijkstra(adj, a["snap_node"])
        for j in range(i + 1, len(lm_records)):
            b = lm_records[j]
            total_pairs += 1
            euclid = math.hypot(
                b["access_xy"][0] - a["access_xy"][0],
                b["access_xy"][1] - a["access_xy"][1],
            )
            graph_d = dists.get(b["snap_node"])
            if graph_d is None or not math.isfinite(graph_d):
                continue
            reachable_pairs += 1
            # Total planned distance including both access segments (matches frontend planRoute)
            total_d = graph_d + a["snap_dist_m"] + b["snap_dist_m"]
            detour = (total_d / euclid) if euclid > 1e-3 else 1.0

            if a["snap_node"] == b["snap_node"]:
                same_node_pairs.append({
                    "from": a["name"],
                    "to": b["name"],
                    "shared_node": a["snap_node"],
                    "euclid_m": round(euclid, 2),
                    "planned_m": round(total_d, 2),
                })

            if euclid >= min_detour_check_dist_m and detour > detour_warn_ratio:
                high_detour_pairs.append({
                    "from": a["name"],
                    "to": b["name"],
                    "euclid_m": round(euclid, 2),
                    "graph_m": round(graph_d, 2),
                    "planned_m": round(total_d, 2),
                    "detour_ratio": round(detour, 2),
                })

            pair_key = (a["name"], b["name"])
            rev_key = (b["name"], a["name"])
            if pair_key in focus_pairs or rev_key in focus_pairs:
                label = f"{a['name']} -> {b['name']}" if pair_key in focus_pairs else f"{b['name']} -> {a['name']}"
                key_pairs_report[label] = {
                    "euclid_m": round(euclid, 2),
                    "graph_m": round(graph_d, 2),
                    "planned_m": round(total_d, 2),
                    "detour_ratio": round(detour, 2),
                    "same_snap_node": a["snap_node"] == b["snap_node"],
                    "from_snap_node": a["snap_node"],
                    "to_snap_node": b["snap_node"],
                }

    high_detour_pairs.sort(key=lambda x: x["detour_ratio"], reverse=True)

    # 4. Building height source breakdown
    height_explicit = 0
    height_from_levels = 0
    height_default = 0
    for b in buildings:
        hs = b.get("height_source")
        if hs:
            if hs in ("explicit", "measured", "official", "osm_height", "photo_estimated"):
                height_explicit += 1
            elif hs in ("levels", "osm_levels"):
                height_from_levels += 1
            else:
                height_default += 1
        else:
            # Legacy heuristic matching campus_scene.json v0.3
            if b.get("levels") is not None:
                height_from_levels += 1
            elif b.get("height") is not None and abs(float(b["height"]) - 12.0) > 1e-6:
                height_explicit += 1
            else:
                height_default += 1

    entrances_populated = sum(1 for b in buildings if isinstance(b.get("entrances"), list) and len(b["entrances"]) > 0)

    return {
        "landmark_count": len(lm_records),
        "landmark_pairs_total": total_pairs,
        "landmark_pairs_reachable": reachable_pairs,
        "same_snap_node_pairs": same_node_pairs,
        "access_building_pierce_count": len(access_building_pierces),
        "access_building_pierces": access_building_pierces,
        "access_water_pierce_count": len(access_water_pierces),
        "access_water_pierces": access_water_pierces,
        "edge_building_pierce_count": len(edge_building_pierces),
        "edge_building_pierces_sample": edge_building_pierces[:20],
        "edge_building_pierces": edge_building_pierces,
        "edge_building_pierce_classes": _count_classes(edge_building_pierces),
        "edge_water_pierce_count": len(edge_water_pierces),
        "edge_water_pierces_sample": edge_water_pierces[:20],
        "edge_water_pierces": edge_water_pierces,
        "edge_water_pierce_classes": _count_classes(edge_water_pierces),
        "high_detour_pair_count": len(high_detour_pairs),
        "high_detour_pairs_top15": high_detour_pairs[:15],
        "focus_pairs": key_pairs_report,
        "buildings_with_entrances": entrances_populated,
        "building_height_breakdown": {
            "total": len(buildings),
            "explicit_or_measured": height_explicit,
            "from_levels": height_from_levels,
            "default_fallback": height_default,
        },
    }
