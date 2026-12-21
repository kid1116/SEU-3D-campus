"""Build a v0.4 topologically connected routing_graph from campus_scene roads.

Key P0 upgrades over v0.3:
- Preserves pedestrian / bicycle / motor-vehicle road permissions and OSM bridge/tunnel tags.
- Excludes non-walkable/non-bikeable arterial motorways & access=no ways from campus routing.
- Strict obstacle intersection check (buildings & water) on any synthetic component bridge.
- Entrance-based projection onto nearest unobstructed walkable road edge with dynamic edge
  splitting (`kind: "entrance_snap"`), forbidding centroid-to-node direct lines across buildings.
- Mode-aware A* shortest path with road-type preference weights.
"""

from __future__ import annotations

import heapq
import math
from collections import defaultdict, deque
from typing import Any

from shapely.geometry import LineString, MultiLineString, Point, Polygon
from shapely.ops import nearest_points, unary_union


WALK_SPEED_MPS = 1.35  # ~4.86 km/h campus walking speed
BIKE_SPEED_MPS = 4.2   # ~15.1 km/h campus cycling speed

_NON_PEDESTRIAN_TYPES = {"motorway", "motorway_link", "trunk", "trunk_link"}
_VEHICLE_TYPES = {
    "motorway",
    "motorway_link",
    "trunk",
    "trunk_link",
    "primary",
    "primary_link",
    "secondary",
    "secondary_link",
    "tertiary",
    "tertiary_link",
    "unclassified",
    "residential",
    "living_street",
    "service",
    "default",
}
_PEDESTRIAN_ONLY_TYPES = {"footway", "path", "pedestrian", "steps"}


def infer_road_permissions(
    road_type: str,
    tags: dict[str, Any] | None = None,
    walkable: bool | None = None,
    bikeable: bool | None = None,
    drivable: bool | None = None,
) -> tuple[bool, bool, bool]:
    """Infer (walkable, bikeable, drivable) from road_type and OSM access tags."""
    t = tags or {}
    rtype = str(road_type or "default")
    access = str(t.get("access", "")).lower()

    if access in ("no", "private"):
        w_def, b_def, d_def = False, False, False
    elif rtype in _NON_PEDESTRIAN_TYPES:
        w_def, b_def, d_def = False, False, True
    elif rtype == "steps":
        w_def, b_def, d_def = True, False, False
    elif rtype == "cycleway":
        w_def, b_def, d_def = True, True, False
    elif rtype in _PEDESTRIAN_ONLY_TYPES:
        w_def = True
        b_def = str(t.get("bicycle", "")).lower() in ("yes", "designated", "permissive")
        d_def = False
    else:
        w_def = True
        b_def = True
        d_def = rtype in _VEHICLE_TYPES

    # Explicit OSM overrides
    foot_tag = str(t.get("foot", "")).lower()
    if foot_tag in ("no", "private"):
        w_def = False
    elif foot_tag in ("yes", "designated", "permissive"):
        w_def = True

    bike_tag = str(t.get("bicycle", "")).lower()
    if bike_tag in ("no", "dismount", "private"):
        b_def = False
    elif bike_tag in ("yes", "designated", "permissive") and rtype != "steps":
        b_def = True

    mv_tag = str(t.get("motor_vehicle", "")).lower()
    if mv_tag in ("no", "private"):
        d_def = False
    elif mv_tag in ("yes", "designated"):
        d_def = True

    return (
        bool(walkable) if walkable is not None else w_def,
        bool(bikeable) if bikeable is not None else b_def,
        bool(drivable) if drivable is not None else d_def,
    )


def _snap_key(x: float, y: float, grid: float = 1.0) -> tuple[int, int]:
    return (int(round(x / grid)), int(round(y / grid)))


def _extract_segments(geom: Any) -> list[LineString]:
    if geom is None or geom.is_empty:
        return []
    if isinstance(geom, LineString):
        return [geom] if geom.length > 0.1 else []
    if isinstance(geom, MultiLineString):
        return [g for g in geom.geoms if g.length > 0.1]
    if hasattr(geom, "geoms"):
        out: list[LineString] = []
        for g in geom.geoms:
            out.extend(_extract_segments(g))
        return out
    return []


def _build_obstacles(
    scene: dict[str, Any],
) -> tuple[list[tuple[str, Polygon, Polygon]], list[tuple[str, Polygon, Polygon]]]:
    """Return (building_obstacles, water_obstacles) as (id, poly, shrunk_poly) tuples.

    Underground structures (layer=-1), construction metro boxes, and open gate arches
    (`gate_struct:*`) are excluded from surface pedestrian blocking.
    """
    bldg_obs: list[tuple[str, Polygon, Polygon]] = []
    for b in scene.get("buildings") or []:
        bid = str(b.get("id") or "")
        tags = b.get("tags") or {}
        if tags.get("layer") == "-1" or tags.get("building") == "construction":
            continue
        if bid.startswith("gate_struct:"):
            continue
        ring = b.get("polygon") or []
        if len(ring) < 3:
            continue
        poly = Polygon(ring)
        if not poly.is_valid:
            poly = poly.buffer(0)
        if isinstance(poly, Polygon) and not poly.is_empty:
            shrunk = poly.buffer(-0.2)
            bldg_obs.append((bid, poly, shrunk if not shrunk.is_empty else poly))

    water_obs: list[tuple[str, Polygon, Polygon]] = []
    for w in scene.get("water") or []:
        wid = str(w.get("id") or "")
        ring = w.get("polygon") or []
        if len(ring) < 3:
            continue
        poly = Polygon(ring)
        if not poly.is_valid:
            poly = poly.buffer(0)
        if isinstance(poly, Polygon) and not poly.is_empty:
            shrunk = poly.buffer(-0.2)
            water_obs.append((wid, poly, shrunk if not shrunk.is_empty else poly))

    return bldg_obs, water_obs


def _segment_is_unobstructed(
    seg: LineString,
    bldg_obs: list[tuple[str, Polygon, Polygon]],
    water_obs: list[tuple[str, Polygon, Polygon]],
    ignore_building_id: str | None = None,
    ignore_water_id: str | None = None,
    min_cross_m: float = 0.2,
) -> bool:
    """Return True iff `seg` does not cut through any surface building or water body."""
    if seg.length < 0.05:
        return True
    s_minx, s_miny, s_maxx, s_maxy = seg.bounds
    for bid, _, shrunk in bldg_obs:
        if bid == ignore_building_id:
            continue
        b_minx, b_miny, b_maxx, b_maxy = shrunk.bounds
        if s_maxx < b_minx or s_minx > b_maxx or s_maxy < b_miny or s_miny > b_maxy:
            continue
        inter = seg.intersection(shrunk)
        if not inter.is_empty and inter.length > min_cross_m:
            return False
    for wid, _, shrunk in water_obs:
        if wid == ignore_water_id:
            continue
        w_minx, w_miny, w_maxx, w_maxy = shrunk.bounds
        if s_maxx < w_minx or s_minx > w_maxx or s_maxy < w_miny or s_miny > w_maxy:
            continue
        inter = seg.intersection(shrunk)
        if not inter.is_empty and inter.length > min_cross_m:
            return False
    return True


def _split_polyline_at_distances(
    coords: list[list[float]],
    split_dists: list[tuple[float, list[float]]],
) -> list[list[list[float]]]:
    """Split a 2D polyline `coords` at sorted (distance_along_line, exact_point) locations."""
    if not split_dists:
        return [coords]
    # Cumulative distances of original vertices
    cum = [0.0]
    for i in range(1, len(coords)):
        cum.append(cum[-1] + math.hypot(coords[i][0] - coords[i - 1][0], coords[i][1] - coords[i - 1][1]))

    pieces: list[list[list[float]]] = []
    cur_pts: list[list[float]] = [coords[0]]
    v_idx = 1
    for dist_val, pt in split_dists:
        while v_idx < len(coords) and cum[v_idx] < dist_val - 1e-6:
            cur_pts.append(coords[v_idx])
            v_idx += 1
        if math.hypot(cur_pts[-1][0] - pt[0], cur_pts[-1][1] - pt[1]) > 1e-4:
            cur_pts.append(pt)
        if len(cur_pts) >= 2:
            pieces.append(cur_pts)
        cur_pts = [pt]
        # Skip original vertex if it coincides with split point
        while v_idx < len(coords) and cum[v_idx] <= dist_val + 1e-6:
            v_idx += 1

    while v_idx < len(coords):
        if math.hypot(cur_pts[-1][0] - coords[v_idx][0], cur_pts[-1][1] - coords[v_idx][1]) > 1e-4:
            cur_pts.append(coords[v_idx])
        v_idx += 1
    if len(cur_pts) >= 2:
        pieces.append(cur_pts)
    return pieces


def _polyline_length(pts: list[list[float]]) -> float:
    total = 0.0
    for i in range(1, len(pts)):
        total += math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
    return round(total, 3)


def _road_preference_penalty(road_type: str) -> float:
    if road_type in ("footway", "pedestrian", "path"):
        return 0.0
    if road_type in ("cycleway", "steps"):
        return 0.5
    if road_type in ("service", "unclassified", "residential", "living_street"):
        return 1.2
    return 2.0


def build_routing_graph(scene: dict[str, Any], snap_tol_m: float = 1.0) -> dict[str, Any]:
    """Build v0.4 routing_graph strictly matching docs/03-data-contracts.md.

    - Preserves road permissions (walkable / bikeable / drivable) and bridge/tunnel metadata.
    - Excludes non-walkable & non-bikeable roads (e.g., motorways, access=no) from campus routing.
    - Nodes all road centerlines at intersections/T-junctions via shapely.ops.unary_union.
    - Bridges nearby disconnected subgraphs (<= 12m) ONLY when the bridge is 100% unobstructed
      by buildings and water; marks synthetic bridges with `is_synthetic: True`.
    - Projects every landmark's verified/boundary entrance onto the nearest unobstructed walkable
      road edge and dynamically splits edges (`kind: "entrance_snap"`), recording `landmark_nodes`.
    """
    roads = scene.get("roads") or []
    raw_lines: list[dict[str, Any]] = []
    for r in roads:
        pts = r.get("line") or []
        if len(pts) < 2:
            continue
        rtype = str(r.get("type", "default"))
        rtags = r.get("tags") if isinstance(r.get("tags"), dict) else {}
        walkable, bikeable, drivable = infer_road_permissions(
            rtype,
            rtags,
            r.get("walkable"),
            r.get("bikeable"),
            r.get("drivable"),
        )
        # Exclude motorways / access=no ways that neither pedestrians nor cyclists may use
        if not walkable and not bikeable:
            continue
        ln = LineString(pts)
        if ln.length < 0.1:
            continue
        raw_lines.append(
            {
                "ln": ln,
                "bounds": ln.bounds,
                "name": r.get("name"),
                "type": rtype,
                "walkable": walkable,
                "bikeable": bikeable,
                "drivable": drivable,
                "bridge": str(rtags.get("bridge", "")).lower() == "yes",
                "tunnel": bool(rtags.get("tunnel")) or str(rtags.get("layer", "")) == "-1",
                "confidence": str(r.get("confidence") or "high"),
            }
        )

    if not raw_lines:
        return {"nodes": [], "edges": [], "landmark_nodes": []}

    bldg_obs, water_obs = _build_obstacles(scene)

    # Step 1: Topological noding at all crossings and T-junctions
    noded_geom = unary_union([item["ln"] for item in raw_lines])
    segments = _extract_segments(noded_geom)

    def find_road_meta(seg: LineString) -> dict[str, Any]:
        mid = seg.interpolate(0.5, normalized=True)
        mx, my = mid.x, mid.y
        best_d = 1e9
        best_item = raw_lines[0]
        for item in raw_lines:
            minx, miny, maxx, maxy = item["bounds"]
            if mx < minx - 2.0 or mx > maxx + 2.0 or my < miny - 2.0 or my > maxy + 2.0:
                continue
            d = item["ln"].distance(mid)
            if d < best_d:
                best_d = d
                best_item = item
                if d < 0.05:
                    break
        return best_item

    # Step 2: Build snapped nodes and raw edges
    key_to_idx: dict[tuple[int, int], int] = {}
    node_coords: list[list[float]] = []

    def get_or_add_node(x: float, y: float) -> int:
        k = _snap_key(x, y, snap_tol_m)
        if k in key_to_idx:
            return key_to_idx[k]
        idx = len(node_coords)
        key_to_idx[k] = idx
        node_coords.append([round(float(x), 3), round(float(y), 3)])
        return idx

    raw_edges: list[dict[str, Any]] = []
    adj: dict[int, list[int]] = defaultdict(list)

    for seg in segments:
        coords = list(seg.coords)
        if len(coords) < 2:
            continue
        u = get_or_add_node(coords[0][0], coords[0][1])
        v = get_or_add_node(coords[-1][0], coords[-1][1])
        if u == v:
            continue
        length_m = round(float(seg.length), 3)
        if length_m < 0.1:
            continue
        meta = find_road_meta(seg)
        pts = [[round(float(x), 3), round(float(y), 3)] for x, y in coords]
        pts[0] = node_coords[u]
        pts[-1] = node_coords[v]
        raw_edges.append(
            {
                "u": u,
                "v": v,
                "length": length_m,
                "road_type": meta["type"],
                "name": meta["name"],
                "bidirectional": True,
                "walkable": meta["walkable"],
                "bikeable": meta["bikeable"],
                "drivable": meta["drivable"],
                "bridge": meta["bridge"],
                "tunnel": meta["tunnel"],
                "is_synthetic": False,
                "confidence": meta["confidence"],
                "coords": pts,
            }
        )
        adj[u].append(v)
        adj[v].append(u)

    # Step 3: Connected components with STRICT obstacle-checked bridging (<= 12m)
    def get_components() -> list[set[int]]:
        visited: set[int] = set()
        comps: list[set[int]] = []
        for nid in range(len(node_coords)):
            if nid in visited or not adj[nid]:
                continue
            comp: set[int] = set()
            q = deque([nid])
            visited.add(nid)
            while q:
                cur = q.popleft()
                comp.add(cur)
                for nxt in adj[cur]:
                    if nxt not in visited:
                        visited.add(nxt)
                        q.append(nxt)
            comps.append(comp)
        comps.sort(key=len, reverse=True)
        return comps

    comps = get_components()
    if len(comps) > 1:
        main_comp = set(comps[0])
        for comp in comps[1:]:
            best_pair: tuple[int, int] | None = None
            best_d = 12.0
            for u in comp:
                ux, uy = node_coords[u]
                for v in main_comp:
                    vx, vy = node_coords[v]
                    if abs(ux - vx) > best_d or abs(uy - vy) > best_d:
                        continue
                    d = math.hypot(ux - vx, uy - vy)
                    if d < best_d:
                        cand_seg = LineString([node_coords[u], node_coords[v]])
                        if _segment_is_unobstructed(cand_seg, bldg_obs, water_obs):
                            best_d = d
                            best_pair = (u, v)
            if best_pair is not None:
                u, v = best_pair
                raw_edges.append(
                    {
                        "u": u,
                        "v": v,
                        "length": round(best_d, 3),
                        "road_type": "footway",
                        "name": None,
                        "bidirectional": True,
                        "walkable": True,
                        "bikeable": False,
                        "drivable": False,
                        "bridge": False,
                        "tunnel": False,
                        "is_synthetic": True,
                        "confidence": "medium",
                        "coords": [node_coords[u], node_coords[v]],
                    }
                )
                adj[u].append(v)
                adj[v].append(u)
                main_comp.update(comp)
        comps = get_components()

    main_nodes = comps[0] if comps else set()

    # Re-index nodes and edges to the main connected component
    old_to_new: dict[int, str] = {}
    nodes_out: list[dict[str, Any]] = []
    for old_idx in sorted(main_nodes):
        nid = f"n{len(nodes_out)}"
        old_to_new[old_idx] = nid
        nodes_out.append({"id": nid, "pos": node_coords[old_idx], "kind": "road"})

    edges_out: list[dict[str, Any]] = []
    for e in raw_edges:
        if e["u"] not in old_to_new or e["v"] not in old_to_new:
            continue
        eid = f"e{len(edges_out)}"
        edges_out.append(
            {
                "id": eid,
                "from": old_to_new[e["u"]],
                "to": old_to_new[e["v"]],
                "length": e["length"],
                "road_type": e["road_type"],
                "name": e["name"],
                "bidirectional": e["bidirectional"],
                "walkable": e["walkable"],
                "bikeable": e["bikeable"],
                "drivable": e["drivable"],
                "bridge": e["bridge"],
                "tunnel": e["tunnel"],
                "is_synthetic": e["is_synthetic"],
                "confidence": e["confidence"],
                "coords": e["coords"],
            }
        )

    # Step 4: Entrance projection onto nearest unobstructed walkable road edge + dynamic edge splitting
    landmark_nodes = _attach_entrances_and_split_edges(
        scene, nodes_out, edges_out, bldg_obs, water_obs
    )

    # Lakes are labeled at the water centroid. Publish the shoreline access
    # already chosen in landmark_nodes onto landmarks[].entrances so consumers
    # that start from the landmark geometry do not draw an access line across water.
    lm_by_id = {str(lm.get("id")): lm for lm in (scene.get("landmarks") or [])}
    for rec in landmark_nodes:
        if rec.get("category") != "lake" or not rec.get("access_valid"):
            continue
        lm = lm_by_id.get(str(rec.get("landmark_id")))
        ep = rec.get("entrance_pos")
        if lm is None or not isinstance(ep, list) or len(ep) < 2:
            continue
        shore = {
            "id": rec.get("entrance_id") or f"{rec.get('landmark_id')}#ent:shore",
            "name": f"{rec.get('name') or '湖泊'}岸线接入点",
            "position": [round(float(ep[0]), 3), round(float(ep[1]), 3)],
            "type": "shoreline",
            "walkable": True,
            "bikeable": False,
            "confidence": rec.get("confidence") or "medium",
            "source": "shoreline_access",
            "node_id": rec.get("node_id"),
        }
        lm["entrances"] = [shore]

    return {
        "nodes": nodes_out,
        "edges": edges_out,
        "landmark_nodes": landmark_nodes,
    }


def _attach_entrances_and_split_edges(
    scene: dict[str, Any],
    nodes_out: list[dict[str, Any]],
    edges_out: list[dict[str, Any]],
    bldg_obs: list[tuple[str, Polygon, Polygon]],
    water_obs: list[tuple[str, Polygon, Polygon]],
    endpoint_snap_tol_m: float = 1.5,
    max_search_dist_m: float = 80.0,
) -> list[dict[str, Any]]:
    """Project landmark/building entrances onto nearest unobstructed walkable road edge,
    dynamically splitting edges as needed, and populate `landmark_nodes` + `buildings[].entrances`.
    """
    if not nodes_out or not edges_out:
        return []

    bldgs_by_id = {b["id"]: b for b in (scene.get("buildings") or []) if b.get("id")}
    water_by_name: dict[str, dict[str, Any]] = {}
    for w in scene.get("water") or []:
        wn = w.get("name")
        if wn:
            prev = water_by_name.get(wn)
            cur_area = Polygon(w["polygon"]).area if len(w.get("polygon") or []) >= 3 else 0.0
            if prev is None or cur_area > prev["_area"]:
                water_by_name[wn] = {**w, "_area": cur_area}

    node_pos_by_id = {n["id"]: n["pos"] for n in nodes_out}
    walkable_edges: list[tuple[int, dict[str, Any], LineString]] = []
    for idx, e in enumerate(edges_out):
        if not e.get("walkable", True):
            continue
        ls = LineString(e["coords"])
        if ls.length >= 0.1:
            walkable_edges.append((idx, e, ls))

    # Pending splits per original edge index: list of (dist_along_edge, exact_pt, assignment_idx)
    edge_splits: dict[int, list[tuple[float, list[float], int]]] = defaultdict(list)
    landmark_nodes: list[dict[str, Any]] = []

    for lm in scene.get("landmarks") or []:
        lm_id = str(lm.get("id") or "")
        lm_name = str(lm.get("name") or "")
        lm_cat = str(lm.get("category") or "landmark")
        lm_pos = lm.get("position") or [0.0, 0.0, 0.0]
        lx, ly = float(lm_pos[0]), float(lm_pos[1])
        lz = float(lm_pos[2]) if len(lm_pos) > 2 else 0.0
        bid = lm.get("building_id")
        b = bldgs_by_id.get(bid) if bid else None

        ignore_bid = bid if (b and lm_cat != "gate") else None
        ignore_wid: str | None = None

        # Choose candidate source geometry for entrance projection
        source_geoms: list[tuple[Any, str, str | None, str]] = []
        # Each tuple: (geom, source_tag, existing_entrance_id, confidence_base)
        if lm_cat == "gate":
            source_geoms.append((Point(lx, ly), "gate_passage", f"{bid or lm_id}#ent:gate", "high"))
        elif lm_cat == "lake":
            w_match = water_by_name.get(lm_name)
            if w_match and len(w_match.get("polygon") or []) >= 3:
                ignore_wid = str(w_match.get("id"))
                source_geoms.append((Polygon(w_match["polygon"]).exterior, "shoreline_access", f"{lm_id}#ent:shore", "medium"))
            else:
                source_geoms.append((Point(lx, ly), "landmark_point", f"{lm_id}#ent:0", "low"))
        elif b is not None:
            # Priority 1: verified OSM entrance nodes already on building
            for ent in b.get("entrances") or []:
                epos = ent.get("position")
                if isinstance(epos, (list, tuple)) and len(epos) >= 2 and ent.get("walkable", True):
                    source_geoms.append(
                        (
                            Point(float(epos[0]), float(epos[1])),
                            str(ent.get("source") or "osm_entrance"),
                            str(ent.get("id") or f"{bid}#ent:0"),
                            str(ent.get("confidence") or "high"),
                        )
                    )
            # Priority 2: building exterior boundary facing nearest unobstructed walkable road edge
            b_poly = Polygon(b["polygon"])
            source_geoms.append((b_poly.exterior, "boundary_projection", None, "medium"))
        else:
            source_geoms.append((Point(lx, ly), "landmark_point", f"{lm_id}#ent:0", "low"))

        best_cand: tuple[float, float, int, dict[str, Any], LineString, list[float], list[float], str, str | None, str] | None = None
        for geom, src_tag, existing_eid, conf_base in source_geoms:
            # Give verified OSM entrance a slight priority bonus (-1.0m) if unobstructed
            osm_bonus = -1.0 if src_tag == "osm_entrance" else 0.0
            for e_idx, e, ls in walkable_edges:
                d = geom.distance(ls)
                if d > max_search_dist_m:
                    continue
                p_ent, p_road = nearest_points(geom, ls)
                seg = LineString([p_ent, p_road])
                if not _segment_is_unobstructed(
                    seg, bldg_obs, water_obs, ignore_building_id=ignore_bid, ignore_water_id=ignore_wid
                ):
                    continue
                score = d + _road_preference_penalty(e["road_type"]) + osm_bonus
                # 教学楼8 sits on the east column of the teaching cluster.
                # Calibration notes the west column (教1/3/5/7) and east column
                # (教2/4/6/8) flank a central north-south corridor. The nearest
                # road contact is on the east facade, which sends routes around
                # the outer side. Prefer an unobstructed contact on the west,
                # corridor-facing facade when one exists. Do not override a
                # verified OSM entrance node.
                if (
                    b is not None
                    and str(b.get("name") or "") == "教学楼8"
                    and src_tag != "osm_entrance"
                ):
                    cx = float(Polygon(b["polygon"]).centroid.x)
                    if float(p_ent.x) > cx:
                        score += 100.0
                if best_cand is None or score < best_cand[0]:
                    best_cand = (
                        score,
                        d,
                        e_idx,
                        e,
                        ls,
                        [round(float(p_ent.x), 3), round(float(p_ent.y), 3)],
                        [round(float(p_road.x), 3), round(float(p_road.y), 3)],
                        src_tag,
                        existing_eid,
                        conf_base,
                    )

        if best_cand is None:
            # No unobstructed road edge found within max_search_dist_m -> mark unverified, do NOT fabricate crossing
            nearest_n = min(nodes_out, key=lambda n: math.hypot(n["pos"][0] - lx, n["pos"][1] - ly))
            nd = round(math.hypot(nearest_n["pos"][0] - lx, nearest_n["pos"][1] - ly), 2)
            landmark_nodes.append(
                {
                    "landmark_id": lm_id,
                    "building_id": bid,
                    "name": lm_name,
                    "category": lm_cat,
                    "entrance_id": None,
                    "entrance_pos": [round(lx, 3), round(ly, 3)],
                    "node_id": nearest_n["id"],
                    "access_distance_m": nd,
                    "snap_dist_m": nd,
                    "access_line": [[round(lx, 3), round(ly, 3)], nearest_n["pos"]],
                    "access_valid": False,
                    "confidence": "unverified",
                    "position": [round(lx, 3), round(ly, 3), round(lz, 3)],
                }
            )
            continue

        _, d_m, e_idx, e, ls, ent_pt, road_pt, src_tag, existing_eid, conf_base = best_cand
        d_m = round(float(d_m), 2)
        if src_tag == "boundary_projection" and d_m <= 2.0:
            src_tag = "boundary_road_contact"
            conf = "high"
        elif src_tag in ("osm_entrance", "gate_passage"):
            conf = "high"
        elif d_m <= 25.0:
            conf = "medium"
        else:
            conf = "low"

        # West-side access of 教学楼8 is a geometric choice toward the central
        # corridor footway. There is no official or photo-verified door, so do
        # not label it as a verified entrance or confidence high.
        if (
            b is not None
            and str(b.get("name") or "") == "教学楼8"
            and src_tag != "osm_entrance"
        ):
            src_tag = "geometric_inference"
            conf = "low"

        # Record entrance on building & landmark
        ent_id = existing_eid
        if b is not None:
            b_ents = b.setdefault("entrances", [])
            if ent_id is None:
                # Reuse existing entrance if within 2m
                reused = None
                for ex in b_ents:
                    ep = ex.get("position")
                    if ep and math.hypot(ep[0] - ent_pt[0], ep[1] - ent_pt[1]) <= 2.0:
                        reused = ex
                        break
                if reused is not None:
                    ent_id = reused["id"]
                else:
                    ent_id = f"{bid}#ent:{len(b_ents)}"
                    b_ents.append(
                        {
                            "id": ent_id,
                            "name": f"{b.get('name') or lm_name}入口",
                            "position": ent_pt,
                            "type": "main",
                            "walkable": True,
                            "bikeable": lm_cat == "gate",
                            "confidence": conf,
                            "source": src_tag,
                        }
                    )
        elif ent_id is None:
            ent_id = f"{lm_id}#ent:0"

        lm_eids = lm.setdefault("entrance_ids", [])
        if ent_id and ent_id not in lm_eids:
            lm_eids.append(ent_id)

        # Check if road_pt is close to edge endpoints u or v
        u_id, v_id = e["from"], e["to"]
        u_pos, v_pos = node_pos_by_id[u_id], node_pos_by_id[v_id]
        du = math.hypot(road_pt[0] - u_pos[0], road_pt[1] - u_pos[1])
        dv = math.hypot(road_pt[0] - v_pos[0], road_pt[1] - v_pos[1])

        assign_idx = len(landmark_nodes)
        chosen_node_id: str | None = None
        final_road_pt = road_pt

        if du <= endpoint_snap_tol_m and du <= dv:
            # Verify endpoint access line is also unobstructed
            if _segment_is_unobstructed(
                LineString([ent_pt, u_pos]), bldg_obs, water_obs, ignore_building_id=ignore_bid, ignore_water_id=ignore_wid
            ):
                chosen_node_id = u_id
                final_road_pt = u_pos
        elif dv <= endpoint_snap_tol_m:
            if _segment_is_unobstructed(
                LineString([ent_pt, v_pos]), bldg_obs, water_obs, ignore_building_id=ignore_bid, ignore_water_id=ignore_wid
            ):
                chosen_node_id = v_id
                final_road_pt = v_pos

        if chosen_node_id is None:
            dist_along = float(ls.project(Point(road_pt[0], road_pt[1])))
            edge_splits[e_idx].append((dist_along, road_pt, assign_idx))

        access_dist = round(math.hypot(ent_pt[0] - final_road_pt[0], ent_pt[1] - final_road_pt[1]), 2)
        landmark_nodes.append(
            {
                "landmark_id": lm_id,
                "building_id": bid,
                "name": lm_name,
                "category": lm_cat,
                "entrance_id": ent_id,
                "entrance_pos": ent_pt,
                "node_id": chosen_node_id or "",
                "access_distance_m": access_dist,
                "snap_dist_m": access_dist,
                "access_line": [ent_pt, final_road_pt],
                "access_valid": True,
                "confidence": conf,
                "position": [round(lx, 3), round(ly, 3), round(lz, 3)],
            }
        )

    # Apply dynamic edge splits cleanly
    if edge_splits:
        new_edges: list[dict[str, Any]] = []
        for idx, e in enumerate(edges_out):
            if idx not in edge_splits:
                new_edges.append(e)
                continue
            raw_splits = sorted(edge_splits[idx], key=lambda item: item[0])
            # Merge split points within 1.0m of each other on the same edge
            merged: list[tuple[float, list[float], str, list[int]]] = []
            for d_val, pt, assign_idx in raw_splits:
                if merged and abs(d_val - merged[-1][0]) <= 1.0:
                    merged[-1][3].append(assign_idx)
                else:
                    nid = f"n{len(nodes_out)}"
                    nodes_out.append({"id": nid, "pos": pt, "kind": "entrance_snap"})
                    merged.append((d_val, pt, nid, [assign_idx]))

            split_pts = [(d_val, pt) for d_val, pt, _, _ in merged]
            pieces = _split_polyline_at_distances(e["coords"], split_pts)
            chain_nodes = [e["from"]] + [nid for _, _, nid, _ in merged] + [e["to"]]

            # Bind landmark_nodes to their newly inserted entrance_snap nodes
            for _, pt, nid, assign_list in merged:
                for a_idx in assign_list:
                    lm_rec = landmark_nodes[a_idx]
                    lm_rec["node_id"] = nid
                    ep = lm_rec["entrance_pos"]
                    lm_rec["access_line"] = [ep, pt]
                    ad = round(math.hypot(ep[0] - pt[0], ep[1] - pt[1]), 2)
                    lm_rec["access_distance_m"] = ad
                    lm_rec["snap_dist_m"] = ad

            if len(pieces) != len(chain_nodes) - 1:
                # Fallback safety: connect chain straight if degenerate polyline
                pieces = [
                    [
                        (next(n["pos"] for n in nodes_out if n["id"] == chain_nodes[i])),
                        (next(n["pos"] for n in nodes_out if n["id"] == chain_nodes[i + 1])),
                    ]
                    for i in range(len(chain_nodes) - 1)
                ]

            for seg_i, pts in enumerate(pieces):
                sub_e = dict(e)
                sub_e["from"] = chain_nodes[seg_i]
                sub_e["to"] = chain_nodes[seg_i + 1]
                sub_e["coords"] = pts
                sub_e["length"] = max(0.1, _polyline_length(pts))
                new_edges.append(sub_e)

        # Re-number edge IDs sequentially so there are no duplicates
        edges_out.clear()
        for idx, e in enumerate(new_edges):
            e["id"] = f"e{idx}"
            edges_out.append(e)

    return landmark_nodes


def _edge_weight_multiplier(road_type: str, mode: str) -> float:
    if mode == "walk":
        if road_type in ("footway", "pedestrian", "path"):
            return 1.0
        if road_type in ("cycleway", "steps", "living_street", "service", "unclassified", "residential"):
            return 1.02
        return 1.15
    if mode == "bike":
        if road_type == "cycleway":
            return 1.0
        if road_type in ("unclassified", "residential", "service", "tertiary", "living_street"):
            return 1.05
        return 1.15
    return 1.0


def shortest_path_v3(
    routing_graph: dict[str, Any],
    start_id: str,
    end_id: str,
    mode: str = "walk",
) -> tuple[float, list[str]] | None:
    """Compute mode-aware A* shortest path distance (m) and node sequence."""
    node_pos: dict[str, list[float]] = {
        n["id"]: n["pos"] for n in (routing_graph.get("nodes") or [])
    }
    if start_id not in node_pos or end_id not in node_pos:
        return None

    adj: dict[str, list[tuple[str, float, float]]] = defaultdict(list)
    for e in routing_graph.get("edges") or []:
        if mode == "walk" and not e.get("walkable", True):
            continue
        if mode == "bike" and not e.get("bikeable", e.get("road_type") != "steps"):
            continue
        if mode == "drive" and not e.get("drivable", False):
            continue
        u, v, phys_len = e["from"], e["to"], float(e["length"])
        cost = phys_len * _edge_weight_multiplier(str(e.get("road_type", "default")), mode)
        adj[u].append((v, cost, phys_len))
        if e.get("bidirectional", True):
            adj[v].append((u, cost, phys_len))

    gx, gy = node_pos[end_id][0], node_pos[end_id][1]

    def h(nid: str) -> float:
        px, py = node_pos[nid]
        return math.hypot(px - gx, py - gy)

    g_cost: dict[str, float] = {start_id: 0.0}
    phys_dist: dict[str, float] = {start_id: 0.0}
    prev: dict[str, str] = {}
    pq: list[tuple[float, float, str]] = [(h(start_id), 0.0, start_id)]

    while pq:
        _, g, u = heapq.heappop(pq)
        if g > g_cost.get(u, 1e18) + 1e-9:
            continue
        if u == end_id:
            break
        for v, cost, plen in adj[u]:
            ng = g + cost
            if ng < g_cost.get(v, 1e18):
                g_cost[v] = ng
                phys_dist[v] = phys_dist[u] + plen
                prev[v] = u
                heapq.heappush(pq, (ng + h(v), ng, v))

    if end_id not in phys_dist:
        return None
    seq = [end_id]
    cur = end_id
    while cur != start_id:
        cur = prev[cur]
        seq.append(cur)
    seq.reverse()
    return round(phys_dist[end_id], 1), seq


def to_road_graph_json(scene: dict[str, Any], routing_graph: dict[str, Any]) -> dict[str, Any]:
    """Convert v0.4 routing_graph to standalone road_graph.json per docs/03-data-contracts.md."""
    nodes = [
        {
            "id": n["id"],
            "x": n["pos"][0],
            "y": n["pos"][1],
            "z": float(n.get("z", 0.0)),
            "in_main": True,
            "kind": str(n.get("kind") or "road"),
        }
        for n in routing_graph.get("nodes") or []
    ]
    edges = [
        {
            "id": e["id"],
            "u": e["from"],
            "v": e["to"],
            "length_m": e["length"],
            "road_type": e["road_type"],
            "name": e["name"],
            "walkable": bool(e.get("walkable", True)),
            "bikeable": bool(e.get("bikeable", e.get("road_type") != "steps")),
            "drivable": bool(e.get("drivable", e["road_type"] in _VEHICLE_TYPES)),
            "bridge": bool(e.get("bridge", False)),
            "tunnel": bool(e.get("tunnel", False)),
            "is_synthetic": bool(e.get("is_synthetic", False)),
            "confidence": str(e.get("confidence") or "high"),
            "geometry": e["coords"],
        }
        for e in routing_graph.get("edges") or []
    ]
    landmark_nodes = list(routing_graph.get("landmark_nodes") or [])
    if not landmark_nodes and nodes:
        # Backward-compat fallback if build_routing_graph was not used
        for lm in scene.get("landmarks") or []:
            pos = lm.get("position") or [0.0, 0.0, 0.0]
            lx, ly = float(pos[0]), float(pos[1])
            best_n = min(nodes, key=lambda n: math.hypot(n["x"] - lx, n["y"] - ly))
            d = round(math.hypot(best_n["x"] - lx, best_n["y"] - ly), 2)
            landmark_nodes.append(
                {
                    "landmark_id": lm.get("id"),
                    "building_id": lm.get("building_id"),
                    "name": lm.get("name"),
                    "category": lm.get("category"),
                    "entrance_id": None,
                    "entrance_pos": [round(lx, 3), round(ly, 3)],
                    "node_id": best_n["id"],
                    "access_distance_m": d,
                    "snap_dist_m": d,
                    "access_line": [[round(lx, 3), round(ly, 3)], [best_n["x"], best_n["y"]]],
                    "access_valid": True,
                    "confidence": "low",
                    "position": [round(lx, 3), round(ly, 3), round(float(pos[2]) if len(pos) > 2 else 0.0, 3)],
                }
            )

    return {
        "schema_version": "0.4",
        "scene_id": scene.get("name"),
        "scene_name": scene.get("name"),
        "crs": scene.get("crs"),
        "walk_speed_mps": WALK_SPEED_MPS,
        "bike_speed_mps": BIKE_SPEED_MPS,
        "stats": {
            "node_count": len(nodes),
            "edge_count": len(edges),
            "entrance_snap_nodes": sum(1 for n in nodes if n["kind"] == "entrance_snap"),
            "synthetic_edges": sum(1 for e in edges if e["is_synthetic"]),
            "main_component_nodes": len(nodes),
            "main_component_ratio": 1.0 if nodes else 0.0,
            "component_count": 1 if nodes else 0,
        },
        "nodes": nodes,
        "edges": edges,
        "landmark_nodes": landmark_nodes,
    }
