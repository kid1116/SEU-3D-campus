"""Offline 3D asset validator for glTF 2.0 (.glb / .gltf) and Wavefront OBJ (.obj).

Checks:
1. File & container legality (GLB magic/version/chunks, JSON schema, buffer bounds).
2. Geometry integrity (finite vertices, valid indices, degenerate triangles).
3. Normal orientation & watertightness (signed volume > 0 for closed buildings;
   boundary edge / broken-face detection; upward normals for ground/road/water/green).
4. Coordinate scale & axis convention (glTF Y-up, OBJ Z-up by default).
5. Building 3D AABB overlap detection & category node grouping.
"""

from __future__ import annotations

import json
import struct
from collections import Counter
from pathlib import Path
from typing import Any

import numpy as np

from .scene_validator import ValidationReport


GLTF_COMPONENT_DTYPES = {
    5120: np.int8,
    5121: np.uint8,
    5122: np.int16,
    5123: np.uint16,
    5125: np.uint32,
    5126: np.float32,
}

GLTF_TYPE_COUNTS = {
    "SCALAR": 1,
    "VEC2": 2,
    "VEC3": 3,
    "VEC4": 4,
    "MAT2": 4,
    "MAT3": 9,
    "MAT4": 16,
}

EXPECTED_CATEGORIES = ("buildings", "roads", "water", "green", "boundary")


def enu_to_gltf(xyz: np.ndarray) -> np.ndarray:
    """Convert ENU (Z-up) coordinates to glTF (Y-up): (x, y, z) -> (x, z, -y)."""
    arr = np.asarray(xyz, dtype=np.float64)
    return np.stack([arr[..., 0], arr[..., 2], -arr[..., 1]], axis=-1)


def gltf_to_enu(xyz: np.ndarray) -> np.ndarray:
    """Convert glTF (Y-up) coordinates to ENU (Z-up): (x, y, z) -> (x, -z, y)."""
    arr = np.asarray(xyz, dtype=np.float64)
    return np.stack([arr[..., 0], -arr[..., 2], arr[..., 1]], axis=-1)


def _read_accessor(gltf: dict[str, Any], bin_data: bytes, accessor_idx: int) -> np.ndarray:
    acc = gltf["accessors"][accessor_idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    comp_type = acc["componentType"]
    if comp_type not in GLTF_COMPONENT_DTYPES:
        raise ValueError(f"Unsupported componentType {comp_type}")
    dtype = np.dtype(GLTF_COMPONENT_DTYPES[comp_type]).newbyteorder("<")
    n_comp = GLTF_TYPE_COUNTS[acc["type"]]
    count = int(acc["count"])
    offset = int(bv.get("byteOffset", 0)) + int(acc.get("byteOffset", 0))
    byte_stride = bv.get("byteStride")
    elem_size = dtype.itemsize * n_comp

    if byte_stride is None or byte_stride == elem_size:
        end = offset + count * elem_size
        if end > len(bin_data):
            raise ValueError(f"Accessor {accessor_idx} exceeds binary buffer length ({end} > {len(bin_data)})")
        arr = np.frombuffer(bin_data, dtype=dtype, count=count * n_comp, offset=offset)
        return arr.reshape((count, n_comp)) if n_comp > 1 else arr.copy()

    # Strided read
    out = np.empty((count, n_comp), dtype=dtype)
    for i in range(count):
        pos = offset + i * byte_stride
        out[i] = np.frombuffer(bin_data, dtype=dtype, count=n_comp, offset=pos)
    return out if n_comp > 1 else out[:, 0]


def _analyze_triangle_mesh(
    positions: np.ndarray,
    indices: np.ndarray,
    *,
    is_closed_solid: bool,
    up_axis: str = "y",
    area_eps: float = 1e-6,
) -> dict[str, Any]:
    """Compute geometric quality metrics for a triangle mesh."""
    tris = indices.reshape(-1, 3)
    v0 = positions[tris[:, 0]]
    v1 = positions[tris[:, 1]]
    v2 = positions[tris[:, 2]]

    cross = np.cross(v1 - v0, v2 - v0)
    areas = 0.5 * np.linalg.norm(cross, axis=1)
    degenerate_count = int(np.sum(areas < area_eps))

    # Signed volume (valid for closed solids; >0 means outward CCW normals)
    signed_volume = float(np.sum(np.einsum("ij,ij->i", v0, cross)) / 6.0)

    # Edge manifoldness & boundary (open/broken face) detection
    # Use quantized vertex positions to catch welded/unwelded boundary edges robustly
    quant = np.round(positions * 1e4).astype(np.int64)
    uniq_pts, inv = np.unique(quant, axis=0, return_inverse=True)
    _ = uniq_pts
    qtris = inv[tris]
    undirected_edges: Counter[tuple[int, int]] = Counter()
    directed_edges: Counter[tuple[int, int]] = Counter()
    for a, b, c in qtris:
        for u, v in ((int(a), int(b)), (int(b), int(c)), (int(c), int(a))):
            if u == v:
                continue
            undirected_edges[(u, v) if u < v else (v, u)] += 1
            directed_edges[(u, v)] += 1

    boundary_edges = sum(1 for cnt in undirected_edges.values() if cnt == 1)
    non_manifold_edges = sum(1 for cnt in undirected_edges.values() if cnt > 2)
    winding_conflicts = sum(
        1 for (u, v), cnt in directed_edges.items() if cnt > 1
    )

    # Upward normal check for planar ground/road/water/green layers
    up_idx = 1 if up_axis == "y" else 2
    valid_mask = areas >= area_eps
    upward_ratio = 1.0
    if np.any(valid_mask):
        normals = cross[valid_mask] / (2.0 * areas[valid_mask, None])
        upward_ratio = float(np.mean(normals[:, up_idx] > 0.0))

    return {
        "vertex_count": int(len(positions)),
        "triangle_count": int(len(tris)),
        "degenerate_triangles": degenerate_count,
        "signed_volume": signed_volume,
        "boundary_edges": int(boundary_edges),
        "non_manifold_edges": int(non_manifold_edges),
        "winding_conflicts": int(winding_conflicts),
        "upward_normal_ratio": upward_ratio,
        "bbox_min": positions.min(axis=0).tolist(),
        "bbox_max": positions.max(axis=0).tolist(),
        "is_closed_solid": is_closed_solid,
    }


def _aabb_overlap_3d(min_a: list[float], max_a: list[float], min_b: list[float], max_b: list[float], tol: float = 1e-2) -> bool:
    for k in range(3):
        if max_a[k] <= min_b[k] + tol or max_b[k] <= min_a[k] + tol:
            return False
    return True




def _segments_intersect_triangles(
    seg_p0: np.ndarray,
    seg_p1: np.ndarray,
    tri_v0: np.ndarray,
    tri_v1: np.ndarray,
    tri_v2: np.ndarray,
    *,
    eps: float = 1e-4,
    interior_margin: float = 1e-3,
) -> bool:
    """Return True if any segment (seg_p0->seg_p1) strictly pierces any triangle interior."""
    if len(seg_p0) == 0 or len(tri_v0) == 0:
        return False
    seg_dir = seg_p1 - seg_p0  # (S, 3)
    e1 = tri_v1 - tri_v0  # (T, 3)
    e2 = tri_v2 - tri_v0  # (T, 3)

    # Precompute AABBs for segments and triangles to prune quickly
    s_min = np.minimum(seg_p0, seg_p1)
    s_max = np.maximum(seg_p0, seg_p1)
    t_min = np.minimum(np.minimum(tri_v0, tri_v1), tri_v2)
    t_max = np.maximum(np.maximum(tri_v0, tri_v1), tri_v2)

    # Broadcast overlap matrix (S, T)
    ov = (
        (s_max[:, None, 0] >= t_min[None, :, 0] - eps)
        & (s_min[:, None, 0] <= t_max[None, :, 0] + eps)
        & (s_max[:, None, 1] >= t_min[None, :, 1] - eps)
        & (s_min[:, None, 1] <= t_max[None, :, 1] + eps)
        & (s_max[:, None, 2] >= t_min[None, :, 2] - eps)
        & (s_min[:, None, 2] <= t_max[None, :, 2] + eps)
    )
    si, ti = np.nonzero(ov)
    if len(si) == 0:
        return False

    d = seg_dir[si]
    v0 = tri_v0[ti]
    ee1 = e1[ti]
    ee2 = e2[ti]
    pvec = np.cross(d, ee2)
    det = np.einsum("ij,ij->i", ee1, pvec)
    valid = np.abs(det) > 1e-8
    if not np.any(valid):
        return False

    si = si[valid]
    det = det[valid]
    d = d[valid]
    v0 = v0[valid]
    ee1 = ee1[valid]
    ee2 = ee2[valid]
    pvec = pvec[valid]

    inv_det = 1.0 / det
    tvec = seg_p0[si] - v0
    u = np.einsum("ij,ij->i", tvec, pvec) * inv_det
    qvec = np.cross(tvec, ee1)
    v = np.einsum("ij,ij->i", d, qvec) * inv_det
    t = np.einsum("ij,ij->i", ee2, qvec) * inv_det

    # Strict interior piercing (excludes shared boundary vertices/edges/coplanar touching)
    hit = (
        (u > interior_margin)
        & (v > interior_margin)
        & (u + v < 1.0 - interior_margin)
        & (t > interior_margin)
        & (t < 1.0 - interior_margin)
    )
    return bool(np.any(hit))


def _point_strictly_inside_closed_mesh(
    point: np.ndarray,
    tri_v0: np.ndarray,
    tri_v1: np.ndarray,
    tri_v2: np.ndarray,
) -> bool:
    """Odd-even +X ray-casting test with slight irrational direction perturbation."""
    ray_dir = np.array([1.0, 0.13719, 0.07311], dtype=np.float64)
    e1 = tri_v1 - tri_v0
    e2 = tri_v2 - tri_v0
    pvec = np.cross(ray_dir[None, :], e2)
    det = np.einsum("ij,ij->i", e1, pvec)
    valid = np.abs(det) > 1e-9
    if not np.any(valid):
        return False
    inv_det = 1.0 / det[valid]
    tvec = point[None, :] - tri_v0[valid]
    u = np.einsum("ij,ij->i", tvec, pvec[valid]) * inv_det
    qvec = np.cross(tvec, e1[valid])
    v = np.einsum("ij,ij->i", np.broadcast_to(ray_dir, qvec.shape), qvec) * inv_det
    t = np.einsum("ij,ij->i", e2[valid], qvec) * inv_det
    hits = (t > 1e-4) & (u >= 0.0) & (v >= 0.0) & (u + v <= 1.0)
    return (int(np.sum(hits)) % 2) == 1


def _points_to_mesh_distance(
    points: np.ndarray,
    tri_v0: np.ndarray,
    tri_v1: np.ndarray,
    tri_v2: np.ndarray,
) -> np.ndarray:
    """Distance from each point to the closest point on any triangle."""
    pts = np.asarray(points, dtype=np.float64).reshape(-1, 3)
    if len(pts) == 0 or len(tri_v0) == 0:
        return np.full(len(pts), np.inf)
    out = np.full(len(pts), np.inf)
    # Closest-point regions, vectorized over triangles for one point at a time.
    for i, p in enumerate(pts):
        ab = tri_v1 - tri_v0
        ac = tri_v2 - tri_v0
        ap = p - tri_v0
        d1 = np.einsum("ij,ij->i", ab, ap)
        d2 = np.einsum("ij,ij->i", ac, ap)
        bp = p - tri_v1
        d3 = np.einsum("ij,ij->i", ab, bp)
        d4 = np.einsum("ij,ij->i", ac, bp)
        cp = p - tri_v2
        d5 = np.einsum("ij,ij->i", ab, cp)
        d6 = np.einsum("ij,ij->i", ac, cp)
        vc = d1 * d4 - d3 * d2
        vb = d5 * d2 - d1 * d6
        va = d3 * d6 - d5 * d4
        closest = np.empty_like(tri_v0)
        assigned = np.zeros(len(tri_v0), dtype=bool)

        mask = (d1 <= 0.0) & (d2 <= 0.0)
        closest[mask] = tri_v0[mask]
        assigned |= mask

        mask = (~assigned) & (d3 >= 0.0) & (d4 <= d3)
        closest[mask] = tri_v1[mask]
        assigned |= mask

        mask = (~assigned) & (d6 >= 0.0) & (d5 <= d6)
        closest[mask] = tri_v2[mask]
        assigned |= mask

        denom = d1 - d3
        mask = (~assigned) & (vc <= 0.0) & (d1 >= 0.0) & (d3 <= 0.0) & (np.abs(denom) > 1e-18)
        v = np.zeros(len(tri_v0))
        v[mask] = d1[mask] / denom[mask]
        closest[mask] = tri_v0[mask] + v[mask, None] * ab[mask]
        assigned |= mask

        denom = d2 - d6
        mask = (~assigned) & (vb <= 0.0) & (d2 >= 0.0) & (d6 <= 0.0) & (np.abs(denom) > 1e-18)
        w = np.zeros(len(tri_v0))
        w[mask] = d2[mask] / denom[mask]
        closest[mask] = tri_v0[mask] + w[mask, None] * ac[mask]
        assigned |= mask

        denom = (d4 - d3) + (d5 - d6)
        mask = (~assigned) & (va <= 0.0) & ((d4 - d3) >= 0.0) & ((d5 - d6) >= 0.0) & (np.abs(denom) > 1e-18)
        w = np.zeros(len(tri_v0))
        w[mask] = (d4[mask] - d3[mask]) / denom[mask]
        closest[mask] = tri_v1[mask] + w[mask, None] * (tri_v2[mask] - tri_v1[mask])
        assigned |= mask

        mask = ~assigned
        denom = va + vb + vc
        safe = mask & (np.abs(denom) > 1e-18)
        v = np.zeros(len(tri_v0))
        w = np.zeros(len(tri_v0))
        v[safe] = vb[safe] / denom[safe]
        w[safe] = vc[safe] / denom[safe]
        closest[safe] = tri_v0[safe] + ab[safe] * v[safe, None] + ac[safe] * w[safe, None]
        # Degenerate leftover triangles: fall back to the nearest vertex.
        leftover = mask & ~safe
        if np.any(leftover):
            dv = np.minimum(
                np.minimum(np.linalg.norm(tri_v0[leftover] - p, axis=1), np.linalg.norm(tri_v1[leftover] - p, axis=1)),
                np.linalg.norm(tri_v2[leftover] - p, axis=1),
            )
            out[i] = float(np.min(dv)) if len(dv) else np.inf
            if np.any(safe) or np.any(assigned):
                dist = np.linalg.norm(closest[assigned | safe] - p, axis=1)
                if len(dist):
                    out[i] = min(out[i], float(np.min(dist)))
            continue
        out[i] = float(np.min(np.linalg.norm(closest - p, axis=1)))
    return out


def _vertex_inside_beyond_boundary(
    point: np.ndarray,
    tri_v0: np.ndarray,
    tri_v1: np.ndarray,
    tri_v2: np.ndarray,
    *,
    boundary_tol: float = 1e-4,
) -> bool:
    """True only when a point is inside the mesh and not merely on its surface.

    Ray casting can count a vertex that lies on the other mesh's surface as
    strictly inside. Surface contact has zero intersection volume, so points
    within boundary_tol of the surface are treated as touching, not penetration.
    """
    if not _point_strictly_inside_closed_mesh(point, tri_v0, tri_v1, tri_v2):
        return False
    dist = float(_points_to_mesh_distance(point, tri_v0, tri_v1, tri_v2)[0])
    return dist > boundary_tol


def _mesh_pair_true_interpenetration(
    pos_a: np.ndarray,
    tris_a: np.ndarray,
    pos_b: np.ndarray,
    tris_b: np.ndarray,
    *,
    aabb_tol: float = 0.05,
) -> str:
    """Classify two 3D AABB-overlapping meshes into:
    - 'true_interpenetration': meshes genuinely penetrate each other's interior
    - 'touching_or_adjacent': AABBs overlap by <= aabb_tol or only touch at boundary
    - 'aabb_false_positive': 3D AABBs overlap but actual triangles do not intersect
    """
    min_a, max_a = pos_a.min(axis=0), pos_a.max(axis=0)
    min_b, max_b = pos_b.min(axis=0), pos_b.max(axis=0)
    overlap_depth = np.minimum(max_a, max_b) - np.maximum(min_a, min_b)
    if float(np.min(overlap_depth)) <= aabb_tol:
        return "touching_or_adjacent"

    # Extract triangles inside the intersection box of the two AABBs
    ov_min = np.maximum(min_a, min_b) - 1e-3
    ov_max = np.minimum(max_a, max_b) + 1e-3

    def _filter_tris(pos: np.ndarray, tris: np.ndarray):
        v0, v1, v2 = pos[tris[:, 0]], pos[tris[:, 1]], pos[tris[:, 2]]
        tmin = np.minimum(np.minimum(v0, v1), v2)
        tmax = np.maximum(np.maximum(v0, v1), v2)
        mask = np.all((tmax >= ov_min) & (tmin <= ov_max), axis=1)
        return v0[mask], v1[mask], v2[mask]

    av0, av1, av2 = _filter_tris(pos_a, tris_a)
    bv0, bv1, bv2 = _filter_tris(pos_b, tris_b)

    if len(av0) == 0 or len(bv0) == 0:
        # Check containment (one mesh completely inside the other without crossing edges)
        all_bv0, all_bv1, all_bv2 = pos_b[tris_b[:, 0]], pos_b[tris_b[:, 1]], pos_b[tris_b[:, 2]]
        if _point_strictly_inside_closed_mesh(pos_a.mean(axis=0), all_bv0, all_bv1, all_bv2):
            return "true_interpenetration"
        all_av0, all_av1, all_av2 = pos_a[tris_a[:, 0]], pos_a[tris_a[:, 1]], pos_a[tris_a[:, 2]]
        if _point_strictly_inside_closed_mesh(pos_b.mean(axis=0), all_av0, all_av1, all_av2):
            return "true_interpenetration"
        return "aabb_false_positive"

    # Build unique edges for candidate triangles of A and B
    edges_a_p0 = np.concatenate([av0, av1, av2], axis=0)
    edges_a_p1 = np.concatenate([av1, av2, av0], axis=0)
    if _segments_intersect_triangles(edges_a_p0, edges_a_p1, bv0, bv1, bv2):
        return "true_interpenetration"

    edges_b_p0 = np.concatenate([bv0, bv1, bv2], axis=0)
    edges_b_p1 = np.concatenate([bv1, bv2, bv0], axis=0)
    if _segments_intersect_triangles(edges_b_p0, edges_b_p1, av0, av1, av2):
        return "true_interpenetration"

    # Check if any vertex inside overlap box is strictly inside the other mesh
    cand_pts_a = pos_a[np.all((pos_a >= ov_min) & (pos_a <= ov_max), axis=1)]
    if len(cand_pts_a) > 0:
        all_bv0, all_bv1, all_bv2 = pos_b[tris_b[:, 0]], pos_b[tris_b[:, 1]], pos_b[tris_b[:, 2]]
        for pt in cand_pts_a:
            if _vertex_inside_beyond_boundary(pt, all_bv0, all_bv1, all_bv2):
                return "true_interpenetration"

    cand_pts_b = pos_b[np.all((pos_b >= ov_min) & (pos_b <= ov_max), axis=1)]
    if len(cand_pts_b) > 0:
        all_av0, all_av1, all_av2 = pos_a[tris_a[:, 0]], pos_a[tris_a[:, 1]], pos_a[tris_a[:, 2]]
        for pt in cand_pts_b:
            if _vertex_inside_beyond_boundary(pt, all_av0, all_av1, all_av2):
                return "true_interpenetration"

    # Vertices can sit on the other surface while an edge or face still enters
    # the interior. Sample edge midpoints and triangle centroids, and count a
    # hit only when the sample is inside and clearly away from the surface.
    def _interior_samples(v0: np.ndarray, v1: np.ndarray, v2: np.ndarray) -> np.ndarray:
        if len(v0) == 0:
            return np.zeros((0, 3))
        mids = np.concatenate([(v0 + v1) * 0.5, (v1 + v2) * 0.5, (v2 + v0) * 0.5], axis=0)
        cents = (v0 + v1 + v2) / 3.0
        samples = np.concatenate([mids, cents], axis=0)
        inside_box = np.all((samples >= ov_min) & (samples <= ov_max), axis=1)
        return samples[inside_box]

    all_bv0, all_bv1, all_bv2 = pos_b[tris_b[:, 0]], pos_b[tris_b[:, 1]], pos_b[tris_b[:, 2]]
    for pt in _interior_samples(av0, av1, av2):
        if _vertex_inside_beyond_boundary(pt, all_bv0, all_bv1, all_bv2):
            return "true_interpenetration"

    all_av0, all_av1, all_av2 = pos_a[tris_a[:, 0]], pos_a[tris_a[:, 1]], pos_a[tris_a[:, 2]]
    for pt in _interior_samples(bv0, bv1, bv2):
        if _vertex_inside_beyond_boundary(pt, all_av0, all_av1, all_av2):
            return "true_interpenetration"

    return "aabb_false_positive"


def _build_node_category_map(gltf: dict[str, Any]) -> dict[int, str]:
    nodes = gltf.get("nodes", [])
    cat_map: dict[int, str] = {}

    def dfs(node_idx: int, inherited_cat: str | None) -> None:
        node = nodes[node_idx]
        name = str(node.get("name", ""))
        extras = node.get("extras") or {}
        cat = inherited_cat
        if name in EXPECTED_CATEGORIES:
            cat = name
        elif isinstance(extras, dict) and extras.get("category") in EXPECTED_CATEGORIES:
            cat = extras["category"]
        if cat is not None:
            cat_map[node_idx] = cat
        for child in node.get("children", []):
            dfs(child, cat)

    scenes = gltf.get("scenes", [])
    if scenes:
        scene_idx = gltf.get("scene", 0)
        for root_idx in scenes[scene_idx].get("nodes", []):
            dfs(root_idx, None)
    else:
        for i in range(len(nodes)):
            dfs(i, None)
    return cat_map


def validate_glb_file(path: str | Path, expected_up_axis: str = "y") -> ValidationReport:
    report = ValidationReport()
    p = Path(path)
    if not p.exists():
        report.add_error(f"GLB file not found: {p}")
        return report

    raw = p.read_bytes()
    if len(raw) < 20:
        report.add_error(f"GLB file too small ({len(raw)} bytes).")
        return report

    magic, version, total_len = struct.unpack_from("<4sII", raw, 0)
    if magic != b"glTF":
        report.add_error(f"Invalid GLB magic header: {magic!r} (expected b'glTF').")
        return report
    if version != 2:
        report.add_error(f"Unsupported glTF version: {version} (expected 2).")
        return report
    if total_len != len(raw):
        report.add_error(f"GLB length mismatch: header says {total_len}, file is {len(raw)} bytes.")
        return report

    offset = 12
    gltf_json: dict[str, Any] | None = None
    bin_data = b""

    while offset + 8 <= len(raw):
        chunk_len, chunk_type = struct.unpack_from("<I4s", raw, offset)
        offset += 8
        if offset + chunk_len > len(raw):
            report.add_error(f"GLB chunk {chunk_type!r} truncated.")
            return report
        chunk_bytes = raw[offset : offset + chunk_len]
        offset += chunk_len
        if chunk_type == b"JSON":
            try:
                gltf_json = json.loads(chunk_bytes.decode("utf-8"))
            except Exception as exc:
                report.add_error(f"Invalid JSON chunk in GLB: {exc}")
                return report
        elif chunk_type == b"BIN\x00":
            bin_data = chunk_bytes

    if gltf_json is None:
        report.add_error("GLB missing JSON chunk.")
        return report

    return _validate_gltf_structure(gltf_json, bin_data, expected_up_axis=expected_up_axis, report=report)


def _validate_gltf_structure(
    gltf: dict[str, Any],
    bin_data: bytes,
    *,
    expected_up_axis: str = "y",
    report: ValidationReport | None = None,
) -> ValidationReport:
    report = report or ValidationReport()

    asset = gltf.get("asset", {})
    if not str(asset.get("version", "")).startswith("2."):
        report.add_error(f"glTF asset.version must be 2.x, got {asset.get('version')!r}.")

    nodes = gltf.get("nodes", [])
    meshes = gltf.get("meshes", [])
    if not meshes:
        report.add_error("glTF contains no meshes.")
        return report

    node_cat_map = _build_node_category_map(gltf)
    categories_present = set(node_cat_map.values())
    total_vertices = 0
    total_triangles = 0
    total_degenerate = 0
    meshes_with_uv = 0
    building_prim_count = 0
    building_uv_prim_count = 0
    total_boundary_edges_buildings = 0
    flipped_buildings = 0
    flipped_ground_meshes = 0
    building_aabbs: list[tuple[str, str, list[float], list[float], np.ndarray, np.ndarray]] = []
    global_min = np.array([np.inf, np.inf, np.inf], dtype=np.float64)
    global_max = np.array([-np.inf, -np.inf, -np.inf], dtype=np.float64)

    for node_idx, node in enumerate(nodes):
        if "mesh" not in node:
            continue
        mesh_idx = node["mesh"]
        mesh = meshes[mesh_idx]
        node_name = str(node.get("name", f"node_{node_idx}"))
        cat = node_cat_map.get(node_idx, "unknown")
        is_building = cat == "buildings"

        for prim_idx, prim in enumerate(mesh.get("primitives", [])):
            attrs = prim.get("attributes", {})
            if "POSITION" not in attrs:
                report.add_error(f"Node '{node_name}' primitive {prim_idx} missing POSITION attribute.")
                continue
            try:
                pos = _read_accessor(gltf, bin_data, attrs["POSITION"]).astype(np.float64)
            except Exception as exc:
                report.add_error(f"Node '{node_name}' failed to read POSITION: {exc}")
                continue

            if pos.ndim != 2 or pos.shape[1] != 3 or len(pos) == 0:
                report.add_error(f"Node '{node_name}' invalid POSITION shape {pos.shape}.")
                continue
            if not np.all(np.isfinite(pos)):
                report.add_error(f"Node '{node_name}' contains NaN or Inf vertex positions.")
                continue

            has_uv = "TEXCOORD_0" in attrs
            if has_uv:
                try:
                    uv = _read_accessor(gltf, bin_data, attrs["TEXCOORD_0"]).astype(np.float64)
                    if uv.ndim != 2 or uv.shape[1] != 2 or len(uv) != len(pos) or not np.all(np.isfinite(uv)):
                        report.add_error(f"Node '{node_name}' has invalid or non-finite TEXCOORD_0 UV data.")
                    else:
                        meshes_with_uv += 1
                        if is_building:
                            building_uv_prim_count += 1
                except Exception as exc:
                    report.add_error(f"Node '{node_name}' failed to read TEXCOORD_0: {exc}")
            if is_building:
                building_prim_count += 1

            if "indices" in prim:
                try:
                    indices = _read_accessor(gltf, bin_data, prim["indices"]).astype(np.int64).ravel()
                except Exception as exc:
                    report.add_error(f"Node '{node_name}' failed to read indices: {exc}")
                    continue
                if len(indices) % 3 != 0:
                    report.add_error(f"Node '{node_name}' index count {len(indices)} not divisible by 3.")
                    continue
                if indices.min() < 0 or indices.max() >= len(pos):
                    report.add_error(f"Node '{node_name}' has out-of-range vertex index.")
                    continue
            else:
                if len(pos) % 3 != 0:
                    report.add_error(f"Node '{node_name}' non-indexed vertex count {len(pos)} not divisible by 3.")
                    continue
                indices = np.arange(len(pos), dtype=np.int64)

            stats = _analyze_triangle_mesh(
                pos,
                indices,
                is_closed_solid=is_building,
                up_axis=expected_up_axis,
            )
            total_vertices += stats["vertex_count"]
            total_triangles += stats["triangle_count"]
            total_degenerate += stats["degenerate_triangles"]

            global_min = np.minimum(global_min, np.array(stats["bbox_min"]))
            global_max = np.maximum(global_max, np.array(stats["bbox_max"]))

            if stats["degenerate_triangles"] > 0:
                report.add_warning(
                    f"Node '{node_name}' has {stats['degenerate_triangles']} degenerate triangles."
                )

            if is_building:
                if stats["boundary_edges"] > 0:
                    total_boundary_edges_buildings += stats["boundary_edges"]
                    report.add_error(
                        f"Building '{node_name}' has {stats['boundary_edges']} open boundary edges (broken/non-watertight mesh)."
                    )
                if stats["signed_volume"] <= 0:
                    flipped_buildings += 1
                    report.add_error(
                        f"Building '{node_name}' has non-positive signed volume ({stats['signed_volume']:.3f}); normals may be inverted."
                    )
                if stats["winding_conflicts"] > 0:
                    report.add_error(
                        f"Building '{node_name}' has {stats['winding_conflicts']} inconsistent edge windings."
                    )
                parent_key = str((node.get("extras") or {}).get("parent_id") or node_name)
                building_aabbs.append((parent_key, node_name, stats["bbox_min"], stats["bbox_max"], pos, indices.reshape(-1, 3)))
            elif cat in ("roads", "water", "green"):
                if stats["upward_normal_ratio"] < 0.99:
                    flipped_ground_meshes += 1
                    report.add_error(
                        f"Ground feature '{node_name}' ({cat}) has downward-facing triangles "
                        f"(upward_ratio={stats['upward_normal_ratio']:.3f})."
                    )

    # Check 3D AABB overlaps between buildings and classify true interpenetration vs AABB false positives
    overlap_3d = 0
    pair_classification: dict[tuple[str, str], str] = {}
    severity_rank = {"aabb_false_positive": 0, "touching_or_adjacent": 1, "true_interpenetration": 2}
    for i in range(len(building_aabbs)):
        name_a, _node_a, min_a, max_a, pos_a, tris_a = building_aabbs[i]
        for j in range(i + 1, len(building_aabbs)):
            name_b, _node_b, min_b, max_b, pos_b, tris_b = building_aabbs[j]
            if name_a != name_b and _aabb_overlap_3d(min_a, max_a, min_b, max_b):
                overlap_3d += 1
                pair_key = (name_a, name_b) if name_a < name_b else (name_b, name_a)
                # Only upgrade classification if not already proven true_interpenetration
                if pair_classification.get(pair_key) != "true_interpenetration":
                    cls = _mesh_pair_true_interpenetration(pos_a, tris_a, pos_b, tris_b)
                    prev = pair_classification.get(pair_key)
                    if prev is None or severity_rank[cls] > severity_rank[prev]:
                        pair_classification[pair_key] = cls
                report.add_warning(f"3D AABB overlap between buildings '{name_a}' and '{name_b}'.")

    true_interpenetration_pairs = sorted(
        k for k, v in pair_classification.items() if v == "true_interpenetration"
    )
    touching_pairs = sorted(
        k for k, v in pair_classification.items() if v == "touching_or_adjacent"
    )
    aabb_false_positive_pairs = sorted(
        k for k, v in pair_classification.items() if v == "aabb_false_positive"
    )

    span = (global_max - global_min) if np.all(np.isfinite(global_min)) else np.zeros(3)
    if np.all(np.isfinite(global_min)) and max(span[0], span[2]) < 1.0:
        report.add_error(f"Scene horizontal span {span.tolist()} < 1m; possible degree/scale error.")

    report.metrics = {
        "node_count": len(nodes),
        "mesh_count": len(meshes),
        "vertex_count": total_vertices,
        "triangle_count": total_triangles,
        "degenerate_triangles": total_degenerate,
        "building_boundary_edges": total_boundary_edges_buildings,
        "flipped_buildings": flipped_buildings,
        "flipped_ground_meshes": flipped_ground_meshes,
        "building_3d_aabb_overlaps": overlap_3d,
        "building_aabb_overlap_unique_pairs": len(pair_classification),
        "building_true_interpenetration_pairs": len(true_interpenetration_pairs),
        "building_touching_pairs": len(touching_pairs),
        "building_aabb_false_positive_pairs": len(aabb_false_positive_pairs),
        "building_true_interpenetration_examples": [f"{a} <-> {b}" for a, b in true_interpenetration_pairs[:20]],
        "meshes_with_uv": meshes_with_uv,
        "building_uv_coverage_ratio": round(building_uv_prim_count / building_prim_count, 4) if building_prim_count else 0.0,
        "categories_present": sorted(categories_present),
        "bbox_min": global_min.tolist() if np.all(np.isfinite(global_min)) else None,
        "bbox_max": global_max.tolist() if np.all(np.isfinite(global_max)) else None,
    }
    return report


def validate_obj_file(path: str | Path, expected_up_axis: str = "z") -> ValidationReport:
    """Validate a Wavefront OBJ file (defaults to ENU Z-up per docs/03-data-contracts.md)."""
    report = ValidationReport()
    p = Path(path)
    if not p.exists():
        report.add_error(f"OBJ file not found: {p}")
        return report

    vertices: list[tuple[float, float, float]] = []
    faces_by_group: dict[str, list[tuple[int, int, int]]] = {}
    current_group = "default"

    for lineno, raw_line in enumerate(p.read_text(encoding="utf-8", errors="replace").splitlines(), start=1):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        parts = line.split()
        cmd = parts[0]
        if cmd == "v":
            if len(parts) < 4:
                report.add_error(f"OBJ line {lineno}: malformed vertex '{line}'.")
                continue
            try:
                x, y, z = float(parts[1]), float(parts[2]), float(parts[3])
            except ValueError:
                report.add_error(f"OBJ line {lineno}: non-numeric vertex '{line}'.")
                continue
            if not (np.isfinite(x) and np.isfinite(y) and np.isfinite(z)):
                report.add_error(f"OBJ line {lineno}: NaN/Inf vertex.")
                continue
            vertices.append((x, y, z))
        elif cmd in ("o", "g") and len(parts) >= 2:
            current_group = parts[1]
        elif cmd == "f":
            if len(parts) < 4:
                report.add_error(f"OBJ line {lineno}: face with fewer than 3 vertices.")
                continue
            v_idxs: list[int] = []
            for tok in parts[1:]:
                idx_str = tok.split("/")[0]
                idx = int(idx_str)
                idx = idx - 1 if idx > 0 else len(vertices) + idx
                if idx < 0 or idx >= len(vertices):
                    report.add_error(f"OBJ line {lineno}: vertex index {idx_str} out of range.")
                    v_idxs = []
                    break
                v_idxs.append(idx)
            # Fan-triangulate polygons with >3 vertices
            for k in range(1, len(v_idxs) - 1):
                faces_by_group.setdefault(current_group, []).append((v_idxs[0], v_idxs[k], v_idxs[k + 1]))

    if not vertices:
        report.add_error("OBJ contains no vertices.")
        return report

    pos = np.asarray(vertices, dtype=np.float64)
    total_tris = 0
    total_degen = 0
    for grp, tris_list in faces_by_group.items():
        if not tris_list:
            continue
        idx_arr = np.asarray(tris_list, dtype=np.int64).ravel()
        # Slice only vertices referenced by this group so np.unique does not reprocess global vertices
        used_verts, local_idx = np.unique(idx_arr, return_inverse=True)
        local_pos = pos[used_verts]
        is_building = grp.startswith("buildings") or "building" in grp.lower()
        stats = _analyze_triangle_mesh(local_pos, local_idx, is_closed_solid=is_building, up_axis=expected_up_axis)
        total_tris += stats["triangle_count"]
        total_degen += stats["degenerate_triangles"]
        if is_building and stats["boundary_edges"] > 0:
            report.add_error(f"OBJ group '{grp}' has {stats['boundary_edges']} open boundary edges.")
        if is_building and stats["signed_volume"] <= 0:
            report.add_error(f"OBJ group '{grp}' has non-positive signed volume ({stats['signed_volume']:.3f}).")

    report.metrics = {
        "vertex_count": len(vertices),
        "triangle_count": total_tris,
        "group_count": len(faces_by_group),
        "degenerate_triangles": total_degen,
        "bbox_min": pos.min(axis=0).tolist(),
        "bbox_max": pos.max(axis=0).tolist(),
    }
    return report
