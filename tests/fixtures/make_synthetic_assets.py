"""Generate minimal valid synthetic GLB (Y-up) and OBJ (Z-up) assets from a campus_scene.json
for offline validator & benchmark self-testing."""

from __future__ import annotations

import json
import struct
from pathlib import Path
from typing import Any

import numpy as np

from validators.mesh_validator import enu_to_gltf


def _extrude_rect_enu(poly: list[list[float]], z0: float, z1: float) -> tuple[np.ndarray, np.ndarray]:
    """Extrude a CCW convex quad in ENU Z-up into a watertight outward-normal triangle mesh."""
    pts = [(float(p[0]), float(p[1])) for p in poly]
    if len(pts) >= 2 and pts[0] == pts[-1]:
        pts = pts[:-1]
    assert len(pts) == 4, "Synthetic fixture helper expects 4-vertex rectangles"
    # Ensure CCW in XY
    area2 = sum(pts[i][0] * pts[(i + 1) % 4][1] - pts[(i + 1) % 4][0] * pts[i][1] for i in range(4))
    if area2 < 0:
        pts = list(reversed(pts))

    bottom = [[x, y, z0] for x, y in pts]
    top = [[x, y, z1] for x, y in pts]
    verts = np.asarray(bottom + top, dtype=np.float32)

    # Bottom face (normal -Z): CW when viewed from +Z -> (0,3,2), (0,2,1)
    # Top face (normal +Z): CCW when viewed from +Z -> (4,5,6), (4,6,7)
    # Side faces (outward): for edge i -> j = (i+1)%4: (i, j, j+4), (i, j+4, i+4)
    tris: list[tuple[int, int, int]] = [
        (0, 3, 2),
        (0, 2, 1),
        (4, 5, 6),
        (4, 6, 7),
    ]
    for i in range(4):
        j = (i + 1) % 4
        tris.append((i, j, j + 4))
        tris.append((i, j + 4, i + 4))
    return verts, np.asarray(tris, dtype=np.uint32)


def _planar_rect_enu(poly: list[list[float]], z: float) -> tuple[np.ndarray, np.ndarray]:
    pts = [(float(p[0]), float(p[1])) for p in poly]
    if len(pts) >= 2 and pts[0] == pts[-1]:
        pts = pts[:-1]
    assert len(pts) == 4
    area2 = sum(pts[i][0] * pts[(i + 1) % 4][1] - pts[(i + 1) % 4][0] * pts[i][1] for i in range(4))
    if area2 < 0:
        pts = list(reversed(pts))
    verts = np.asarray([[x, y, z] for x, y in pts], dtype=np.float32)
    tris = np.asarray([(0, 1, 2), (0, 2, 3)], dtype=np.uint32)
    return verts, tris


def _road_strip_enu(line: list[list[float]], width: float, z: float = 0.05) -> tuple[np.ndarray, np.ndarray]:
    """Buffer a straight polyline into simple upward-facing quads in ENU Z-up."""
    verts: list[list[float]] = []
    tris: list[tuple[int, int, int]] = []
    half = width * 0.5
    for i in range(len(line) - 1):
        x0, y0 = float(line[i][0]), float(line[i][1])
        x1, y1 = float(line[i + 1][0]), float(line[i + 1][1])
        dx, dy = x1 - x0, y1 - y0
        length = float(np.hypot(dx, dy))
        if length < 1e-6:
            continue
        nx, ny = -dy / length * half, dx / length * half
        base = len(verts)
        verts.extend([
            [x0 - nx, y0 - ny, z],
            [x1 - nx, y1 - ny, z],
            [x1 + nx, y1 + ny, z],
            [x0 + nx, y0 + ny, z],
        ])
        tris.extend([(base, base + 1, base + 2), (base, base + 2, base + 3)])
    return np.asarray(verts, dtype=np.float32), np.asarray(tris, dtype=np.uint32)


def build_synthetic_glb_and_obj(
    scene: dict[str, Any],
    glb_out: Path,
    obj_out: Path,
    *,
    flip_first_building: bool = False,
    drop_first_building_top: bool = False,
) -> None:
    defaults = scene["defaults"]
    bin_chunks: list[bytes] = []
    buffer_views: list[dict[str, Any]] = []
    accessors: list[dict[str, Any]] = []
    meshes: list[dict[str, Any]] = []
    nodes: list[dict[str, Any]] = []
    cat_children: dict[str, list[int]] = {"buildings": [], "roads": [], "water": [], "green": []}

    obj_lines: list[str] = ["# Synthetic ENU Z-up OBJ for campus-3d offline regression"]
    obj_v_offset = 1

    def _pad4(b: bytes) -> bytes:
        rem = len(b) % 4
        return b if rem == 0 else b + b"\x00" * (4 - rem)

    def _add_mesh(cat: str, fid: str, name: str | None, verts_enu: np.ndarray, tris: np.ndarray) -> None:
        nonlocal obj_v_offset
        # Write OBJ (ENU Z-up)
        obj_lines.append(f"g {cat}_{fid}")
        for vx, vy, vz in verts_enu:
            obj_lines.append(f"v {vx:.4f} {vy:.4f} {vz:.4f}")
        for a, b, c in tris:
            obj_lines.append(f"f {int(a) + obj_v_offset} {int(b) + obj_v_offset} {int(c) + obj_v_offset}")
        obj_v_offset += len(verts_enu)

        # Convert to glTF Y-up
        verts_gltf = enu_to_gltf(verts_enu).astype(np.float32)
        idx_u32 = tris.astype(np.uint32).ravel()

        cur_offset = sum(len(c) for c in bin_chunks)
        v_bytes = _pad4(verts_gltf.tobytes())
        bin_chunks.append(v_bytes)
        v_bv = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": cur_offset, "byteLength": len(verts_gltf.tobytes()), "target": 34962})

        v_acc = len(accessors)
        accessors.append({
            "bufferView": v_bv,
            "componentType": 5126,
            "count": int(len(verts_gltf)),
            "type": "VEC3",
            "min": verts_gltf.min(axis=0).tolist(),
            "max": verts_gltf.max(axis=0).tolist(),
        })

        cur_offset = sum(len(c) for c in bin_chunks)
        i_bytes = _pad4(idx_u32.tobytes())
        bin_chunks.append(i_bytes)
        i_bv = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": cur_offset, "byteLength": len(idx_u32.tobytes()), "target": 34963})

        i_acc = len(accessors)
        accessors.append({
            "bufferView": i_bv,
            "componentType": 5125,
            "count": int(len(idx_u32)),
            "type": "SCALAR",
        })

        mesh_idx = len(meshes)
        meshes.append({"name": fid, "primitives": [{"attributes": {"POSITION": v_acc}, "indices": i_acc}]})
        node_idx = len(nodes)
        nodes.append({"name": fid, "mesh": mesh_idx, "extras": {"category": cat, "id": fid, "name": name}})
        cat_children[cat].append(node_idx)

    for idx, b in enumerate(scene["buildings"]):
        h = b.get("height")
        if h is None:
            levels = b.get("levels")
            h = (levels * defaults["level_height"]) if levels else defaults["building_height"]
        z0 = float(b.get("min_height") or 0.0)
        verts, tris = _extrude_rect_enu(b["polygon"], z0, z0 + float(h))
        if idx == 0 and flip_first_building:
            tris = tris[:, [0, 2, 1]]
        if idx == 0 and drop_first_building_top:
            tris = np.delete(tris, [2, 3], axis=0)
        _add_mesh("buildings", b["id"], b.get("name"), verts, tris)

    for r in scene["roads"]:
        w = r.get("width") or defaults["road_width"].get(r["type"], defaults["road_width"]["default"])
        verts, tris = _road_strip_enu(r["line"], float(w), z=0.05)
        _add_mesh("roads", r["id"], r.get("name"), verts, tris)

    for w_feat in scene["water"]:
        verts, tris = _planar_rect_enu(w_feat["polygon"], z=0.01)
        _add_mesh("water", w_feat["id"], w_feat.get("name"), verts, tris)

    for g_feat in scene["green"]:
        verts, tris = _planar_rect_enu(g_feat["polygon"], z=0.02)
        _add_mesh("green", g_feat["id"], g_feat.get("name"), verts, tris)

    root_nodes: list[int] = []
    for cat, children in cat_children.items():
        grp_idx = len(nodes)
        nodes.append({"name": cat, "children": children})
        root_nodes.append(grp_idx)

    bin_blob = b"".join(bin_chunks)
    gltf = {
        "asset": {"version": "2.0", "generator": "campus3d-test-fixture"},
        "scene": 0,
        "scenes": [{"name": scene["name"], "nodes": root_nodes}],
        "nodes": nodes,
        "meshes": meshes,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{"byteLength": len(bin_blob)}],
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4 != 0:
        json_bytes += b" "
    while len(bin_blob) % 4 != 0:
        bin_blob += b"\x00"

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    glb = bytearray()
    glb += struct.pack("<4sII", b"glTF", 2, total_len)
    glb += struct.pack("<I4s", len(json_bytes), b"JSON") + json_bytes
    glb += struct.pack("<I4s", len(bin_blob), b"BIN\x00") + bin_blob

    glb_out.parent.mkdir(parents=True, exist_ok=True)
    glb_out.write_bytes(bytes(glb))
    obj_out.parent.mkdir(parents=True, exist_ok=True)
    obj_out.write_text("\n".join(obj_lines) + "\n", encoding="utf-8")
