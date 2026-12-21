"""Procedural geometry builder: turns standardized campus_scene.json into ENU (Z-up) triangle meshes."""

from __future__ import annotations

from typing import Any

import numpy as np
import trimesh
from shapely.geometry import LineString, MultiPolygon, Polygon
from shapely.geometry.polygon import orient
from shapely.validation import make_valid

from .buildings_lod2_extra import EXTRA_LOD2_BUILDERS, build_campus_building_lod15
from .landmarks_mesh import LOD2_BUILDERS

ALL_LOD2_BUILDERS = {**LOD2_BUILDERS, **EXTRA_LOD2_BUILDERS}
from .scene import MeshItem, SceneMeshes


# Small Z offsets (meters) to avoid z-fighting between coplanar ground layers
Z_WATER = 0.02
Z_GREEN = 0.05
Z_ROAD = 0.08


def _to_shapely_polygon(ext: list[list[float]], holes: list[list[list[float]]] | None = None) -> list[Polygon]:
    poly = Polygon(ext, holes or [])
    if not poly.is_valid:
        poly = make_valid(poly)
    out: list[Polygon] = []
    if isinstance(poly, Polygon) and poly.area > 1e-4:
        out.append(orient(poly, sign=1.0))
    elif isinstance(poly, MultiPolygon):
        for p in poly.geoms:
            if p.area > 1e-4:
                out.append(orient(p, sign=1.0))
    elif hasattr(poly, "geoms"):
        for g in poly.geoms:
            if isinstance(g, Polygon) and g.area > 1e-4:
                out.append(orient(g, sign=1.0))
    return out


def _resolve_building_height(item: dict[str, Any], defaults: dict[str, Any]) -> float:
    if item.get("height") is not None and float(item["height"]) > 0:
        return float(item["height"])
    if item.get("levels") is not None and float(item["levels"]) > 0:
        level_h = float(defaults.get("level_height", 3.2))
        return float(item["levels"]) * level_h
    return float(defaults.get("building_height", 12.0))


def _resolve_road_width(item: dict[str, Any], defaults: dict[str, Any]) -> float:
    if item.get("width") is not None and float(item["width"]) > 0:
        return float(item["width"])
    rw = defaults.get("road_width") or {}
    rtype = item.get("type", "default")
    return float(rw.get(rtype, rw.get("default", 4.0)))


def _triangulate_flat_polygon(poly: Polygon, z_level: float) -> tuple[np.ndarray, np.ndarray] | None:
    """Triangulate a 2D Shapely polygon (with holes) into an upward-facing (+Z) 3D triangle mesh."""
    verts_2d, faces = trimesh.creation.triangulate_polygon(poly, engine="earcut")
    if len(verts_2d) == 0 or len(faces) == 0:
        return None
    verts_3d = np.column_stack([verts_2d, np.full(len(verts_2d), z_level, dtype=np.float64)])
    faces = np.asarray(faces, dtype=np.int32)

    # Ensure every face normal points +Z (CCW when viewed from above)
    v0 = verts_3d[faces[:, 0]]
    v1 = verts_3d[faces[:, 1]]
    v2 = verts_3d[faces[:, 2]]
    cross_z = (v1[:, 0] - v0[:, 0]) * (v2[:, 1] - v0[:, 1]) - (v1[:, 1] - v0[:, 1]) * (v2[:, 0] - v0[:, 0])
    # Drop degenerate zero-area triangles
    valid = np.abs(cross_z) > 1e-9
    faces = faces[valid]
    cross_z = cross_z[valid]
    if len(faces) == 0:
        return None
    flip = cross_z < 0
    if np.any(flip):
        faces[flip] = faces[flip][:, [0, 2, 1]]
    return verts_3d, faces


def _build_building(item: dict[str, Any], defaults: dict[str, Any]) -> MeshItem | None:
    polys = _to_shapely_polygon(item["polygon"], item.get("holes"))
    if not polys:
        return None
    height = _resolve_building_height(item, defaults)
    min_h = float(item.get("min_height") or 0.0)
    extrude_h = max(height - min_h, 0.5)

    # LOD2 multi-material procedural landmark path
    style = item.get("style") or {}
    preset = style.get("preset") if item.get("lod") == "lod2" else None
    if preset and preset in ALL_LOD2_BUILDERS and polys:
        main_poly = max(polys, key=lambda p: p.area)
        parts = ALL_LOD2_BUILDERS[preset](main_poly, height, style)
        if parts:
            props = {
                "id": item["id"],
                "name": item.get("name"),
                "category": "buildings",
                "height": round(height, 2),
                "levels": item.get("levels"),
                "min_height": round(min_h, 2),
                "roof": style.get("roof", item.get("roof", "flat")),
                "lod": "lod2",
                "style": style,
                "is_landmark": True,
                "landmark_role": item.get("tags", {}).get("landmark_role"),
            }
            return MeshItem(
                id=item["id"],
                category="buildings",
                vertices=parts[0][1],
                faces=parts[0][2],
                name=item.get("name"),
                properties=props,
                parts=parts,
            )

    # Campus-wide LOD1.5 architectural upgrade for all remaining regular buildings
    lod15_parts = build_campus_building_lod15(polys, height, min_h, item)
    if lod15_parts:
        props = {
            "id": item["id"],
            "name": item.get("name"),
            "category": "buildings",
            "height": round(height, 2),
            "levels": item.get("levels"),
            "min_height": round(min_h, 2),
            "roof": item.get("roof", "flat"),
            "lod": "lod1.5",
        }
        return MeshItem(
            id=item["id"],
            category="buildings",
            vertices=lod15_parts[0][1],
            faces=lod15_parts[0][2],
            name=item.get("name"),
            properties=props,
            parts=lod15_parts,
        )

    meshes: list[trimesh.Trimesh] = []
    for poly in polys:
        try:
            m = trimesh.creation.extrude_polygon(poly, height=extrude_h, engine="earcut")
        except Exception:
            continue
        if len(m.vertices) == 0 or len(m.faces) == 0:
            continue
        if min_h != 0.0:
            m.apply_translation([0.0, 0.0, min_h])
        # Guarantee outward-facing normals (positive signed volume)
        if m.volume < 0:
            m.invert()
        meshes.append(m)

    if not meshes:
        return None
    combined = meshes[0] if len(meshes) == 1 else trimesh.util.concatenate(meshes)
    props = {
        "id": item["id"],
        "name": item.get("name"),
        "category": "buildings",
        "height": round(height, 2),
        "levels": item.get("levels"),
        "min_height": round(min_h, 2),
        "roof": item.get("roof", defaults.get("roof", "flat")),
        "is_landmark": item.get("tags", {}).get("is_landmark") == "true",
        "landmark_role": item.get("tags", {}).get("landmark_role"),
    }
    return MeshItem(
        id=item["id"],
        category="buildings",
        vertices=np.asarray(combined.vertices, dtype=np.float64),
        faces=np.asarray(combined.faces, dtype=np.int32),
        name=item.get("name"),
        properties=props,
    )


def _build_flat_feature(
    item: dict[str, Any],
    category: str,
    z_level: float,
    polys: list[Polygon],
    extra_props: dict[str, Any],
) -> MeshItem | None:
    all_verts: list[np.ndarray] = []
    all_faces: list[np.ndarray] = []
    offset = 0
    for poly in polys:
        try:
            res = _triangulate_flat_polygon(poly, z_level)
        except Exception:
            continue
        if res is None:
            continue
        v, f = res
        all_verts.append(v)
        all_faces.append(f + offset)
        offset += len(v)
    if not all_verts:
        return None
    verts = np.vstack(all_verts)
    faces = np.vstack(all_faces)
    props = {
        "id": item["id"],
        "name": item.get("name"),
        "category": category,
        **extra_props,
    }
    return MeshItem(
        id=item["id"],
        category=category,
        vertices=verts,
        faces=faces,
        name=item.get("name"),
        properties=props,
    )


def build(scene: dict[str, Any]) -> SceneMeshes:
    """Build categorized ENU (Z-up) triangle meshes from a standardized campus_scene dict."""
    defaults = scene.get("defaults") or {}
    result = SceneMeshes(
        scene_name=scene.get("name", "campus"),
        crs=scene.get("crs", {}),
        origin=scene.get("origin", {}),
        bounds=scene.get("bounds", {}),
    )

    for b in scene.get("buildings", []):
        mesh_item = _build_building(b, defaults)
        if mesh_item is not None:
            result.buildings.append(mesh_item)

    for r in scene.get("roads", []):
        pts = r.get("line") or []
        if len(pts) < 2:
            continue
        width = _resolve_road_width(r, defaults)
        ln = LineString(pts)
        if ln.length < 0.1:
            continue
        buffered = ln.buffer(width / 2.0, cap_style="round", join_style="round", quad_segs=4)
        buffered = buffered.simplify(0.05, preserve_topology=True)
        polys = _to_shapely_polygon(list(buffered.exterior.coords), [list(h.coords) for h in buffered.interiors]) if isinstance(buffered, Polygon) else []
        if isinstance(buffered, MultiPolygon):
            for p in buffered.geoms:
                polys.extend(_to_shapely_polygon(list(p.exterior.coords), [list(h.coords) for h in p.interiors]))
        mesh_item = _build_flat_feature(
            r,
            "roads",
            Z_ROAD,
            polys,
            {"type": r.get("type", "default"), "width": round(width, 2)},
        )
        if mesh_item is not None:
            result.roads.append(mesh_item)

    for w in scene.get("water", []):
        polys = _to_shapely_polygon(w["polygon"], w.get("holes"))
        mesh_item = _build_flat_feature(w, "water", Z_WATER, polys, {"kind": w.get("kind", "water")})
        if mesh_item is not None:
            result.water.append(mesh_item)

    for g in scene.get("green", []):
        polys = _to_shapely_polygon(g["polygon"], g.get("holes"))
        mesh_item = _build_flat_feature(g, "green", Z_GREEN, polys, {"kind": g.get("kind", "green")})
        if mesh_item is not None:
            result.green.append(mesh_item)

    return result
