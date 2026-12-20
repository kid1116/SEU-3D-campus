"""Offline topology & shortest-path validator for v0.3 routing_graph."""

from __future__ import annotations

import heapq
import math
from collections import defaultdict
from typing import Any

from .scene_validator import ValidationReport


def _polyline_length(coords: list[list[float]]) -> float:
    total = 0.0
    for a, b in zip(coords, coords[1:]):
        total += math.hypot(float(b[0]) - float(a[0]), float(b[1]) - float(a[1]))
    return total


def build_adjacency(graph: dict[str, Any]) -> dict[str, list[tuple[str, float, str]]]:
    adj: dict[str, list[tuple[str, float, str]]] = defaultdict(list)
    for e in graph.get("edges", []):
        u, v = e["from"], e["to"]
        w = float(e["length"])
        eid = e["id"]
        adj[u].append((v, w, eid))
        if e.get("bidirectional", True):
            adj[v].append((u, w, eid))
    return adj


def dijkstra(adj: dict[str, list[tuple[str, float, str]]], start: str) -> dict[str, float]:
    dist: dict[str, float] = {start: 0.0}
    pq: list[tuple[float, str]] = [(0.0, start)]
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist.get(u, math.inf):
            continue
        for v, w, _ in adj.get(u, ()):
            nd = d + w
            if nd < dist.get(v, math.inf):
                dist[v] = nd
                heapq.heappush(pq, (nd, v))
    return dist


def shortest_path(
    graph: dict[str, Any],
    start: str,
    goal: str,
) -> tuple[float, list[str]] | None:
    adj = build_adjacency(graph)
    dist: dict[str, float] = {start: 0.0}
    prev: dict[str, str] = {}
    pq: list[tuple[float, str]] = [(0.0, start)]
    while pq:
        d, u = heapq.heappop(pq)
        if u == goal:
            path = [u]
            while u in prev:
                u = prev[u]
                path.append(u)
            path.reverse()
            return d, path
        if d > dist.get(u, math.inf):
            continue
        for v, w, _ in adj.get(u, ()):
            nd = d + w
            if nd < dist.get(v, math.inf):
                dist[v] = nd
                prev[v] = u
                heapq.heappush(pq, (nd, v))
    return None


def validate_routing_graph(
    scene: dict[str, Any],
    *,
    bounds_tolerance_m: float = 5.0,
    max_landmark_snap_m: float = 120.0,
    length_rel_tol: float = 0.05,
) -> ValidationReport:
    report = ValidationReport()
    graph = scene.get("routing_graph")
    if graph is None:
        report.add_error("routing_graph is missing or null.")
        return report
    if not isinstance(graph, dict):
        report.add_error("routing_graph must be an object.")
        return report

    nodes = graph.get("nodes")
    edges = graph.get("edges")
    if not isinstance(nodes, list) or not isinstance(edges, list):
        report.add_error("routing_graph must contain 'nodes' and 'edges' arrays.")
        return report
    if len(nodes) == 0 or len(edges) == 0:
        report.add_error(f"routing_graph is empty (nodes={len(nodes)}, edges={len(edges)}).")
        return report

    bounds = scene.get("bounds") or {}
    has_bounds = all(k in bounds for k in ("min_x", "min_y", "max_x", "max_y"))

    node_pos: dict[str, tuple[float, float]] = {}
    for idx, n in enumerate(nodes):
        nid = n.get("id")
        if not isinstance(nid, str) or not nid:
            report.add_error(f"routing_graph.nodes[{idx}] missing valid 'id'.")
            continue
        if nid in node_pos:
            report.add_error(f"Duplicate routing_graph node id: '{nid}'.")
            continue
        pos = n.get("pos")
        if not isinstance(pos, list) or len(pos) < 2 or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in pos[:2]):
            report.add_error(f"routing_graph node '{nid}' has invalid pos: {pos!r}.")
            continue
        x, y = float(pos[0]), float(pos[1])
        if has_bounds and (
            x < bounds["min_x"] - bounds_tolerance_m
            or x > bounds["max_x"] + bounds_tolerance_m
            or y < bounds["min_y"] - bounds_tolerance_m
            or y > bounds["max_y"] + bounds_tolerance_m
        ):
            report.add_error(f"routing_graph node '{nid}' ({x:.2f}, {y:.2f}) is outside scene bounds.")
        node_pos[nid] = (x, y)

    seen_eids: set[str] = set()
    undirected: dict[str, set[str]] = defaultdict(set)
    length_mismatches = 0

    for idx, e in enumerate(edges):
        eid = e.get("id")
        if not isinstance(eid, str) or not eid:
            report.add_error(f"routing_graph.edges[{idx}] missing valid 'id'.")
            continue
        if eid in seen_eids:
            report.add_error(f"Duplicate routing_graph edge id: '{eid}'.")
        seen_eids.add(eid)

        u, v = e.get("from"), e.get("to")
        if u not in node_pos:
            report.add_error(f"Edge '{eid}' references missing 'from' node '{u}'.")
            continue
        if v not in node_pos:
            report.add_error(f"Edge '{eid}' references missing 'to' node '{v}'.")
            continue
        if u == v:
            report.add_error(f"Edge '{eid}' is a self-loop on node '{u}'.")
            continue

        length = e.get("length")
        if not isinstance(length, (int, float)) or not math.isfinite(length) or length <= 0:
            report.add_error(f"Edge '{eid}' has invalid length: {length!r}.")
            continue

        coords = e.get("coords")
        if isinstance(coords, list) and len(coords) >= 2:
            geom_len = _polyline_length(coords)
        else:
            geom_len = math.hypot(node_pos[v][0] - node_pos[u][0], node_pos[v][1] - node_pos[u][1])

        if geom_len > 1e-3 and abs(length - geom_len) / geom_len > length_rel_tol and abs(length - geom_len) > 0.5:
            length_mismatches += 1
            report.add_error(
                f"Edge '{eid}' declared length {length:.2f}m disagrees with geometry length {geom_len:.2f}m."
            )

        undirected[u].add(v)
        undirected[v].add(u)

    # Connected components
    visited: set[str] = set()
    comp_sizes: list[int] = []
    for nid in node_pos:
        if nid in visited:
            continue
        stack = [nid]
        visited.add(nid)
        cnt = 0
        while stack:
            cur = stack.pop()
            cnt += 1
            for nxt in undirected.get(cur, ()):
                if nxt not in visited:
                    visited.add(nxt)
                    stack.append(nxt)
        comp_sizes.append(cnt)
    comp_sizes.sort(reverse=True)
    largest_ratio = (comp_sizes[0] / len(node_pos)) if (comp_sizes and node_pos) else 0.0
    if len(comp_sizes) > 1:
        report.add_warning(
            f"routing_graph has {len(comp_sizes)} connected components (largest covers {largest_ratio*100:.1f}% of nodes)."
        )
    if largest_ratio < 0.95:
        report.add_error(
            f"routing_graph main connected component covers only {largest_ratio*100:.1f}% (< 95%) of nodes."
        )

    # Landmark-to-landmark reachability check
    landmarks = scene.get("landmarks") or []
    lm_nodes: list[tuple[str, str, str, float, tuple[float, float], str]] = []
    node_items = list(node_pos.items())
    for lm in landmarks:
        pos = lm.get("position")
        if not isinstance(pos, list) or len(pos) < 2:
            continue
        lx, ly = float(pos[0]), float(pos[1])
        best_nid, best_d = min(
            ((nid, math.hypot(lx - nx, ly - ny)) for nid, (nx, ny) in node_items),
            key=lambda t: t[1],
        )
        if best_d > max_landmark_snap_m:
            report.add_warning(
                f"Landmark '{lm.get('name')}' ({lm.get('id')}) is {best_d:.1f}m from nearest routing node."
            )
        lm_nodes.append((lm.get("id", ""), lm.get("name", ""), best_nid, best_d, (lx, ly), lm.get("category", "")))

    adj = build_adjacency(graph)
    total_pairs = 0
    reachable_pairs = 0
    transit_pairs_total = 0
    transit_pairs_reachable = 0
    max_detour = 0.0
    unreachable_samples: list[str] = []

    for i, (lid_a, name_a, nid_a, _, xy_a, cat_a) in enumerate(lm_nodes):
        dists = dijkstra(adj, nid_a)
        for j in range(i + 1, len(lm_nodes)):
            lid_b, name_b, nid_b, _, xy_b, cat_b = lm_nodes[j]
            total_pairs += 1
            is_transit_pair = (cat_a == "transit") != (cat_b == "transit")
            if is_transit_pair:
                transit_pairs_total += 1
            d_path = dists.get(nid_b)
            if d_path is None or not math.isfinite(d_path):
                if len(unreachable_samples) < 5:
                    unreachable_samples.append(f"{name_a}({lid_a}) -> {name_b}({lid_b})")
            else:
                reachable_pairs += 1
                if is_transit_pair:
                    transit_pairs_reachable += 1
                euclid = math.hypot(xy_b[0] - xy_a[0], xy_b[1] - xy_a[1])
                if euclid > 100.0:
                    max_detour = max(max_detour, d_path / euclid)

    if total_pairs > 0 and reachable_pairs < total_pairs:
        report.add_error(
            f"Only {reachable_pairs}/{total_pairs} landmark pairs are reachable; examples: {unreachable_samples}"
        )

    report.metrics = {
        "node_count": len(node_pos),
        "edge_count": len(edges),
        "component_count": len(comp_sizes),
        "largest_component_ratio": round(largest_ratio, 4),
        "length_mismatches": length_mismatches,
        "landmark_pairs_total": total_pairs,
        "landmark_pairs_reachable": reachable_pairs,
        "transit_pairs_total": transit_pairs_total,
        "transit_pairs_reachable": transit_pairs_reachable,
        "max_landmark_snap_m": round(max((x[3] for x in lm_nodes), default=0.0), 2),
        "max_long_pair_detour_ratio": round(max_detour, 3),
    }
    return report
