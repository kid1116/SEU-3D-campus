"""Build a v0.3 topologically connected routing_graph from campus_scene roads."""

from __future__ import annotations

import heapq
import math
from collections import defaultdict, deque
from typing import Any

from shapely.geometry import LineString, MultiLineString
from shapely.ops import unary_union


WALK_SPEED_MPS = 1.35  # ~4.86 km/h campus walking speed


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


def build_routing_graph(scene: dict[str, Any], snap_tol_m: float = 1.0) -> dict[str, Any]:
    """Build v0.3 routing_graph strictly matching docs/03-data-contracts.md.

    - Nodes all road centerlines at intersections/T-junctions via shapely.ops.unary_union.
    - Welds endpoints within `snap_tol_m` (default 1.0m) to close minor OSM digitization gaps.
    - Bridges nearby disconnected subgraphs (<= 12m) to the main component, then keeps ONLY
      the single main connected component so every pair of nodes is 100% mutually reachable.
    """
    roads = scene.get("roads") or []
    raw_lines: list[tuple[LineString, str | None, str]] = []
    for r in roads:
        pts = r.get("line") or []
        if len(pts) < 2:
            continue
        ln = LineString(pts)
        if ln.length < 0.1:
            continue
        raw_lines.append((ln, r.get("name"), str(r.get("type", "default"))))

    if not raw_lines:
        return {"nodes": [], "edges": []}

    # Step 1: Topological noding at all crossings and T-junctions
    noded_geom = unary_union([ln for ln, _, _ in raw_lines])
    segments = _extract_segments(noded_geom)
    raw_bboxes = [(ln.bounds, ln, name, rtype) for ln, name, rtype in raw_lines]

    def find_road_meta(seg: LineString) -> tuple[str | None, str]:
        mid = seg.interpolate(0.5, normalized=True)
        mx, my = mid.x, mid.y
        best_d = 1e9
        best_meta: tuple[str | None, str] = (None, "default")
        for (minx, miny, maxx, maxy), ln, name, rtype in raw_bboxes:
            if mx < minx - 2.0 or mx > maxx + 2.0 or my < miny - 2.0 or my > maxy + 2.0:
                continue
            d = ln.distance(mid)
            if d < best_d:
                best_d = d
                best_meta = (name, rtype)
                if d < 0.05:
                    break
        return best_meta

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
        rname, rtype = find_road_meta(seg)
        pts = [[round(float(x), 3), round(float(y), 3)] for x, y in coords]
        # Align first/last coord with snapped node pos for clean polyline continuity
        pts[0] = node_coords[u]
        pts[-1] = node_coords[v]
        raw_edges.append(
            {
                "u": u,
                "v": v,
                "length": length_m,
                "road_type": rtype,
                "name": rname,
                "bidirectional": True,
                "coords": pts,
            }
        )
        adj[u].append(v)
        adj[v].append(u)

    # Step 3: Find connected components, bridge gaps <= 12m, then prune to single main component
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
                        "coords": [node_coords[u], node_coords[v]],
                    }
                )
                adj[u].append(v)
                adj[v].append(u)
                main_comp.update(comp)
        comps = get_components()

    main_nodes = comps[0] if comps else set()

    # Re-index nodes and edges cleanly to only the single main connected component
    old_to_new: dict[int, str] = {}
    nodes_out: list[dict[str, Any]] = []
    for old_idx in sorted(main_nodes):
        nid = f"n{len(nodes_out)}"
        old_to_new[old_idx] = nid
        nodes_out.append({"id": nid, "pos": node_coords[old_idx]})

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
                "coords": e["coords"],
            }
        )

    return {
        "nodes": nodes_out,
        "edges": edges_out,
    }


def shortest_path_v3(
    routing_graph: dict[str, Any],
    start_id: str,
    end_id: str,
) -> tuple[float, list[str]] | None:
    """Compute shortest path distance (m) and node sequence on v0.3 routing_graph."""
    adj: dict[str, list[tuple[str, float]]] = defaultdict(list)
    for e in routing_graph.get("edges") or []:
        u, v, w = e["from"], e["to"], float(e["length"])
        adj[u].append((v, w))
        if e.get("bidirectional", True):
            adj[v].append((u, w))

    dist: dict[str, float] = {start_id: 0.0}
    prev: dict[str, str] = {}
    pq: list[tuple[float, str]] = [(0.0, start_id)]
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist.get(u, 1e18):
            continue
        if u == end_id:
            break
        for v, w in adj[u]:
            nd = d + w
            if nd < dist.get(v, 1e18):
                dist[v] = nd
                prev[v] = u
                heapq.heappush(pq, (nd, v))
    if end_id not in dist:
        return None
    seq = [end_id]
    cur = end_id
    while cur != start_id:
        cur = prev[cur]
        seq.append(cur)
    seq.reverse()
    return round(dist[end_id], 1), seq


def to_road_graph_json(scene: dict[str, Any], routing_graph: dict[str, Any]) -> dict[str, Any]:
    """Convert v0.3 routing_graph to standalone road_graph.json format per 03-data-contracts.md."""
    nodes = [
        {"id": n["id"], "x": n["pos"][0], "y": n["pos"][1], "in_main": True}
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
            "walkable": True,
            "drivable": e["road_type"] in {"primary", "secondary", "residential", "default"},
            "geometry": e["coords"],
        }
        for e in routing_graph.get("edges") or []
    ]
    landmark_nodes: list[dict[str, Any]] = []
    for lm in scene.get("landmarks") or []:
        pos = lm.get("position") or [0.0, 0.0, 0.0]
        lx, ly = float(pos[0]), float(pos[1])
        best_n = min(nodes, key=lambda n: math.hypot(n["x"] - lx, n["y"] - ly))
        d = math.hypot(best_n["x"] - lx, best_n["y"] - ly)
        landmark_nodes.append(
            {
                "landmark_id": lm.get("id"),
                "name": lm.get("name"),
                "category": lm.get("category"),
                "node_id": best_n["id"],
                "snap_dist_m": round(d, 2),
                "position": [round(lx, 3), round(ly, 3), round(float(pos[2]) if len(pos) > 2 else 0.0, 3)],
            }
        )
    return {
        "schema_version": "0.3",
        "scene_id": scene.get("name"),
        "walk_speed_mps": WALK_SPEED_MPS,
        "stats": {
            "node_count": len(nodes),
            "edge_count": len(edges),
            "main_component_nodes": len(nodes),
            "main_component_ratio": 1.0 if nodes else 0.0,
            "component_count": 1 if nodes else 0,
        },
        "nodes": nodes,
        "edges": edges,
        "landmark_nodes": landmark_nodes,
    }
