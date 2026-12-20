"""Scene exporter: ENU (Z-up) -> Y-up conversion and glTF 2.0 (GLB/glTF) + OBJ/MTL output."""

from __future__ import annotations

import json
import struct
from pathlib import Path
from typing import Any

import numpy as np

from .scene import CATEGORIES, MeshItem, SceneMeshes


# PBR baseColorFactor (linear RGBA), metallicFactor, roughnessFactor per category
CATEGORY_MATERIALS: dict[str, dict[str, Any]] = {
    "buildings": {
        "name": "mat_buildings",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.85, 0.82, 0.76, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.85,
        },
        "doubleSided": False,
    },
    "roads": {
        "name": "mat_roads",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.28, 0.29, 0.31, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.92,
        },
        "doubleSided": False,
    },
    "water": {
        "name": "mat_water",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.16, 0.45, 0.68, 1.0],
            "metallicFactor": 0.05,
            "roughnessFactor": 0.25,
        },
        "doubleSided": False,
    },
    "green": {
        "name": "mat_green",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.34, 0.56, 0.30, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.95,
        },
        "doubleSided": False,
    },
}


def enu_to_yup(vertices: np.ndarray) -> np.ndarray:
    """Convert ENU Z-up coordinates to glTF Y-up right-handed coordinates.

    (x_gltf, y_gltf, z_gltf) = (x_enu, z_enu, -y_enu)
    """
    v = np.asarray(vertices, dtype=np.float32)
    out = np.empty_like(v)
    out[:, 0] = v[:, 0]
    out[:, 1] = v[:, 2]
    out[:, 2] = -v[:, 1]
    return out


def _prepare_flat_shaded(
    vertices: np.ndarray,
    faces: np.ndarray,
    up_axis: str,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Transform coordinates if needed and expand triangles for crisp per-face normals."""
    v = enu_to_yup(vertices) if up_axis == "y" else np.asarray(vertices, dtype=np.float32)
    f = np.asarray(faces, dtype=np.uint32)

    tri_v = v[f]  # (M, 3, 3)
    e1 = tri_v[:, 1] - tri_v[:, 0]
    e2 = tri_v[:, 2] - tri_v[:, 0]
    fn = np.cross(e1, e2)
    norms = np.linalg.norm(fn, axis=1, keepdims=True)
    valid = norms[:, 0] > 1e-8
    tri_v = tri_v[valid]
    fn = fn[valid] / norms[valid]

    num_tris = len(tri_v)
    positions = tri_v.reshape(-1, 3).astype(np.float32)
    normals = np.repeat(fn, 3, axis=0).astype(np.float32)
    indices = np.arange(num_tris * 3, dtype=np.uint32)
    return positions, normals, indices


def _build_gltf_payload(
    meshes: SceneMeshes,
    up_axis: str = "y",
    bin_uri: str | None = None,
) -> tuple[dict[str, Any], bytes]:
    """Assemble glTF 2.0 JSON object and aligned binary buffer."""
    bin_chunks: list[bytes] = []
    bin_offset = 0

    def append_bytes(data: bytes) -> tuple[int, int]:
        nonlocal bin_offset
        pad = (4 - (len(data) % 4)) % 4
        offset = bin_offset
        bin_chunks.append(data)
        if pad:
            bin_chunks.append(b"\x00" * pad)
        bin_offset += len(data) + pad
        return offset, len(data)

    buffer_views: list[dict[str, Any]] = []
    accessors: list[dict[str, Any]] = []
    gltf_meshes: list[dict[str, Any]] = []
    materials = [CATEGORY_MATERIALS[c] for c in CATEGORIES]
    mat_index = {c: i for i, c in enumerate(CATEGORIES)}

    # Reserve nodes 0..3 for category group parents
    nodes: list[dict[str, Any]] = [{"name": cat, "children": []} for cat in CATEGORIES]
    cat_node_idx = {cat: i for i, cat in enumerate(CATEGORIES)}

    by_cat = meshes.by_category()
    for cat in CATEGORIES:
        for item in by_cat[cat]:
            positions, normals, indices = _prepare_flat_shaded(item.vertices, item.faces, up_axis)
            if len(positions) == 0 or len(indices) == 0:
                continue

            # POSITION
            pos_bytes = positions.tobytes()
            pos_off, pos_len = append_bytes(pos_bytes)
            pos_bv = len(buffer_views)
            buffer_views.append(
                {
                    "buffer": 0,
                    "byteOffset": pos_off,
                    "byteLength": pos_len,
                    "target": 34962,  # ARRAY_BUFFER
                }
            )
            pos_acc = len(accessors)
            accessors.append(
                {
                    "bufferView": pos_bv,
                    "componentType": 5126,  # FLOAT
                    "count": int(len(positions)),
                    "type": "VEC3",
                    "min": [float(x) for x in positions.min(axis=0)],
                    "max": [float(x) for x in positions.max(axis=0)],
                }
            )

            # NORMAL
            nrm_bytes = normals.tobytes()
            nrm_off, nrm_len = append_bytes(nrm_bytes)
            nrm_bv = len(buffer_views)
            buffer_views.append(
                {
                    "buffer": 0,
                    "byteOffset": nrm_off,
                    "byteLength": nrm_len,
                    "target": 34962,
                }
            )
            nrm_acc = len(accessors)
            accessors.append(
                {
                    "bufferView": nrm_bv,
                    "componentType": 5126,
                    "count": int(len(normals)),
                    "type": "VEC3",
                }
            )

            # INDICES
            use_u16 = len(positions) <= 65535
            idx_arr = indices.astype(np.uint16) if use_u16 else indices.astype(np.uint32)
            idx_bytes = idx_arr.tobytes()
            idx_off, idx_len = append_bytes(idx_bytes)
            idx_bv = len(buffer_views)
            buffer_views.append(
                {
                    "buffer": 0,
                    "byteOffset": idx_off,
                    "byteLength": idx_len,
                    "target": 34963,  # ELEMENT_ARRAY_BUFFER
                }
            )
            idx_acc = len(accessors)
            accessors.append(
                {
                    "bufferView": idx_bv,
                    "componentType": 5123 if use_u16 else 5125,
                    "count": int(len(idx_arr)),
                    "type": "SCALAR",
                }
            )

            mesh_idx = len(gltf_meshes)
            gltf_meshes.append(
                {
                    "name": item.id,
                    "primitives": [
                        {
                            "attributes": {"POSITION": pos_acc, "NORMAL": nrm_acc},
                            "indices": idx_acc,
                            "material": mat_index[cat],
                            "mode": 4,  # TRIANGLES
                        }
                    ],
                }
            )

            node_idx = len(nodes)
            extras = dict(item.properties)
            nodes.append(
                {
                    "name": item.id,
                    "mesh": mesh_idx,
                    "extras": extras,
                }
            )
            nodes[cat_node_idx[cat]]["children"].append(node_idx)

    # Remove empty "children" lists to keep glTF strictly valid (glTF 2.0 disallows empty children arrays)
    for node in nodes:
        if "children" in node and not node["children"]:
            del node["children"]

    bin_data = b"".join(bin_chunks)
    buffer_entry: dict[str, Any] = {"byteLength": len(bin_data)}
    if bin_uri is not None:
        buffer_entry["uri"] = bin_uri

    gltf: dict[str, Any] = {
        "asset": {
            "version": "2.0",
            "generator": "campus3d 0.1.0",
        },
        "scene": 0,
        "scenes": [
            {
                "name": meshes.scene_name,
                "nodes": [0, 1, 2, 3],
                "extras": {
                    "origin": meshes.origin,
                    "bounds": meshes.bounds,
                    "up_axis": up_axis,
                },
            }
        ],
        "nodes": nodes,
        "materials": materials,
        "meshes": gltf_meshes,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [buffer_entry] if len(bin_data) > 0 else [],
    }
    return gltf, bin_data


def _write_glb(gltf: dict[str, Any], bin_data: bytes, out_path: Path) -> None:
    json_bytes = json.dumps(gltf, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    json_pad = (4 - (len(json_bytes) % 4)) % 4
    json_chunk = json_bytes + (b" " * json_pad)

    bin_pad = (4 - (len(bin_data) % 4)) % 4
    bin_chunk = bin_data + (b"\x00" * bin_pad)

    total_length = 12 + 8 + len(json_chunk) + (8 + len(bin_chunk) if len(bin_chunk) > 0 else 0)
    header = struct.pack("<4sII", b"glTF", 2, total_length)
    with open(out_path, "wb") as f:
        f.write(header)
        f.write(struct.pack("<I4s", len(json_chunk), b"JSON"))
        f.write(json_chunk)
        if len(bin_chunk) > 0:
            f.write(struct.pack("<I4s", len(bin_chunk), b"BIN\x00"))
            f.write(bin_chunk)


def _write_obj(meshes: SceneMeshes, out_dir: Path, up_axis: str = "z", stem: str | None = None) -> list[str]:
    stem = stem or meshes.scene_name
    obj_path = out_dir / f"{stem}.obj"
    mtl_path = out_dir / f"{stem}.mtl"

    # Write MTL
    mtl_lines = ["# campus3d MTL material library\n"]
    for cat in CATEGORIES:
        rgba = CATEGORY_MATERIALS[cat]["pbrMetallicRoughness"]["baseColorFactor"]
        mtl_lines.append(f"newmtl mat_{cat}\n")
        mtl_lines.append(f"Kd {rgba[0]:.4f} {rgba[1]:.4f} {rgba[2]:.4f}\n")
        mtl_lines.append("Ka 0.1000 0.1000 0.1000\n")
        mtl_lines.append("Ks 0.0500 0.0500 0.0500\n")
        mtl_lines.append("Ns 10.0\n\n")
    with open(mtl_path, "w", encoding="utf-8") as f:
        f.writelines(mtl_lines)

    # Write OBJ
    obj_lines = [
        f"# campus3d OBJ export (up_axis={up_axis}, unit=meter)\n",
        f"mtllib {mtl_path.name}\n",
    ]
    v_offset = 1
    n_offset = 1
    by_cat = meshes.by_category()
    for cat in CATEGORIES:
        obj_lines.append(f"g {cat}\n")
        obj_lines.append(f"usemtl mat_{cat}\n")
        for item in by_cat[cat]:
            positions, normals, indices = _prepare_flat_shaded(item.vertices, item.faces, up_axis)
            if len(positions) == 0:
                continue
            obj_lines.append(f"o {cat}/{item.id}\n")
            for x, y, z in positions:
                obj_lines.append(f"v {x:.4f} {y:.4f} {z:.4f}\n")
            for nx, ny, nz in normals:
                obj_lines.append(f"vn {nx:.5f} {ny:.5f} {nz:.5f}\n")
            tris = indices.reshape(-1, 3)
            for a, b, c in tris:
                va, vb, vc = int(a) + v_offset, int(b) + v_offset, int(c) + v_offset
                na, nb, nc = int(a) + n_offset, int(b) + n_offset, int(c) + n_offset
                obj_lines.append(f"f {va}//{na} {vb}//{nb} {vc}//{nc}\n")
            v_offset += len(positions)
            n_offset += len(normals)

    with open(obj_path, "w", encoding="utf-8") as f:
        f.writelines(obj_lines)
    return [str(obj_path), str(mtl_path)]


def export(
    meshes: SceneMeshes,
    out_dir: str,
    fmt: str = "glb",
    up_axis: str | None = None,
    stem: str | None = None,
) -> list[str]:
    """Export SceneMeshes to glb, gltf, or obj (+mtl). Returns list of written file paths."""
    out_path_dir = Path(out_dir).resolve()
    out_path_dir.mkdir(parents=True, exist_ok=True)
    fmt = fmt.lower().strip()

    if fmt == "glb":
        axis = up_axis or "y"
        gltf, bin_data = _build_gltf_payload(meshes, up_axis=axis, bin_uri=None)
        glb_path = out_path_dir / f"{stem or meshes.scene_name}.glb"
        _write_glb(gltf, bin_data, glb_path)
        return [str(glb_path)]

    if fmt == "gltf":
        axis = up_axis or "y"
        file_stem = stem or meshes.scene_name
        bin_name = f"{file_stem}.bin"
        gltf, bin_data = _build_gltf_payload(meshes, up_axis=axis, bin_uri=bin_name)
        gltf_path = out_path_dir / f"{file_stem}.gltf"
        bin_path = out_path_dir / bin_name
        with open(gltf_path, "w", encoding="utf-8") as f:
            json.dump(gltf, f, ensure_ascii=False, indent=2)
        with open(bin_path, "wb") as f:
            f.write(bin_data)
        return [str(gltf_path), str(bin_path)]

    if fmt == "obj":
        axis = up_axis or "z"
        return _write_obj(meshes, out_path_dir, up_axis=axis, stem=stem)

    raise ValueError(f"Unsupported export format: {fmt!r} (expected glb, gltf, or obj)")
