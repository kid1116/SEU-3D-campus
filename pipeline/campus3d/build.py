"""Procedural geometry builder: turns standardized campus_scene.json into ENU (Z-up) triangle meshes."""

from __future__ import annotations

import math
from typing import Any

import numpy as np
import trimesh
from shapely.geometry import LineString, MultiPolygon, Point, Polygon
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


def _mesh_projection_overlap(verts: np.ndarray, faces: np.ndarray, blocker: Polygon) -> tuple[float, float]:
    verts = np.asarray(verts)
    faces = np.asarray(faces)
    tris = []
    line_hit = 0.0
    for tri in faces:
        pts = verts[tri]
        proj = Polygon(pts[:, :2])
        if proj.is_valid and proj.area > 1e-6:
            tris.append(proj)
        else:
            hit = LineString(pts[:, :2]).intersection(blocker)
            line_hit += float(getattr(hit, "length", 0.0) or 0.0)
    area = 0.0
    if tris:
        from shapely.ops import unary_union
        area = float(unary_union(tris).intersection(blocker).area)
    return area, line_hit


def _boolean_subtract_blocker(verts: np.ndarray, faces: np.ndarray, blocker: Polygon) -> tuple[np.ndarray, np.ndarray] | None:
    try:
        mesh = trimesh.Trimesh(vertices=np.asarray(verts), faces=np.asarray(faces), process=True)
        cutter = trimesh.creation.extrude_polygon(blocker, height=120.0, engine="earcut")
        cutter.apply_translation([0.0, 0.0, -2.0])
        out = mesh.difference(cutter, engine="manifold")
    except Exception:
        return None
    if isinstance(out, list):
        if not out:
            return None
        out = trimesh.util.concatenate(out)
    if out is None or len(out.faces) == 0:
        return None
    if out.volume < 0:
        out.invert()
    if not out.is_watertight or not out.is_winding_consistent or out.volume <= 0:
        return None
    area, _line_hit = _mesh_projection_overlap(out.vertices, out.faces, blocker)
    if area > 1e-4:
        return None
    return np.asarray(out.vertices, dtype=np.float64), np.asarray(out.faces, dtype=np.int32)


def _face_components(mesh: trimesh.Trimesh) -> list[np.ndarray]:
    parent = list(range(len(mesh.faces)))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for a, b in mesh.face_adjacency:
        ra, rb = find(int(a)), find(int(b))
        if ra != rb:
            parent[rb] = ra
    groups: dict[int, list[int]] = {}
    for i in range(len(mesh.faces)):
        groups.setdefault(find(i), []).append(i)
    return [np.asarray(ids, dtype=np.int32) for ids in groups.values()]


def _is_vertical_prism(mesh: trimesh.Trimesh) -> bool:
    normals = mesh.face_normals
    if len(normals) == 0:
        return False
    nz = np.abs(normals[:, 2])
    return bool(np.all((nz < 0.05) | (nz > 0.95)))


def _projection_polygon(mesh: trimesh.Trimesh) -> Polygon | None:
    from shapely.ops import unary_union
    tris = []
    for tri in mesh.faces:
        poly = Polygon(mesh.vertices[tri][:, :2])
        if poly.is_valid and poly.area > 1e-8:
            tris.append(poly)
    if not tris:
        return None
    merged = unary_union(tris)
    if isinstance(merged, Polygon):
        return merged
    polys = [g for g in getattr(merged, "geoms", []) if isinstance(g, Polygon)]
    if not polys:
        return None
    return max(polys, key=lambda g: g.area)


def _extrude_clipped_prisms(verts: np.ndarray, faces: np.ndarray, blocker: Polygon) -> tuple[np.ndarray, np.ndarray] | None:
    mesh = trimesh.Trimesh(vertices=np.asarray(verts), faces=np.asarray(faces), process=False)
    pieces: list[trimesh.Trimesh] = []
    for ids in _face_components(mesh):
        comp = mesh.submesh([ids], append=True, repair=False)
        if not _is_vertical_prism(comp):
            return None
        footprint = _projection_polygon(comp)
        if footprint is None:
            return None
        clipped = footprint.difference(blocker)
        z0 = float(comp.bounds[0, 2])
        z1 = float(comp.bounds[1, 2])
        geoms = [clipped] if isinstance(clipped, Polygon) else [g for g in getattr(clipped, "geoms", []) if isinstance(g, Polygon)]
        for geom in geoms:
            if geom.is_empty or geom.area < 1e-6:
                continue
            solid = trimesh.creation.extrude_polygon(geom, height=max(z1 - z0, 1e-3), engine="earcut")
            solid.apply_translation([0.0, 0.0, z0])
            if solid.volume < 0:
                solid.invert()
            pieces.append(solid)
    if not pieces:
        return None
    out = pieces[0] if len(pieces) == 1 else trimesh.util.concatenate(pieces)
    if not out.is_watertight or out.volume <= 0:
        return None
    return np.asarray(out.vertices, dtype=np.float64), np.asarray(out.faces, dtype=np.int32)


def _pull_vertices_out_of_blocker(
    verts: np.ndarray, faces: np.ndarray, blocker: Polygon, center: tuple[float, float]
) -> tuple[np.ndarray, np.ndarray] | None:
    """Fallback that keeps the original closed topology and pulls only nearby outer vertices inward."""
    cx, cy = center
    base = np.asarray(verts, dtype=np.float64)
    faces = np.asarray(faces, dtype=np.int32)
    for dist_tol in (0.15, 0.4, 0.8, 1.2, 1.8):
        for extra in np.linspace(0.0, 2.4, 25):
            v = base.copy()
            for i, p in enumerate(v):
                if math.hypot(p[0] - cx, p[1] - cy) <= 8.0:
                    continue
                pt = Point(float(p[0]), float(p[1]))
                if not (blocker.contains(pt) or blocker.distance(pt) < dist_tol):
                    continue
                direction = v[i, :2] - np.array([cx, cy])
                radius = float(np.linalg.norm(direction))
                if radius < 1e-6:
                    continue
                unit = direction / radius
                target = radius - float(extra)
                if blocker.contains(pt):
                    lo, hi = 0.0, radius
                    for _ in range(36):
                        mid = (lo + hi) / 2.0
                        q = np.array([cx, cy]) + unit * mid
                        if blocker.contains(Point(float(q[0]), float(q[1]))):
                            hi = mid
                        else:
                            lo = mid
                    target = min(target, lo - 0.02)
                q = np.array([cx, cy]) + unit * max(target, 0.1)
                v[i, :2] = q
            mesh = trimesh.Trimesh(vertices=v, faces=faces, process=False)
            area, line_hit = _mesh_projection_overlap(v, faces, blocker)
            if area < 1e-4 and line_hit < 1e-3 and mesh.is_watertight and mesh.is_winding_consistent and mesh.volume > 0:
                return v, faces
    return None


def _separate_round_hall_from_jiaotingbiao(scene: dict[str, Any], buildings: list[MeshItem]) -> None:
    """圆形报告厅 LOD2 石墙、柱廊和出檐伸进了焦廷标馆。只处理伸入对方轮廓的部分，并保持网格闭合。"""
    hall = next((b for b in scene.get("buildings", []) if b.get("id") == "osm:way/300020024"), None)
    target_item = next((b for b in scene.get("buildings", []) if b.get("id") == "osm:way/300020030"), None)
    if hall is None or target_item is None:
        return
    blocker = Polygon(hall["polygon"], hall.get("holes") or [])
    if not blocker.is_valid:
        blocker = make_valid(blocker)
    if not isinstance(blocker, Polygon):
        return
    # 贴在焦廷标馆表面上的接触点会被校验器的射线判断算成内部点。外扩 5 cm 后再裁，留下间隙。
    cutter = blocker.buffer(0.05, join_style=2)
    if not isinstance(cutter, Polygon) or cutter.is_empty:
        cutter = blocker
    target = next((m for m in buildings if m.id == "osm:way/300020030"), None)
    if target is None or not target.parts:
        return
    hall_poly = Polygon(target_item["polygon"])
    center = (float(hall_poly.centroid.x), float(hall_poly.centroid.y))
    new_parts = []
    for mat, pv, pf in target.parts:
        area, line_hit = _mesh_projection_overlap(pv, pf, blocker)
        if area < 1e-6 and line_hit < 1e-4:
            new_parts.append((mat, pv, pf))
            continue
        fixed = _boolean_subtract_blocker(pv, pf, cutter)
        if fixed is None:
            fixed = _extrude_clipped_prisms(pv, pf, cutter)
        if fixed is None:
            fixed = _pull_vertices_out_of_blocker(pv, pf, cutter, center)
        if fixed is None:
            new_parts.append((mat, pv, pf))
        else:
            new_parts.append((mat, fixed[0], fixed[1]))
    target.parts = new_parts
    target.vertices = new_parts[0][1]
    target.faces = new_parts[0][2]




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

    _separate_round_hall_from_jiaotingbiao(scene, result.buildings)
    return result
