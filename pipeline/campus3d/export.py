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

# Curated architectural PBR materials for LOD2 flagship landmarks
LANDMARK_MATERIALS: dict[str, dict[str, Any]] = {
    "stone_wall": {
        "name": "mat_stone_wall",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.82, 0.81, 0.79, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.78,
        },
        "doubleSided": False,
    },
    "plinth_granite": {
        "name": "mat_plinth_granite",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.64, 0.63, 0.60, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.86,
        },
        "doubleSided": False,
    },
    "glass_curtain": {
        "name": "mat_glass_curtain",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.13, 0.22, 0.30, 1.0],
            "metallicFactor": 0.35,
            "roughnessFactor": 0.14,
        },
        "doubleSided": False,
    },
    "roof_slate": {
        "name": "mat_roof_slate",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.20, 0.22, 0.26, 1.0],
            "metallicFactor": 0.18,
            "roughnessFactor": 0.55,
        },
        "doubleSided": False,
    },
    "roof_silver": {
        "name": "mat_roof_silver",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.76, 0.79, 0.84, 1.0],
            "metallicFactor": 0.55,
            "roughnessFactor": 0.30,
        },
        "doubleSided": False,
    },
    "rib_steel": {
        "name": "mat_rib_steel",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.34, 0.38, 0.44, 1.0],
            "metallicFactor": 0.65,
            "roughnessFactor": 0.36,
        },
        "doubleSided": False,
    },
    "colonnade_cream": {
        "name": "mat_colonnade_cream",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.88, 0.87, 0.85, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.68,
        },
        "doubleSided": False,
    },
    "bronze_accent": {
        "name": "mat_bronze_accent",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.38, 0.21, 0.10, 1.0],
            "metallicFactor": 0.58,
            "roughnessFactor": 0.42,
        },
        "doubleSided": False,
    },
    "red_brick": {
        "name": "mat_red_brick",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.68, 0.34, 0.28, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.84,
        },
        "doubleSided": False,
    },
    "concrete_wall": {
        "name": "mat_concrete_wall",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.76, 0.75, 0.73, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.82,
        },
        "doubleSided": False,
    },
    "gold_accent": {
        "name": "mat_gold_accent",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.82, 0.64, 0.22, 1.0],
            "metallicFactor": 0.86,
            "roughnessFactor": 0.24,
        },
        "doubleSided": False,
    },
    "road_asphalt": {
        "name": "mat_road_asphalt",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.24, 0.25, 0.27, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.90,
        },
        "doubleSided": False,
    },
    "road_sidewalk": {
        "name": "mat_road_sidewalk",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.68, 0.66, 0.61, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.86,
        },
        "doubleSided": False,
    },
    "road_paving_plaza": {
        "name": "mat_road_paving_plaza",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.58, 0.56, 0.51, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.88,
        },
        "doubleSided": False,
    },
    "road_curb": {
        "name": "mat_road_curb",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.76, 0.75, 0.72, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.80,
        },
        "doubleSided": False,
    },
    "road_marking_white": {
        "name": "mat_road_marking_white",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.93, 0.93, 0.91, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.78,
        },
        "doubleSided": False,
    },
    "campus_ground_transition": {
        "name": "mat_campus_ground_transition",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.36, 0.52, 0.30, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.95,
        },
        "doubleSided": False,
    },
    "road_marking_yellow": {
        "name": "mat_road_marking_yellow",
        "pbrMetallicRoughness": {
            "baseColorFactor": [0.88, 0.68, 0.14, 1.0],
            "metallicFactor": 0.0,
            "roughnessFactor": 0.78,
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
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Transform coordinates, expand triangles for crisp per-face normals, and generate 1:1 metric UVs.

    TEXCOORD_0 uses box/triplanar projection in world meters (1.0 UV unit = 1.0 m) so PBR
    textures from data/textures/ tile cleanly without stretching when repeat = 1 / tile_meters.
    """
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

    # Box-projected 1:1 metric UVs (in Y-up: x=East, y=Up, z=South; in Z-up: x=East, y=North, z=Up)
    uvs = np.empty((num_tris * 3, 2), dtype=np.float32)
    an = np.abs(normals)
    if up_axis == "y":
        horiz = an[:, 1] >= 0.707
        ew_wall = (~horiz) & (an[:, 0] >= an[:, 2])
        ns_wall = (~horiz) & (~ew_wall)
        uvs[horiz, 0] = positions[horiz, 0]
        uvs[horiz, 1] = positions[horiz, 2]
        uvs[ew_wall, 0] = positions[ew_wall, 2]
        uvs[ew_wall, 1] = positions[ew_wall, 1]
        uvs[ns_wall, 0] = positions[ns_wall, 0]
        uvs[ns_wall, 1] = positions[ns_wall, 1]
    else:
        horiz = an[:, 2] >= 0.707
        ew_wall = (~horiz) & (an[:, 0] >= an[:, 1])
        ns_wall = (~horiz) & (~ew_wall)
        uvs[horiz, 0] = positions[horiz, 0]
        uvs[horiz, 1] = positions[horiz, 1]
        uvs[ew_wall, 0] = positions[ew_wall, 1]
        uvs[ew_wall, 1] = positions[ew_wall, 2]
        uvs[ns_wall, 0] = positions[ns_wall, 0]
        uvs[ns_wall, 1] = positions[ns_wall, 2]

    indices = np.arange(num_tris * 3, dtype=np.uint32)
    return positions, normals, uvs, indices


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
    materials: list[dict[str, Any]] = [CATEGORY_MATERIALS[c] for c in CATEGORIES]
    mat_index: dict[str, int] = {c: i for i, c in enumerate(CATEGORIES)}

    def get_material_idx(mat_key: str, fallback_cat: str) -> int:
        if mat_key in mat_index:
            return mat_index[mat_key]
        if mat_key in LANDMARK_MATERIALS:
            idx = len(materials)
            materials.append(LANDMARK_MATERIALS[mat_key])
            mat_index[mat_key] = idx
            return idx
        return mat_index[fallback_cat]

    def append_mesh_primitive(
        mesh_name: str,
        vertices: np.ndarray,
        faces: np.ndarray,
        material_idx: int,
    ) -> int | None:
        positions, normals, uvs, indices = _prepare_flat_shaded(vertices, faces, up_axis)
        if len(positions) == 0 or len(indices) == 0:
            return None

        pos_off, pos_len = append_bytes(positions.tobytes())
        pos_bv = len(buffer_views)
        buffer_views.append(
            {"buffer": 0, "byteOffset": pos_off, "byteLength": pos_len, "target": 34962}
        )
        pos_acc = len(accessors)
        accessors.append(
            {
                "bufferView": pos_bv,
                "componentType": 5126,
                "count": int(len(positions)),
                "type": "VEC3",
                "min": [float(x) for x in positions.min(axis=0)],
                "max": [float(x) for x in positions.max(axis=0)],
            }
        )

        nrm_off, nrm_len = append_bytes(normals.tobytes())
        nrm_bv = len(buffer_views)
        buffer_views.append(
            {"buffer": 0, "byteOffset": nrm_off, "byteLength": nrm_len, "target": 34962}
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

        use_u16 = len(positions) <= 65535
        idx_arr = indices.astype(np.uint16) if use_u16 else indices.astype(np.uint32)
        idx_off, idx_len = append_bytes(idx_arr.tobytes())
        idx_bv = len(buffer_views)
        buffer_views.append(
            {"buffer": 0, "byteOffset": idx_off, "byteLength": idx_len, "target": 34963}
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

        uv_off, uv_len = append_bytes(uvs.tobytes())
        uv_bv = len(buffer_views)
        buffer_views.append(
            {"buffer": 0, "byteOffset": uv_off, "byteLength": uv_len, "target": 34962}
        )
        uv_acc = len(accessors)
        accessors.append(
            {
                "bufferView": uv_bv,
                "componentType": 5126,
                "count": int(len(uvs)),
                "type": "VEC2",
            }
        )

        mesh_idx = len(gltf_meshes)
        gltf_meshes.append(
            {
                "name": mesh_name,
                "primitives": [
                    {
                        "attributes": {
                            "POSITION": pos_acc,
                            "NORMAL": nrm_acc,
                            "TEXCOORD_0": uv_acc,
                        },
                        "indices": idx_acc,
                        "material": material_idx,
                        "mode": 4,
                    }
                ],
            }
        )
        return mesh_idx

    # Reserve nodes 0..3 for category group parents
    nodes: list[dict[str, Any]] = [{"name": cat, "children": []} for cat in CATEGORIES]
    cat_node_idx = {cat: i for i, cat in enumerate(CATEGORIES)}

    by_cat = meshes.by_category()
    for cat in CATEGORIES:
        for item in by_cat[cat]:
            if item.parts:
                # LOD2 multi-material landmark: parent node = item.id, children = per-material sub-meshes
                child_indices: list[int] = []
                for mat_key, pv, pf in item.parts:
                    m_idx = append_mesh_primitive(
                        f"{item.id}__{mat_key}", pv, pf, get_material_idx(mat_key, cat)
                    )
                    if m_idx is None:
                        continue
                    c_node_idx = len(nodes)
                    c_extras = dict(item.properties)
                    c_extras["part"] = mat_key
                    c_extras["parent_id"] = item.id
                    nodes.append(
                        {
                            "name": f"{item.id}__{mat_key}",
                            "mesh": m_idx,
                            "extras": c_extras,
                        }
                    )
                    child_indices.append(c_node_idx)
                if not child_indices:
                    continue
                parent_idx = len(nodes)
                nodes.append(
                    {
                        "name": item.id,
                        "children": child_indices,
                        "extras": dict(item.properties),
                    }
                )
                nodes[cat_node_idx[cat]]["children"].append(parent_idx)
            else:
                m_idx = append_mesh_primitive(item.id, item.vertices, item.faces, mat_index[cat])
                if m_idx is None:
                    continue
                node_idx = len(nodes)
                nodes.append(
                    {
                        "name": item.id,
                        "mesh": m_idx,
                        "extras": dict(item.properties),
                    }
                )
                nodes[cat_node_idx[cat]]["children"].append(node_idx)

    # Remove empty "children" lists to keep glTF strictly valid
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

    # Write MTL (category + landmark materials)
    mtl_lines = ["# campus3d MTL material library\n"]
    all_mats = {**{f"mat_{c}": CATEGORY_MATERIALS[c] for c in CATEGORIES}, **{f"mat_{k}": v for k, v in LANDMARK_MATERIALS.items()}}
    for mname, mdef in all_mats.items():
        rgba = mdef["pbrMetallicRoughness"]["baseColorFactor"]
        mtl_lines.append(f"newmtl {mname}\n")
        mtl_lines.append(f"Kd {rgba[0]:.4f} {rgba[1]:.4f} {rgba[2]:.4f}\n")
        mtl_lines.append("Ka 0.1000 0.1000 0.1000\n")
        mtl_lines.append("Ks 0.0800 0.0800 0.0800\n")
        mtl_lines.append("Ns 20.0\n\n")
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
        for item in by_cat[cat]:
            sub_items = item.parts if item.parts else [(cat, item.vertices, item.faces)]
            for mat_key, pv, pf in sub_items:
                positions, normals, _uvs, indices = _prepare_flat_shaded(pv, pf, up_axis)
                if len(positions) == 0:
                    continue
                obj_lines.append(f"o {cat}/{item.id}__{mat_key}\n" if item.parts else f"o {cat}/{item.id}\n")
                obj_lines.append(f"usemtl mat_{mat_key}\n")
                for x, y, z in positions:
                    obj_lines.append(f"v {x:.4f} {y:.4f} {z:.4f}\n")
                for nx, ny, nz in normals:
                    obj_lines.append(f"vn {nx:.5f} {ny:.5f} {nz:.5f}\n")
                tris = indices.reshape(-1, 3)
                for a, b, c in tris:
                    ia, ib, ic = int(a) + v_offset, int(b) + v_offset, int(c) + v_offset
                    na, nb, nc = int(a) + n_offset, int(b) + n_offset, int(c) + n_offset
                    obj_lines.append(f"f {ia}//{na} {ib}//{nb} {ic}//{nc}\n")
                v_offset += len(positions)
                n_offset += len(normals)

    with open(obj_path, "w", encoding="utf-8") as f:
        f.writelines(obj_lines)

    return [str(obj_path), str(mtl_path)]


def export(
    meshes: SceneMeshes,
    out_dir: str | Path,
    fmt: str = "glb",
    up_axis: str | None = None,
    stem: str | None = None,
) -> list[str]:
    """Export SceneMeshes to glb, gltf, obj, or all. Returns written file paths."""
    out_path_dir = Path(out_dir).resolve()
    out_path_dir.mkdir(parents=True, exist_ok=True)
    stem = stem or meshes.scene_name
    outputs: list[str] = []

    if fmt in ("glb", "all"):
        axis = up_axis or "y"
        gltf, bin_data = _build_gltf_payload(meshes, up_axis=axis)
        glb_path = out_path_dir / f"{stem}.glb"
        _write_glb(gltf, bin_data, glb_path)
        outputs.append(str(glb_path))

    if fmt == "gltf":
        axis = up_axis or "y"
        bin_name = f"{stem}.bin"
        gltf, bin_data = _build_gltf_payload(meshes, up_axis=axis, bin_uri=bin_name)
        gltf_path = out_path_dir / f"{stem}.gltf"
        bin_path = out_path_dir / bin_name
        with open(gltf_path, "w", encoding="utf-8") as f:
            json.dump(gltf, f, ensure_ascii=False, indent=2)
        with open(bin_path, "wb") as f:
            f.write(bin_data)
        outputs.extend([str(gltf_path), str(bin_path)])

    if fmt in ("obj", "all"):
        axis = up_axis or "z"
        outputs.extend(_write_obj(meshes, out_path_dir, up_axis=axis, stem=stem))

    return outputs
