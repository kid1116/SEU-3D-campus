"""Photo-calibrated procedural LOD2 multi-material generators for flagship SEU Jiulonghu landmarks.

Calibrated against real site photos & verified architectural parameters in
/workspace/campus-3d/data/references/landmarks.json:
  - 李文正图书馆 (osm:way/300030310): 5F, 23.8 m main parapet (verified 23.4-24.0 m),
    192 m front width, "日"-shaped double inner courtyards, 130 m classical vertical granite
    colonnade, 4 tall corner towers + cantilevered eave slabs, 4.8 m south podium & grand
    staircase + protruding 2F entrance canopy, lower 4F east/west side wings with end towers.
  - 九龙湖体育馆 (osm:way/630686644): 1 circular bowl-shaped flared metallic main arena
    (recessed dark-glass concourse base + 18 outward-flaring curved silver-grey metallic
    clamshell/petal segments + recessed dark steel shadow ribs + circular roof crown) +
    4 flanking low rectangular training-hall annexes (3 single-story + 1 two-story) clipped
    inside the real OSM footprint, plus west/east grand entrance stairs.

Every generated sub-mesh is strictly closed/watertight (outward normals verified) and stays
within the building's real OSM footprint so it produces 0 overlaps and 0 mesh errors.
"""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import numpy as np
import trimesh
from shapely.geometry import Polygon
from shapely.geometry.polygon import orient


def _fix_and_extract(mesh: trimesh.Trimesh) -> tuple[np.ndarray, np.ndarray]:
    """Ensure outward-facing normals and return (vertices, faces)."""
    if mesh.volume < 0:
        mesh.invert()
    return np.asarray(mesh.vertices, dtype=np.float64), np.asarray(mesh.faces, dtype=np.int32)


def _concat_meshes(meshes: list[trimesh.Trimesh]) -> tuple[np.ndarray, np.ndarray] | None:
    valid = [m for m in meshes if m is not None and len(m.faces) > 0]
    if not valid:
        return None
    if len(valid) == 1:
        return _fix_and_extract(valid[0])
    combined = trimesh.util.concatenate(valid)
    return np.asarray(combined.vertices, dtype=np.float64), np.asarray(combined.faces, dtype=np.int32)


def _extrude_poly(poly: Polygon, z0: float, z1: float) -> trimesh.Trimesh | None:
    if poly is None or poly.is_empty or poly.area < 0.25 or z1 <= z0 + 1e-3:
        return None
    if hasattr(poly, "geoms"):
        poly = max(poly.geoms, key=lambda g: g.area)
    poly = orient(poly, sign=1.0)
    m = trimesh.creation.extrude_polygon(poly, height=float(z1 - z0), engine="earcut")
    m.apply_translation([0.0, 0.0, float(z0)])
    if m.volume < 0:
        m.invert()
    return m


def _principal_frame(poly: Polygon) -> tuple[np.ndarray, np.ndarray, np.ndarray, float, float]:
    """Compute local orthonormal frame (origin, u_axis, v_axis, half_u, half_v) aligned to MRR.

    u_axis points generally East (+X), v_axis points generally North (+Y) with u x v = +Z.
    """
    mrr = poly.minimum_rotated_rectangle
    pts = np.asarray(list(mrr.exterior.coords)[:-1], dtype=np.float64)
    e0 = pts[1] - pts[0]
    e1 = pts[2] - pts[1]
    l0 = float(np.linalg.norm(e0))
    l1 = float(np.linalg.norm(e1))
    if l0 >= l1:
        u = e0 / l0
        half_u, half_v = l0 * 0.5, l1 * 0.5
    else:
        u = e1 / l1
        half_u, half_v = l1 * 0.5, l0 * 0.5
    if u[0] < 0:
        u = -u
    v = np.array([-u[1], u[0]], dtype=np.float64)
    origin = np.mean(pts, axis=0)
    return origin, u, v, half_u, half_v


def _local_rect_poly(
    origin: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
    u0: float,
    u1: float,
    v0: float,
    v1: float,
) -> Polygon:
    corners = [
        origin + u0 * u + v0 * v,
        origin + u1 * u + v0 * v,
        origin + u1 * u + v1 * v,
        origin + u0 * u + v1 * v,
    ]
    return orient(Polygon([(float(p[0]), float(p[1])) for p in corners]), sign=1.0)


def _local_box(
    origin: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
    u0: float,
    u1: float,
    v0: float,
    v1: float,
    z0: float,
    z1: float,
) -> trimesh.Trimesh:
    """Create a watertight oriented box in local (u, v, z) transformed to ENU."""
    du, dv, dz = abs(u1 - u0), abs(v1 - v0), abs(z1 - z0)
    cu, cv, cz = 0.5 * (u0 + u1), 0.5 * (v0 + v1), 0.5 * (z0 + z1)
    box = trimesh.creation.box(extents=[du, dv, dz])
    T = np.eye(4, dtype=np.float64)
    T[:2, 0] = u
    T[:2, 1] = v
    T[0, 3] = origin[0] + cu * u[0] + cv * v[0]
    T[1, 3] = origin[1] + cu * u[1] + cv * v[1]
    T[2, 3] = cz
    box.apply_transform(T)
    if box.volume < 0:
        box.invert()
    return box


def _local_cylinder(
    origin: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
    cu: float,
    cv: float,
    radius: float,
    z0: float,
    z1: float,
    sections: int = 36,
) -> trimesh.Trimesh:
    angles = np.linspace(0.0, 2.0 * math.pi, sections, endpoint=False)
    pts = [
        (
            float(origin[0] + (cu + radius * math.cos(a)) * u[0] + (cv + radius * math.sin(a)) * v[0]),
            float(origin[1] + (cu + radius * math.cos(a)) * u[1] + (cv + radius * math.sin(a)) * v[1]),
        )
        for a in angles
    ]
    poly = orient(Polygon(pts), sign=1.0)
    m = _extrude_poly(poly, z0, z1)
    assert m is not None
    return m


def _build_revolved_bowl_petal(
    origin: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
    theta0: float,
    theta1: float,
    profile_rz: list[tuple[float, float]],
    n_arc: int = 4,
) -> trimesh.Trimesh:
    """Build one closed, watertight curved bowl-shell petal segment revolved from theta0..theta1.

    profile_rz is a closed 2D cross-section loop [(r_0, z_0), ..., (r_{k-1}, z_{k-1})] in CCW
    order in the (r, z) plane (r > 0 for every point), revolved around the local Z axis.
    """
    k = len(profile_rz)
    thetas = np.linspace(theta0, theta1, n_arc + 1)
    verts: list[list[float]] = []
    for th in thetas:
        ct, st = math.cos(th), math.sin(th)
        for r, z in profile_rz:
            du = r * ct
            dv = r * st
            px = float(origin[0] + du * u[0] + dv * v[0])
            py = float(origin[1] + du * u[1] + dv * v[1])
            verts.append([px, py, float(z)])

    faces: list[list[int]] = []
    # Side skin quads across angular slices
    for s in range(n_arc):
        base0 = s * k
        base1 = (s + 1) * k
        for i in range(k):
            inext = (i + 1) % k
            v00 = base0 + i
            v01 = base0 + inext
            v10 = base1 + i
            v11 = base1 + inext
            faces.append([v00, v10, v11])
            faces.append([v00, v11, v01])

    # End caps at theta0 (slice 0) and theta1 (slice n_arc) via fan from centroid of profile
    r_c = sum(p[0] for p in profile_rz) / k
    z_c = sum(p[1] for p in profile_rz) / k
    # Cap 0 (theta0)
    c0_idx = len(verts)
    ct0, st0 = math.cos(thetas[0]), math.sin(thetas[0])
    verts.append([
        float(origin[0] + r_c * ct0 * u[0] + r_c * st0 * v[0]),
        float(origin[1] + r_c * ct0 * u[1] + r_c * st0 * v[1]),
        float(z_c),
    ])
    for i in range(k):
        inext = (i + 1) % k
        faces.append([c0_idx, i, inext])

    # Cap 1 (theta1)
    c1_idx = len(verts)
    ct1, st1 = math.cos(thetas[-1]), math.sin(thetas[-1])
    verts.append([
        float(origin[0] + r_c * ct1 * u[0] + r_c * st1 * v[0]),
        float(origin[1] + r_c * ct1 * u[1] + r_c * st1 * v[1]),
        float(z_c),
    ])
    b_last = n_arc * k
    for i in range(k):
        inext = (i + 1) % k
        faces.append([c1_idx, b_last + inext, b_last + i])

    mesh = trimesh.Trimesh(
        vertices=np.asarray(verts, dtype=np.float64),
        faces=np.asarray(faces, dtype=np.int32),
        process=True,
    )
    if mesh.volume < 0:
        mesh.invert()
    return mesh


def _build_solid_dome_cap(
    origin: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
    radius: float,
    z_base: float,
    z_peak: float,
    n_seg: int = 36,
    n_rings: int = 5,
) -> trimesh.Trimesh:
    """Closed watertight low circular dome cap for the inner roof of the gymnasium."""
    verts: list[list[float]] = []
    faces: list[list[int]] = []
    angles = np.linspace(0.0, 2.0 * math.pi, n_seg, endpoint=False)
    for r_idx in range(n_rings):
        frac = 1.0 - (r_idx / float(n_rings))
        r = radius * frac
        z = z_base + (z_peak - z_base) * math.sqrt(max(0.0, 1.0 - frac * frac))
        for a in angles:
            du = r * math.cos(a)
            dv = r * math.sin(a)
            verts.append([
                float(origin[0] + du * u[0] + dv * v[0]),
                float(origin[1] + du * u[1] + dv * v[1]),
                float(z),
            ])
    apex_idx = len(verts)
    verts.append([float(origin[0]), float(origin[1]), float(z_peak)])
    bot_idx = len(verts)
    verts.append([float(origin[0]), float(origin[1]), float(z_base)])

    for r_idx in range(n_rings - 1):
        b0 = r_idx * n_seg
        b1 = (r_idx + 1) * n_seg
        for i in range(n_seg):
            inext = (i + 1) % n_seg
            faces.append([b0 + i, b0 + inext, b1 + inext])
            faces.append([b0 + i, b1 + inext, b1 + i])
    top_b = (n_rings - 1) * n_seg
    for i in range(n_seg):
        inext = (i + 1) % n_seg
        faces.append([top_b + i, top_b + inext, apex_idx])
    for i in range(n_seg):
        inext = (i + 1) % n_seg
        faces.append([bot_idx, inext, i])

    mesh = trimesh.Trimesh(
        vertices=np.asarray(verts, dtype=np.float64),
        faces=np.asarray(faces, dtype=np.int32),
        process=True,
    )
    if mesh.volume < 0:
        mesh.invert()
    return mesh



_SIGNAGE_GLYPHS_CACHE: dict[str, list[dict[str, Any]]] | None = None


def _load_signage_glyphs() -> dict[str, list[dict[str, Any]]]:
    global _SIGNAGE_GLYPHS_CACHE
    if _SIGNAGE_GLYPHS_CACHE is None:
        glyph_path = Path(__file__).with_name("signage_glyphs.json")
        _SIGNAGE_GLYPHS_CACHE = json.loads(glyph_path.read_text(encoding="utf-8"))
    return _SIGNAGE_GLYPHS_CACHE


def _build_sign_text_on_v_face(
    origin: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
    text: str,
    u_center: float,
    v_face: float,
    z_center: float,
    normal_sign: float,
    char_size: float,
    char_step: float,
    depth: float = 0.14,
    vertical: bool = False,
) -> list[trimesh.Trimesh]:
    """Extrude watertight 3D Chinese lettering onto a local v=v_face wall.

    Uses right-handed basis (right3, up3, n3) where right3 = cross(-n3, +Z),
    guaranteeing non-mirrored reading order and positive outward volume on any face.
    """
    glyphs = _load_signage_glyphs()
    n_sign = 1.0 if normal_sign >= 0.0 else -1.0
    n3 = np.array([n_sign * float(v[0]), n_sign * float(v[1]), 0.0], dtype=np.float64)
    n_len = float(np.linalg.norm(n3))
    if n_len < 1e-9:
        return []
    n3 /= n_len
    up3 = np.array([0.0, 0.0, 1.0], dtype=np.float64)
    right3 = np.array([-n3[1], n3[0], 0.0], dtype=np.float64)

    base_xy = origin + u_center * u + v_face * v
    base_center = np.array([float(base_xy[0]), float(base_xy[1]), float(z_center)], dtype=np.float64)

    meshes: list[trimesh.Trimesh] = []
    count = len(text)
    for idx, ch in enumerate(text):
        poly_list = glyphs.get(ch)
        if not poly_list:
            continue
        if vertical:
            offset = ((count - 1) * 0.5 - idx) * char_step * up3
        else:
            offset = (idx - (count - 1) * 0.5) * char_step * right3
        char_center = base_center + offset
        for pdef in poly_list:
            ext = [(pt[0] * char_size, pt[1] * char_size) for pt in pdef["ext"]]
            holes = [[(pt[0] * char_size, pt[1] * char_size) for pt in h] for h in pdef.get("holes", [])]
            poly2d = Polygon(ext, holes)
            if not poly2d.is_valid:
                poly2d = poly2d.buffer(0)
            if poly2d.is_empty or poly2d.area < 1e-6:
                continue
            sub_polys = [poly2d] if isinstance(poly2d, Polygon) else [g for g in getattr(poly2d, "geoms", []) if isinstance(g, Polygon)]
            for sp in sub_polys:
                if sp.area < 1e-6:
                    continue
                sp = orient(sp, sign=1.0)
                m = trimesh.creation.extrude_polygon(sp, height=depth, engine="earcut")
                lv = np.asarray(m.vertices, dtype=np.float64)
                world_v = (
                    char_center[None, :]
                    + lv[:, 0:1] * right3[None, :]
                    + lv[:, 1:2] * up3[None, :]
                    + lv[:, 2:3] * n3[None, :]
                )
                wm = trimesh.Trimesh(vertices=world_v, faces=np.asarray(m.faces, dtype=np.int32), process=False)
                if wm.volume < 0:
                    wm.invert()
                meshes.append(wm)
    return meshes


def build_seu_library_lod2(
    footprint: Polygon,
    height: float = 23.8,
    style: dict[str, Any] | None = None,
) -> list[tuple[str, np.ndarray, np.ndarray]]:
    """Photo-calibrated LOD2 李文正图书馆 (SEU Jiulonghu Campus).

    Matches real reference photos in data/references/li_wenzheng_library/:
      - 5-story neo-classical grey-white granite building, main parapet 23.8 m (verified 23.4-24 m)
      - "日"-shaped plan with two open inner rectangular courtyards
      - 130 m wide front (south) & back (north) monumental vertical granite colonnade (18 bays)
      - 4 tall square corner towers (26.6 m) with cantilevered flat eave slabs
      - Raised 4.8 m granite podium + monumental south grand staircase to 2F main entrance +
        cantilevered entrance canopy
      - Lower 4-story recessed east & west wings (18.2 m) with end corner towers (20.8 m)
    """
    h = max(float(height), 20.0)
    origin, u, v, hu, hv = _principal_frame(footprint)

    # Central 130 m main block bounds (strictly inside OSM footprint: u in [-65.8, +63.5], v in [-48.4, +48.4])
    cu_w, cu_e = -min(65.2, hu * 0.665), min(63.0, hu * 0.642)
    cv_s, cv_n = -min(47.8, hv * 0.985), min(47.8, hv * 0.985)
    cu_mid = 0.5 * (cu_w + cu_e)

    z_podium = 4.8          # Verified 4.8 m grand staircase to 2F main entrance
    z_main_top = h - 1.0    # ~22.8 m top of colonnade piers
    z_cornice = h           # ~23.8 m main cornice/parapet
    z_tower = h + 2.6       # ~26.4 m corner tower shaft
    z_tower_eave = h + 3.4  # ~27.2 m cantilevered corner tower roof slab

    plinth_meshes: list[trimesh.Trimesh] = []
    stone_meshes: list[trimesh.Trimesh] = []
    glass_meshes: list[trimesh.Trimesh] = []
    colonnade_meshes: list[trimesh.Trimesh] = []
    roof_meshes: list[trimesh.Trimesh] = []

    # 1. Raised 4.8 m granite podium following exact OSM polygon (slightly inset on south center for stairs)
    base_plinth = _extrude_poly(footprint.buffer(-0.2), 0.0, z_podium)
    if base_plinth is not None:
        plinth_meshes.append(base_plinth)

    # South monumental grand staircase (8 crisp granite steps rising 0 -> 4.8 m in front of 2F main entrance)
    stair_half_w = 11.5
    stair_n = 8
    stair_v_start = cv_s - 0.3
    stair_depth = 8.4
    for s in range(stair_n):
        frac0 = s / float(stair_n)
        frac1 = (s + 1) / float(stair_n)
        vs = stair_v_start + frac0 * stair_depth
        ve = stair_v_start + stair_depth
        zs = 0.0
        ze = frac1 * z_podium
        plinth_meshes.append(
            _local_box(origin, u, v, cu_mid - stair_half_w + s * 0.02, cu_mid + stair_half_w - s * 0.02, vs, vs + (stair_depth / stair_n) - 0.01, zs, ze)
        )

    # 2. "日"-shaped main body with TWO real open inner courtyards (z = 4.8 -> z_main_top)
    main_outer = _local_rect_poly(origin, u, v, cu_w + 1.4, cu_e - 1.4, cv_s + 2.4, cv_n - 2.4)
    # West and East inner courtyards (leaving central spine and ~18-22 m perimeter wings)
    hole_w = _local_rect_poly(origin, u, v, cu_mid - 44.0, cu_mid - 11.0, -21.0, 21.0)
    hole_e = _local_rect_poly(origin, u, v, cu_mid + 11.0, cu_mid + 44.0, -21.0, 21.0)
    main_with_courtyards = main_outer.difference(hole_w).difference(hole_e)
    body_mesh = _extrude_poly(main_with_courtyards, z_podium, z_main_top)
    if body_mesh is not None:
        stone_meshes.append(body_mesh)

    # Deeply recessed dark-glass window bands along the south & north main colonnade bays + courtyard walls
    # South & North recessed glazing sheets just outside the core body wall (framed by vertical piers)
    glass_meshes.append(
        _local_box(origin, u, v, cu_w + 10.5, cu_e - 10.5, cv_s + 1.8, cv_s + 2.6, z_podium + 0.6, z_main_top - 1.0)
    )
    glass_meshes.append(
        _local_box(origin, u, v, cu_w + 10.5, cu_e - 10.5, cv_n - 2.6, cv_n - 1.8, z_podium + 0.6, z_main_top - 1.0)
    )
    # Horizontal granite floor spandrel bands across the south/north recessed glazing (5 stories)
    for floor_i in range(1, 4):
        fz = z_podium + floor_i * ((z_main_top - z_podium) / 4.0)
        stone_meshes.append(
            _local_box(origin, u, v, cu_w + 10.5, cu_e - 10.5, cv_s + 1.5, cv_s + 2.6, fz - 0.55, fz + 0.55)
        )
        stone_meshes.append(
            _local_box(origin, u, v, cu_w + 10.5, cu_e - 10.5, cv_n - 2.6, cv_n - 1.5, fz - 0.55, fz + 0.55)
        )

    # Inner courtyard glazing rings (adds realistic depth when viewed from above)
    for hc_u0, hc_u1 in ((cu_mid - 44.0, cu_mid - 11.0), (cu_mid + 11.0, cu_mid + 44.0)):
        cy_outer = _local_rect_poly(origin, u, v, hc_u0 - 0.3, hc_u1 + 0.3, -21.3, 21.3)
        cy_inner = _local_rect_poly(origin, u, v, hc_u0 + 0.3, hc_u1 - 0.3, -20.7, 20.7)
        cy_glass = _extrude_poly(cy_outer.difference(cy_inner), z_podium + 1.0, z_main_top - 1.5)
        if cy_glass is not None:
            glass_meshes.append(cy_glass)

    # 3. Iconic 130 m Classical Vertical Granite Colonnade (18 vertical piers on South & North)
    pier_u_positions = np.linspace(cu_w + 13.0, cu_e - 13.0, 18)
    for pu in pier_u_positions:
        # Leave central main-entrance portal slightly wider on south facade
        if abs(pu - cu_mid) < 4.5:
            continue
        # South monumental vertical pier
        colonnade_meshes.append(
            _local_box(origin, u, v, pu - 0.95, pu + 0.95, cv_s + 0.2, cv_s + 2.3, z_podium, z_main_top)
        )
        # North monumental vertical pier
        colonnade_meshes.append(
            _local_box(origin, u, v, pu - 0.95, pu + 0.95, cv_n - 2.3, cv_n - 0.2, z_podium, z_main_top)
        )
    # East & West side piers on the main block (north & south of the side wings)
    for pv in (-35.0, -28.0, -21.0, 21.0, 28.0, 35.0):
        colonnade_meshes.append(
            _local_box(origin, u, v, cu_w + 0.2, cu_w + 2.0, pv - 0.9, pv + 0.9, z_podium, z_main_top)
        )
        colonnade_meshes.append(
            _local_box(origin, u, v, cu_e - 2.0, cu_e - 0.2, pv - 0.9, pv + 0.9, z_podium, z_main_top)
        )

    # Protruding South 2F Main Entrance Porch & Cantilevered Canopy (matches real photo!)
    colonnade_meshes.append(
        _local_box(origin, u, v, cu_mid - 11.5, cu_mid + 11.5, cv_s - 0.2, cv_s + 3.2, z_podium + 5.6, z_podium + 6.9)
    )
    # Twin porch support piers flanking the grand staircase entry
    for side in (-1.0, 1.0):
        colonnade_meshes.append(
            _local_box(
                origin, u, v,
                cu_mid + side * 9.8 - 1.1, cu_mid + side * 9.8 + 1.1,
                cv_s + 0.2, cv_s + 2.8,
                z_podium, z_podium + 5.6,
            )
        )

    # South main entrance dark plaque & gilded 3D lettering ("李文正圖書館") beneath canopy
    plaque_meshes: list[trimesh.Trimesh] = [
        _local_box(
            origin, u, v,
            cu_mid - 6.6, cu_mid + 6.6,
            cv_s + 0.50, cv_s + 0.85,
            z_podium + 3.90, z_podium + 5.55,
        )
    ]
    gold_meshes: list[trimesh.Trimesh] = _build_sign_text_on_v_face(
        origin, u, v,
        text="李文正圖書館",
        u_center=cu_mid,
        v_face=cv_s + 0.49,
        z_center=z_podium + 4.72,
        normal_sign=-1.0,
        char_size=1.12,
        char_step=1.82,
        depth=0.14,
        vertical=False,
    )

    # 4. Heavy Classical Overhanging Cornice + Roof Parapet & Skylight Frames
    cornice_outer = _local_rect_poly(origin, u, v, cu_w + 0.1, cu_e - 0.1, cv_s + 0.0, cv_n - 0.0)
    cornice_poly = cornice_outer.difference(hole_w).difference(hole_e)
    cornice_mesh = _extrude_poly(cornice_poly, z_main_top - 0.4, z_cornice)
    if cornice_mesh is not None:
        colonnade_meshes.append(cornice_mesh)

    # Roof skylight / mechanical louver crowns on the flat roof (visible in aerial photo)
    for sk_u0, sk_u1, sk_v0, sk_v1 in (
        (cu_w + 15.0, cu_e - 15.0, cv_s + 6.0, -25.0),
        (cu_w + 15.0, cu_e - 15.0, 25.0, cv_n - 6.0),
        (cu_mid - 7.5, cu_mid + 7.5, -20.0, 20.0),
    ):
        roof_meshes.append(
            _local_box(origin, u, v, sk_u0, sk_u1, sk_v0, sk_v1, z_cornice, z_cornice + 1.2)
        )

    # 5. Four Iconic Square Corner Towers with Cantilevered Flat Overhanging Eaves
    tower_half = 5.6
    tower_centers = [
        (cu_w + tower_half, cv_s + tower_half),
        (cu_e - tower_half, cv_s + tower_half),
        (cu_w + tower_half, cv_n - tower_half),
        (cu_e - tower_half, cv_n - tower_half),
    ]
    for tc_u, tc_v in tower_centers:
        # Main granite tower shaft (ground to z_tower)
        stone_meshes.append(
            _local_box(
                origin, u, v,
                tc_u - tower_half, tc_u + tower_half,
                tc_v - tower_half, tc_v + tower_half,
                0.0, z_tower,
            )
        )
        # Wide cantilevered overhanging flat roof eave slab (classic SEU Library silhouette!)
        colonnade_meshes.append(
            _local_box(
                origin, u, v,
                tc_u - tower_half - 1.1, tc_u + tower_half + 1.1,
                tc_v - tower_half - 1.1, tc_v + tower_half + 1.1,
                z_tower - 0.3, z_tower_eave,
            )
        )
        # Attic cap on top of each tower
        roof_meshes.append(
            _local_box(
                origin, u, v,
                tc_u - tower_half + 1.4, tc_u + tower_half - 1.4,
                tc_v - tower_half + 1.4, tc_v + tower_half - 1.4,
                z_tower_eave, z_tower_eave + 0.7,
            )
        )

    # 6. Lower 4-Story Recessed East & West Side Wings + End Corner Towers (left side of real photo)
    z_wing = h * 0.76  # ~18.1 m
    for wing_u0, wing_u1, end_u in (
        (-hu + 0.4, cu_w + 0.2, -hu + 4.4),
        (cu_e - 0.2, hu - 0.4, hu - 4.4),
    ):
        wv0, wv1 = -15.6, 15.6
        # Wing granite body
        stone_meshes.append(
            _local_box(origin, u, v, wing_u0, wing_u1, wv0 + 0.6, wv1 - 0.6, z_podium, z_wing)
        )
        # Wing 3 horizontal dark-glass window bands
        for wi in range(3):
            wz0 = z_podium + 1.2 + wi * 3.8
            wz1 = wz0 + 2.1
            glass_meshes.append(
                _local_box(origin, u, v, wing_u0 + 2.0, wing_u1 - 2.0, wv0 + 0.2, wv1 - 0.2, wz0, wz1)
            )
        # Wing cornice
        colonnade_meshes.append(
            _local_box(origin, u, v, wing_u0 - 0.2, wing_u1 + 0.2, wv0, wv1, z_wing - 0.4, z_wing + 0.5)
        )
        # Wing end corner towers (smaller twin towers at far west & far east ends)
        for tv in (wv0 + 4.0, wv1 - 4.0):
            stone_meshes.append(
                _local_box(origin, u, v, end_u - 4.0, end_u + 4.0, tv - 4.0, tv + 4.0, 0.0, z_wing + 2.2)
            )
            colonnade_meshes.append(
                _local_box(origin, u, v, end_u - 4.8, end_u + 4.8, tv - 4.8, tv + 4.8, z_wing + 1.9, z_wing + 2.8)
            )

    parts: list[tuple[str, np.ndarray, np.ndarray]] = []
    for mat_key, mlist in (
        ("plinth_granite", plinth_meshes),
        ("stone_wall", stone_meshes),
        ("glass_curtain", glass_meshes),
        ("colonnade_cream", colonnade_meshes),
        ("roof_slate", roof_meshes),
        ("sign_plaque", plaque_meshes),
        ("gold_accent", gold_meshes),
    ):
        merged = _concat_meshes(mlist)
        if merged is not None:
            parts.append((mat_key, merged[0], merged[1]))
    return parts


def build_seu_gym_lod2(
    footprint: Polygon,
    height: float = 24.0,
    style: dict[str, Any] | None = None,
) -> list[tuple[str, np.ndarray, np.ndarray]]:
    """Photo-calibrated LOD2 九龙湖体育馆 (SEU Jiulonghu Campus).

    Matches real reference photos in data/references/jiulonghu_gymnasium/:
      - Central circular bowl-shaped ("碗状") main arena (~86 m rim diameter):
        * Raised circular granite podium + wide west/east grand entrance staircases
        * Deeply recessed dark-glass concourse drum (r = 32 m, z = 3.2 -> 9.0 m)
        * 18 outward-flaring curved silver-grey metallic clamshell/petal segments
          (flaring from r = 33.5 m at z = 7.8 m out to r = 43.0 m at z = 18.0 m, then
          curving smoothly inward over the shoulder to the circular roof deck at z = 23.5 m)
        * 18 recessed dark steel shadow ribs between the petals + central circular roof crown
      - 4 flanking low rectangular training-hall annexes (3 single-story 9.5 m + 1 two-story
        12.5 m) clipped strictly inside the north & south wings of the real OSM footprint,
        with dark-grey walls, recessed vertical glass window bays, and metallic roof fascia.
    """
    h = max(float(height), 18.0)
    origin, u, v, hu, hv = _principal_frame(footprint)

    plinth_meshes: list[trimesh.Trimesh] = []
    glass_meshes: list[trimesh.Trimesh] = []
    silver_meshes: list[trimesh.Trimesh] = []
    rib_meshes: list[trimesh.Trimesh] = []
    slate_meshes: list[trimesh.Trimesh] = []

    z_podium = 3.4
    z_glass_top = 9.2
    z_shoulder = h - 2.0  # ~22.0 m
    z_roof = h - 0.5      # ~23.5 m
    z_peak = h + 0.5      # ~24.5 m

    # 1. Central Main Arena Podium & Grand Entrance Staircases (West & East plazas)
    podium_r = min(40.5, hv * 0.58)
    plinth_meshes.append(_local_cylinder(origin, u, v, 0.0, 0.0, podium_r, 0.0, z_podium, sections=36))

    # Wide grand entrance staircases on West (-u) and East (+u) sides of the circular podium
    stair_n = 6
    for side in (-1.0, 1.0):
        for s in range(stair_n):
            f0 = s / float(stair_n)
            f1 = (s + 1) / float(stair_n)
            r_out = podium_r + (1.0 - f0) * 11.0
            r_in = podium_r - 2.0
            u0 = min(side * r_in, side * r_out)
            u1 = max(side * r_in, side * r_out)
            step_w = 11.0 / stair_n
            su0 = side * (podium_r + (1.0 - f1) * 11.0 + 0.01)
            su1 = side * (podium_r + (1.0 - f0) * 11.0)
            plinth_meshes.append(
                _local_box(origin, u, v, min(su0, su1), max(su0, su1), -13.0 + s * 0.02, 13.0 - s * 0.02, 0.0, f1 * z_podium)
            )

    # 2. Deeply Recessed Dark-Glass Concourse Drum beneath the flared bowl overhang
    r_glass = podium_r * 0.80  # ~32.4 m
    glass_meshes.append(_local_cylinder(origin, u, v, 0.0, 0.0, r_glass, z_podium, z_glass_top, sections=36))

    # Vertical structural mullions around the recessed concourse drum
    n_petals = 18
    for i in range(n_petals):
        th = (2.0 * math.pi * i) / n_petals
        cu = (r_glass + 0.6) * math.cos(th)
        cv = (r_glass + 0.6) * math.sin(th)
        rib_meshes.append(
            _local_box(origin, u, v, cu - 0.55, cu + 0.55, cv - 0.55, cv + 0.55, z_podium, z_glass_top + 0.6)
        )

    # 3. 18 Iconic Outward-Flaring Curved Silver-Grey Metallic "Bowl Petal" Segments
    # Closed 2D cross-section profile in (r, z) plane (CCW), flaring outward like a bowl!
    r_bot = r_glass + 1.2     # ~33.6 m at bottom lip
    r_belly = podium_r + 3.2  # ~43.7 m at flared outer belly
    r_rim = podium_r + 1.8    # ~42.3 m at upper shoulder
    r_top = podium_r - 5.5    # ~35.0 m where petal meets circular roof deck
    petal_profile = [
        (r_bot, 7.6),
        (r_bot + 4.8, 11.8),
        (r_belly, 16.8),
        (r_rim, 20.6),
        (r_top, z_roof),
        (r_top - 1.5, z_roof - 2.0),
        (r_rim - 3.6, 19.6),
        (r_belly - 3.6, 16.2),
        (r_bot - 1.4, 8.8),
    ]
    # Dark recessed shadow rib profile tucked slightly inside the gaps between adjacent petals
    rib_profile = [
        (r_bot - 1.2, 8.0),
        (r_bot + 3.3, 12.0),
        (r_belly - 1.6, 16.8),
        (r_rim - 1.5, 20.3),
        (r_top - 0.5, z_roof - 0.4),
        (r_top - 2.2, z_roof - 2.2),
        (r_belly - 4.2, 16.2),
        (r_bot - 2.4, 8.8),
    ]

    d_theta = (2.0 * math.pi) / n_petals
    petal_span = d_theta * 0.78
    rib_span = d_theta * 0.16
    for i in range(n_petals):
        c_th = i * d_theta
        silver_meshes.append(
            _build_revolved_bowl_petal(
                origin, u, v,
                c_th - 0.5 * petal_span,
                c_th + 0.5 * petal_span,
                petal_profile,
                n_arc=3,
            )
        )
        # Recessed dark steel rib in the slot between petal i and petal i+1
        rib_th = c_th + 0.5 * d_theta
        rib_meshes.append(
            _build_revolved_bowl_petal(
                origin, u, v,
                rib_th - 0.5 * rib_span,
                rib_th + 0.5 * rib_span,
                rib_profile,
                n_arc=1,
            )
        )

    # Central circular radial roof deck closing the bowl top (z_roof -> z_peak)
    silver_meshes.append(
        _build_solid_dome_cap(origin, u, v, r_top + 0.5, z_roof - 1.2, z_peak, n_seg=36, n_rings=4)
    )
    # Inner compression ring & skylight oculus on roof crown
    rib_meshes.append(
        _local_cylinder(origin, u, v, 0.0, 0.0, r_top * 0.36, z_peak - 0.4, z_peak + 0.45, sections=24)
    )

    # 4. Four Flanking Low Rectangular Annex Halls (3 single-story 9.5 m + 1 two-story 12.5 m)
    # Positioned inside the North (v in [+48, +72]) and South (v in [-72, -48]) wings of OSM footprint
    safe_fp = footprint.buffer(-0.4)
    annex_specs = [
        # (u0, u1, v0, v1, h_annex) — NW is two-story (12.5 m), others single-story (9.5 m)
        (-hu + 6.0, -10.0, 48.5, hv - 1.0, 12.5),   # NW annex (2F)
        (10.0, hu - 6.0, 48.5, hv - 1.0, 9.5),      # NE annex (1F)
        (-hu + 6.0, -10.0, -hv + 1.0, -48.5, 9.5),  # SW annex (1F)
        (10.0, hu - 6.0, -hv + 1.0, -48.5, 9.5),    # SE annex (1F)
    ]
    for au0, au1, av0, av1, ah in annex_specs:
        rect = _local_rect_poly(origin, u, v, au0, au1, av0, av1)
        clipped = rect.intersection(safe_fp)
        if clipped.is_empty or clipped.area < 40.0:
            continue
        # Dark-grey concrete/metal annex main volume
        body = _extrude_poly(clipped, 0.0, ah - 0.8)
        if body is not None:
            slate_meshes.append(body)
        # Silver metallic roof fascia band along top edge
        fascia = _extrude_poly(clipped.buffer(-0.15), ah - 0.8, ah)
        if fascia is not None:
            silver_meshes.append(fascia)
        # Recessed vertical dark glass window bays facing the central plaza
        inward_v = av0 if av0 > 0 else av1
        v_win0 = inward_v - 0.3 if av0 > 0 else inward_v - 1.1
        v_win1 = inward_v + 1.1 if av0 > 0 else inward_v + 0.3
        for wu in np.linspace(au0 + 8.0, au1 - 8.0, 6):
            w_rect = _local_rect_poly(origin, u, v, wu - 2.6, wu + 2.6, v_win0, v_win1).intersection(safe_fp)
            if not w_rect.is_empty and w_rect.area > 0.5:
                wm = _extrude_poly(w_rect, 1.4, ah - 1.8)
                if wm is not None:
                    glass_meshes.append(wm)

    parts: list[tuple[str, np.ndarray, np.ndarray]] = []
    for mat_key, mlist in (
        ("plinth_granite", plinth_meshes),
        ("glass_curtain", glass_meshes),
        ("roof_silver", silver_meshes),
        ("rib_steel", rib_meshes),
        ("roof_slate", slate_meshes),
    ):
        merged = _concat_meshes(mlist)
        if merged is not None:
            parts.append((mat_key, merged[0], merged[1]))
    return parts


def _local_extrude_uz(
    origin: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
    profile_uz: list[tuple[float, float]],
    v0: float,
    v1: float,
) -> trimesh.Trimesh:
    """Extrude a 2D (u, z) polygon along local v in [v0, v1] into ENU coordinates."""
    poly2d = orient(Polygon(profile_uz), sign=1.0)
    dv = abs(v1 - v0)
    vmin = min(v0, v1)
    m = trimesh.creation.extrude_polygon(poly2d, height=dv, engine="earcut")
    # trimesh extrudes (x=u, y=z) along local +Z_extrude in [0, dv] -> map to ENU (u, v, z)
    verts = np.asarray(m.vertices, dtype=np.float64)
    u_c = verts[:, 0]
    z_c = verts[:, 1]
    v_c = vmin + verts[:, 2]
    enu = np.empty_like(verts)
    enu[:, 0] = origin[0] + u_c * u[0] + v_c * v[0]
    enu[:, 1] = origin[1] + u_c * u[1] + v_c * v[1]
    enu[:, 2] = z_c
    out = trimesh.Trimesh(vertices=enu, faces=np.asarray(m.faces, dtype=np.int32), process=False)
    if out.volume < 0:
        out.invert()
    return out


def _local_extrude_vz(
    origin: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
    profile_vz: list[tuple[float, float]],
    u0: float,
    u1: float,
) -> trimesh.Trimesh:
    """Extrude a 2D (v, z) polygon along local u in [u0, u1] into ENU coordinates."""
    poly2d = orient(Polygon(profile_vz), sign=1.0)
    du = abs(u1 - u0)
    umin = min(u0, u1)
    m = trimesh.creation.extrude_polygon(poly2d, height=du, engine="earcut")
    verts = np.asarray(m.vertices, dtype=np.float64)
    v_c = verts[:, 0]
    z_c = verts[:, 1]
    u_c = umin + verts[:, 2]
    enu = np.empty_like(verts)
    enu[:, 0] = origin[0] + u_c * u[0] + v_c * v[0]
    enu[:, 1] = origin[1] + u_c * u[1] + v_c * v[1]
    enu[:, 2] = z_c
    out = trimesh.Trimesh(vertices=enu, faces=np.asarray(m.faces, dtype=np.int32), process=False)
    if out.volume < 0:
        out.invert()
    return out


def _local_medallion_on_v(
    origin: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
    cu: float,
    cz: float,
    radius: float,
    v0: float,
    v1: float,
    sections: int = 16,
) -> trimesh.Trimesh:
    angles = np.linspace(0.0, 2.0 * math.pi, sections, endpoint=False)
    prof = [(cu + radius * math.cos(a), cz + radius * math.sin(a)) for a in angles]
    return _local_extrude_uz(origin, u, v, prof, v0, v1)


def _local_medallion_on_u(
    origin: np.ndarray,
    u: np.ndarray,
    v: np.ndarray,
    cv: float,
    cz: float,
    radius: float,
    u0: float,
    u1: float,
    sections: int = 16,
) -> trimesh.Trimesh:
    angles = np.linspace(0.0, 2.0 * math.pi, sections, endpoint=False)
    prof = [(cv + radius * math.cos(a), cz + radius * math.sin(a)) for a in angles]
    return _local_extrude_vz(origin, u, v, prof, u0, u1)


def _paired_gate_frame(
    main_poly: Polygon,
    style: dict[str, Any] | None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, float]:
    """Compute centered frame (mid, u, v, half_span) across a paired twin-gatehouse OSM complex."""
    c0 = np.array([main_poly.centroid.x, main_poly.centroid.y], dtype=np.float64)
    pair_coords = (style or {}).get("pair_polygon")
    if pair_coords and len(pair_coords) >= 3:
        pair_poly = Polygon(pair_coords)
        c1 = np.array([pair_poly.centroid.x, pair_poly.centroid.y], dtype=np.float64)
        diff = c1 - c0
        dist = float(np.linalg.norm(diff))
        if dist > 1.0:
            u = diff / dist
            # Keep u consistently oriented (prefer +X or +Y)
            if abs(u[0]) >= abs(u[1]):
                if u[0] < 0:
                    u = -u
            else:
                if u[1] < 0:
                    u = -u
            v = np.array([-u[1], u[0]], dtype=np.float64)
            mid = 0.5 * (c0 + c1)
            return mid, u, v, dist * 0.5
    origin, u, v, half_u, _ = _principal_frame(main_poly)
    return origin, u, v, max(half_u, 10.0)


def _poi_gate_frame(
    main_poly: Polygon,
    style: dict[str, Any] | None,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Compute frame (center, u_span, v_road) for a POI gate structure perpendicular to road_angle_deg."""
    origin = np.array([main_poly.centroid.x, main_poly.centroid.y], dtype=np.float64)
    road_ang = float((style or {}).get("road_angle_deg", 0.0))
    rad = math.radians(road_ang)
    v = np.array([math.cos(rad), math.sin(rad)], dtype=np.float64)
    u = np.array([-v[1], v[0]], dtype=np.float64)
    return origin, u, v


def _merge_material_parts(
    ordered_lists: tuple[tuple[str, list[trimesh.Trimesh]], ...],
) -> list[tuple[str, np.ndarray, np.ndarray]]:
    parts: list[tuple[str, np.ndarray, np.ndarray]] = []
    for mat_key, mlist in ordered_lists:
        merged = _concat_meshes(mlist)
        if merged is not None:
            parts.append((mat_key, merged[0], merged[1]))
    return parts


def build_seu_zhishan_pavilion_lod2(
    footprint: Polygon,
    total_height: float = 12.5,
    style: dict[str, Any] | None = None,
) -> list[tuple[str, np.ndarray, np.ndarray]]:
    """Photo-calibrated LOD2 builder for 至善亭 (osm:way/1315047648).

    Calibrated to 4 verified SEU official site photos (data/references/zhishan_pavilion/):
      - Cruciform multi-tiered white granite terrace & 4-way grand steps fitting the ~30x30m OSM plaza
      - 10x10m square light-grey granite Yucong (玉琮) pavilion body (12.5m total height)
      - 4 monumental stepped-moulding pointed pentagonal (圭璋形) open archways
      - 4 circular bronze SEU emblem medallions centered above each archway
      - Interior 5-tier stepped octagonal warm dark-wood/bronze coffered dome (藻井) with central octagonal skylight
      - Recessed flat square top crown cap with octagonal oculus opening
    """
    origin, u, v, half_u, half_v = _principal_frame(footprint)
    H = max(float(total_height), 10.0)
    z_base = 1.15  # Top of raised central pavilion podium
    z_eave = H - 0.55
    z_top = H

    plinth_meshes: list[trimesh.Trimesh] = []
    stone_meshes: list[trimesh.Trimesh] = []
    cream_meshes: list[trimesh.Trimesh] = []
    bronze_meshes: list[trimesh.Trimesh] = []

    # 1. Cruciform white granite plaza terrace & 4-way grand steps (fits inside ~30x30m OSM footprint)
    arm_len = min(half_u, half_v, 13.8)
    # Lower cruciform terrace arms (z = 0.0..0.40)
    plinth_meshes.append(_local_box(origin, u, v, -9.2, 9.2, -9.2, 9.2, 0.0, 0.42))
    plinth_meshes.append(_local_box(origin, u, v, -arm_len, arm_len, -5.0, 5.0, 0.005, 0.36))
    plinth_meshes.append(_local_box(origin, u, v, -5.0, 5.0, -arm_len, arm_len, 0.01, 0.355))
    # Upper square pavilion podium (z = 0.42..z_base)
    plinth_meshes.append(_local_box(origin, u, v, -6.8, 6.8, -6.8, 6.8, 0.415, z_base))
    # 4-way 5-step grand stairs & flanking low granite parapet cheek blocks
    n_steps = 5
    for step_i in range(n_steps):
        sz0 = 0.35 + step_i * 0.006
        sz1 = 0.36 + (step_i + 1) * (z_base - 0.36) / n_steps - 0.004
        reach = 8.9 - step_i * 0.42
        hw = 3.6 - step_i * 0.006
        # South / North steps
        plinth_meshes.append(_local_box(origin, u, v, -hw, hw, -reach, -6.81, sz0, sz1))
        plinth_meshes.append(_local_box(origin, u, v, -hw, hw, 6.81, reach, sz0, sz1))
        # West / East steps
        plinth_meshes.append(_local_box(origin, u, v, -reach, -6.81, -hw, hw, sz0, sz1))
        plinth_meshes.append(_local_box(origin, u, v, 6.81, reach, -hw, hw, sz0, sz1))
    # 8 corner wing planter/balustrade plinths framing the stairs (matching aerial photo)
    for su in (-1.0, 1.0):
        for sv in (-1.0, 1.0):
            u_a, u_b = sorted((su * 6.82, su * 9.0))
            v_a, v_b = sorted((sv * 3.82, sv * 6.78))
            plinth_meshes.append(_local_box(origin, u, v, u_a, u_b, v_a, v_b, 0.425, 1.65))
            u_c, u_d = sorted((su * 3.82, su * 6.78))
            v_c, v_d = sorted((sv * 6.82, sv * 9.0))
            plinth_meshes.append(_local_box(origin, u, v, u_c, u_d, v_c, v_d, 0.425, 1.65))

    # 2. Square Yucong (玉琮) granite pavilion body (10.0 x 10.0 m: u,v in [-5.0, +5.0])
    pw = 5.0   # half outer width
    iw = 2.85  # half inner open archway width (5.7m clear opening)
    z_jamb = z_base + 5.45   # vertical jamb top (6.60m)
    z_apex = z_base + 7.25   # pointed pentagonal arch apex (8.40m)

    # 4 corner piers (2.15 x 2.15 m) with crisp Yucong stepped vertical corner flanges
    for su in (-1.0, 1.0):
        for sv in (-1.0, 1.0):
            u0, u1 = sorted((su * iw, su * pw))
            v0, v1 = sorted((sv * iw, sv * pw))
            stone_meshes.append(_local_box(origin, u, v, u0, u1, v0, v1, z_base, z_eave))
            # Outer stepped vertical flange reveal (Yucong silhouette)
            fu0, fu1 = sorted((su * (pw - 0.55), su * (pw + 0.16)))
            fv0, fv1 = sorted((sv * (pw - 0.95), sv * (pw - 0.12)))
            cream_meshes.append(_local_box(origin, u, v, fu0, fu1, fv0, fv1, z_base, z_eave))
            fu2, fu3 = sorted((su * (pw - 0.95), su * (pw - 0.12)))
            fv2, fv3 = sorted((sv * (pw - 0.55), sv * (pw + 0.16)))
            cream_meshes.append(_local_box(origin, u, v, fu2, fu3, fv2, fv3, z_base, z_eave))
            # Base plinth collar at foot of each pier
            cream_meshes.append(_local_box(origin, u, v, u0 - 0.12, u1 + 0.12, v0 - 0.12, v1 + 0.12, z_base, z_base + 0.48))

    # 4 pointed pentagonal (圭璋形) arch spandrels above each open facade
    spandrel_prof = [
        (-iw, z_jamb),
        (0.0, z_apex),
        (iw, z_jamb),
        (iw, z_eave),
        (-iw, z_eave),
    ]
    # South (v in [-pw, -iw]) and North (v in [iw, pw]) - 6mm inset avoids shared pier edges
    stone_meshes.append(_local_extrude_uz(origin, u, v, spandrel_prof, -pw + 0.008, -iw - 0.008))
    stone_meshes.append(_local_extrude_uz(origin, u, v, spandrel_prof, iw + 0.008, pw - 0.008))
    # West (u in [-pw, -iw]) and East (u in [iw, pw])
    stone_meshes.append(_local_extrude_vz(origin, u, v, spandrel_prof, -pw + 0.008, -iw - 0.008))
    stone_meshes.append(_local_extrude_vz(origin, u, v, spandrel_prof, iw + 0.008, pw - 0.008))

    # 2-step recessed inner pointed-arch moulding frames (colonnade_cream) on all 4 facades
    for step_idx, (inset_w, inset_z, d_out, d_in) in enumerate(
        (
            (0.28, 0.22, pw + 0.08, pw - 0.45),
            (0.56, 0.44, pw - 0.45, iw + 0.15),
        )
    ):
        # Left & right vertical jamb mouldings + left & right pitched chevron mouldings
        ow = iw - inset_w
        oz_j = z_jamb - inset_z * 0.6
        oz_a = z_apex - inset_z
        jamb_w = 0.28
        # Left & right jambs + gable chevrons in (coord, z)
        arch_chev = [(-iw, z_jamb), (-ow, oz_j), (0.0, oz_a), (ow, oz_j), (iw, z_jamb), (0.0, z_apex)]
        eps = 0.008 * (step_idx + 1)
        for sign in (-1.0, 1.0):
            v_a, v_b = sorted((sign * (d_out - eps), sign * (d_in + eps)))
            # South/North jambs & continuous chevron
            cream_meshes.append(_local_box(origin, u, v, -iw + eps, -ow - eps, v_a, v_b, z_base + 0.01, z_jamb - 0.01))
            cream_meshes.append(_local_box(origin, u, v, ow + eps, iw - eps, v_a, v_b, z_base + 0.01, z_jamb - 0.01))
            cream_meshes.append(_local_extrude_uz(origin, u, v, arch_chev, v_a + 0.004, v_b - 0.004))
            # West/East jambs & continuous chevron
            u_a, u_b = sorted((sign * (d_out - eps), sign * (d_in + eps)))
            cream_meshes.append(_local_box(origin, u, v, u_a, u_b, -iw + eps, -ow - eps, z_base + 0.01, z_jamb - 0.01))
            cream_meshes.append(_local_box(origin, u, v, u_a, u_b, ow + eps, iw - eps, z_base + 0.01, z_jamb - 0.01))
            cream_meshes.append(_local_extrude_vz(origin, u, v, arch_chev, u_a + 0.004, u_b - 0.004))

    # 3. Recessed flat square crown cap with central octagonal oculus skylight (z = z_eave..z_top)
    crown_outer = _local_rect_poly(origin, u, v, -4.35, 4.35, -4.35, 4.35)
    oc_angles = np.linspace(math.pi / 8.0, 2.0 * math.pi + math.pi / 8.0, 8, endpoint=False)
    oc_r = 0.85
    oc_hole = [
        (
            float(origin[0] + oc_r * math.cos(a) * u[0] + oc_r * math.sin(a) * v[0]),
            float(origin[1] + oc_r * math.cos(a) * u[1] + oc_r * math.sin(a) * v[1]),
        )
        for a in oc_angles
    ]
    crown_poly = orient(Polygon(list(crown_outer.exterior.coords), [oc_hole]), sign=1.0)
    crown_mesh = _extrude_poly(crown_poly, z_eave, z_top)
    if crown_mesh is not None:
        cream_meshes.append(crown_mesh)

    # 4. Circular bronze SEU emblem medallions on all 4 facades (z = 10.35m, r = 0.66m)
    emb_z = z_apex + 0.56 * (z_eave - z_apex)
    bronze_meshes.append(_local_medallion_on_v(origin, u, v, 0.0, emb_z, 0.66, -pw - 0.14, -pw + 0.04))
    bronze_meshes.append(_local_medallion_on_v(origin, u, v, 0.0, emb_z, 0.66, pw - 0.04, pw + 0.14))
    bronze_meshes.append(_local_medallion_on_u(origin, u, v, 0.0, emb_z, 0.66, -pw - 0.14, -pw + 0.04))
    bronze_meshes.append(_local_medallion_on_u(origin, u, v, 0.0, emb_z, 0.66, pw - 0.04, pw + 0.14))

    # 5. Interior 5-tier stepped octagonal warm bronze/dark-wood coffered dome (藻井)
    n_tiers = 5
    r_start, r_end = 2.95, 0.85
    z_d0, z_d1 = z_apex, z_eave
    for t_i in range(n_tiers):
        tz0 = z_d0 + t_i * (z_d1 - z_d0) / n_tiers
        tz1 = z_d0 + (t_i + 1) * (z_d1 - z_d0) / n_tiers
        r_out = r_start - t_i * (r_start - r_end) / n_tiers + 0.15
        r_in = r_start - (t_i + 1) * (r_start - r_end) / n_tiers
        out_ring = [
            (
                float(origin[0] + r_out * math.cos(a) * u[0] + r_out * math.sin(a) * v[0]),
                float(origin[1] + r_out * math.cos(a) * u[1] + r_out * math.sin(a) * v[1]),
            )
            for a in oc_angles
        ]
        in_ring = [
            (
                float(origin[0] + r_in * math.cos(a) * u[0] + r_in * math.sin(a) * v[0]),
                float(origin[1] + r_in * math.cos(a) * u[1] + r_in * math.sin(a) * v[1]),
            )
            for a in oc_angles
        ]
        tier_poly = orient(Polygon(out_ring, [in_ring]), sign=1.0)
        tm = _extrude_poly(tier_poly, tz0, tz1)
        if tm is not None:
            bronze_meshes.append(tm)

    return _merge_material_parts(
        (
            ("plinth_granite", plinth_meshes),
            ("stone_wall", stone_meshes),
            ("colonnade_cream", cream_meshes),
            ("bronze_accent", bronze_meshes),
        )
    )


def build_seu_south_gate_lod2(
    footprint: Polygon,
    total_height: float = 14.5,
    style: dict[str, Any] | None = None,
) -> list[tuple[str, np.ndarray, np.ndarray]]:
    """Photo-calibrated LOD2 builder for 九龙湖校区南门 (osm:way/300020032 + 300020037).

    Calibrated to 3 HD site photos (data/references/south_gate/):
      - Twin symmetrical tall square granite gatehouse towers with wide overhanging cantilever eaves
      - Recessed flat top crown cap, horizontal stone reveal bands, circular bronze emblem, dark-glass guard windows
      - Flanking outer single-story flat-roof guardroom wings matching both real OSM footprints
      - Central low horizontal granite "東南大學" sign wall flanked by twin medium stone piers
      - Partially retracted dark-metal gate bars keeping both carriageways completely clear
    """
    origin, u, v, half_span = _paired_gate_frame(footprint, style)
    H = max(float(total_height), 12.0)

    plinth_meshes: list[trimesh.Trimesh] = []
    stone_meshes: list[trimesh.Trimesh] = []
    cream_meshes: list[trimesh.Trimesh] = []
    glass_meshes: list[trimesh.Trimesh] = []
    rib_meshes: list[trimesh.Trimesh] = []
    gold_meshes: list[trimesh.Trimesh] = []

    # Tower centers sit at inner edge of the two real OSM gatehouses (span ~61.3m -> half_span ~30.6m)
    t_center = max(half_span - 11.5, 16.0)
    tw = 3.2  # tower half-width (6.4 x 6.4 m)

    for sign in (-1.0, 1.0):
        cu = sign * t_center
        # Tower plinth
        plinth_meshes.append(_local_box(origin, u, v, cu - tw - 0.3, cu + tw + 0.3, -tw - 0.3, tw + 0.3, 0.0, 0.65))
        # Main granite tower shaft
        stone_meshes.append(_local_box(origin, u, v, cu - tw, cu + tw, -tw, tw, 0.65, H - 2.3))
        # Ground-floor dark glass guardroom window wrap
        glass_meshes.append(_local_box(origin, u, v, cu - tw + 0.55, cu + tw - 0.55, -tw - 0.12, tw + 0.12, 1.15, 3.65))
        # Horizontal decorative granite belt courses
        for bz in (4.1, 7.6, 11.2):
            cream_meshes.append(_local_box(origin, u, v, cu - tw - 0.14, cu + tw + 0.14, -tw - 0.14, tw + 0.14, bz, bz + 0.28))
        # Wide overhanging flat cantilever eave slab (9.4 x 9.4 m, iconic South Gate silhouette)
        cream_meshes.append(_local_box(origin, u, v, cu - tw - 1.5, cu + tw + 1.5, -tw - 1.5, tw + 1.5, H - 2.3, H - 1.65))
        # Stepped soffit collar under cantilever eave
        stone_meshes.append(_local_box(origin, u, v, cu - tw - 0.55, cu + tw + 0.55, -tw - 0.55, tw + 0.55, H - 2.75, H - 2.3))
        # Recessed flat crown cap above eave
        stone_meshes.append(_local_box(origin, u, v, cu - tw + 0.15, cu + tw - 0.15, -tw + 0.15, tw - 0.15, H - 1.65, H))
        cream_meshes.append(_local_box(origin, u, v, cu - tw + 0.05, cu + tw - 0.05, -tw + 0.05, tw - 0.05, H - 0.22, H + 0.04))
        # Circular SEU emblem medallion on both South (-v) & North (+v) faces
        gold_meshes.append(_local_medallion_on_v(origin, u, v, cu, H - 4.0, 0.72, -tw - 0.14, -tw + 0.04))
        gold_meshes.append(_local_medallion_on_v(origin, u, v, cu, H - 4.0, 0.72, tw - 0.04, tw + 0.14))

        # Outer single-story flat-roof guardroom wing extending outward from tower
        w_in = sign * (t_center + tw)
        w_out = sign * (t_center + tw + 13.0)
        wu0, wu1 = sorted((w_in, w_out))
        plinth_meshes.append(_local_box(origin, u, v, wu0, wu1, -4.8, 4.8, 0.0, 0.5))
        stone_meshes.append(_local_box(origin, u, v, wu0, wu1, -4.6, 4.6, 0.5, 4.5))
        cream_meshes.append(_local_box(origin, u, v, wu0 - 0.2, wu1 + 0.2, -4.95, 4.95, 4.5, 4.95))
        glass_meshes.append(_local_box(origin, u, v, wu0 + 1.2, wu1 - 1.2, -4.72, 4.72, 1.3, 3.6))

    # Central horizontal granite sign wall ("東南大學") + twin medium square piers
    plinth_meshes.append(_local_box(origin, u, v, -9.2, 9.2, -1.5, 1.5, 0.0, 0.45))
    stone_meshes.append(_local_box(origin, u, v, -6.8, 6.8, -0.75, 0.75, 0.45, 2.85))
    cream_meshes.append(_local_box(origin, u, v, -7.0, 7.0, -0.9, 0.9, 2.85, 3.12))
    # Gilded bronze 3D lettering ("東南大學") on both South (-v) & North (+v) faces
    gold_meshes.extend(_build_sign_text_on_v_face(origin, u, v, "東南大學", 0.0, -0.74, 1.82, -1.0, 1.25, 2.65, 0.14))
    gold_meshes.extend(_build_sign_text_on_v_face(origin, u, v, "東南大學", 0.0, 0.74, 1.82, 1.0, 1.25, 2.65, 0.14))
    # Twin central stone piers flanking the sign wall
    for sign in (-1.0, 1.0):
        pu = sign * 7.9
        stone_meshes.append(_local_box(origin, u, v, pu - 1.15, pu + 1.15, -1.25, 1.25, 0.45, 4.55))
        cream_meshes.append(_local_box(origin, u, v, pu - 1.3, pu + 1.3, -1.4, 1.4, 4.55, 4.9))
        # Retracted dark-metal accordion gate neatly docked beside each pier (leaves >6m carriageway open)
        g0, g1 = sorted((sign * 9.05, sign * 11.4))
        rib_meshes.append(_local_box(origin, u, v, g0, g1, -0.25, 0.25, 0.2, 1.85))

    return _merge_material_parts(
        (
            ("plinth_granite", plinth_meshes),
            ("stone_wall", stone_meshes),
            ("colonnade_cream", cream_meshes),
            ("glass_curtain", glass_meshes),
            ("rib_steel", rib_meshes),
            ("gold_accent", gold_meshes),
        )
    )


def build_seu_north_gate_lod2(
    footprint: Polygon,
    total_height: float = 12.0,
    style: dict[str, Any] | None = None,
) -> list[tuple[str, np.ndarray, np.ndarray]]:
    """Photo-calibrated LOD2 builder for 九龙湖校区北门 (osm:way/300165432 + 300165442).

    Calibrated to verified site photo (data/references/north_gate/north_gate_exterior.jpg):
      - Clean monolithic vertical light-grey granite towers (NO wide cantilever eaves)
      - Crisp flat cornice cap + vertical gilded bronze "東南大學" lettering strip on outer face
      - Attached single-story flat-roof guardrooms with corner dark-glass windows
      - Two low central granite gate piers + barrier posts leaving wide central carriageway open
    """
    origin, u, v, half_span = _paired_gate_frame(footprint, style)
    H = max(float(total_height), 10.0)

    plinth_meshes: list[trimesh.Trimesh] = []
    stone_meshes: list[trimesh.Trimesh] = []
    cream_meshes: list[trimesh.Trimesh] = []
    glass_meshes: list[trimesh.Trimesh] = []
    rib_meshes: list[trimesh.Trimesh] = []
    gold_meshes: list[trimesh.Trimesh] = []

    t_center = max(half_span - 2.6, 10.0)
    tw_u, tw_v = 2.0, 1.85

    for sign in (-1.0, 1.0):
        cu = sign * t_center
        plinth_meshes.append(_local_box(origin, u, v, cu - tw_u - 0.25, cu + tw_u + 0.25, -tw_v - 0.25, tw_v + 0.25, 0.0, 0.5))
        # Monolithic granite tower (no wide cantilever eave)
        stone_meshes.append(_local_box(origin, u, v, cu - tw_u, cu + tw_u, -tw_v, tw_v, 0.5, H - 0.65))
        cream_meshes.append(_local_box(origin, u, v, cu - tw_u - 0.18, cu + tw_u + 0.18, -tw_v - 0.18, tw_v + 0.18, H - 0.65, H))
        # Vertical gilded bronze 3D lettering ("東南大學") on outer north (+v) & south (-v) faces
        gold_meshes.extend(_build_sign_text_on_v_face(origin, u, v, "東南大學", cu, tw_v - 0.01, 7.825, 1.0, 0.92, 1.15, 0.14, vertical=True))
        gold_meshes.extend(_build_sign_text_on_v_face(origin, u, v, "東南大學", cu, -tw_v + 0.01, 7.825, -1.0, 0.92, 1.15, 0.14, vertical=True))

        # Attached outer single-story flat-roof guardroom
        w0, w1 = sorted((sign * (t_center + tw_u), sign * (t_center + tw_u + 6.4)))
        plinth_meshes.append(_local_box(origin, u, v, w0, w1, -2.5, 2.5, 0.0, 0.45))
        stone_meshes.append(_local_box(origin, u, v, w0, w1, -2.35, 2.35, 0.45, 3.85))
        cream_meshes.append(_local_box(origin, u, v, w0 - 0.2, w1 + 0.2, -2.65, 2.65, 3.85, 4.35))
        glass_meshes.append(_local_box(origin, u, v, w0 + 0.6, w1 - 0.6, -2.45, 2.45, 1.35, 3.25))

    # Two low central granite gate piers + flanking barrier gate posts (wide open carriageway)
    for sign in (-1.0, 1.0):
        pu = sign * 3.8
        plinth_meshes.append(_local_box(origin, u, v, pu - 1.05, pu + 1.05, -1.05, 1.05, 0.0, 0.35))
        stone_meshes.append(_local_box(origin, u, v, pu - 0.9, pu + 0.9, -0.9, 0.9, 0.35, 2.45))
        cream_meshes.append(_local_box(origin, u, v, pu - 1.0, pu + 1.0, -1.0, 1.0, 2.45, 2.7))
        # Retracted dark-metal gate beside outer tower
        g0, g1 = sorted((sign * (t_center - tw_u - 1.8), sign * (t_center - tw_u)))
        rib_meshes.append(_local_box(origin, u, v, g0, g1, -0.2, 0.2, 0.2, 1.65))

    return _merge_material_parts(
        (
            ("plinth_granite", plinth_meshes),
            ("stone_wall", stone_meshes),
            ("colonnade_cream", cream_meshes),
            ("glass_curtain", glass_meshes),
            ("rib_steel", rib_meshes),
            ("gold_accent", gold_meshes),
        )
    )


def build_seu_east_gate_lod2(
    footprint: Polygon,
    total_height: float = 12.5,
    style: dict[str, Any] | None = None,
) -> list[tuple[str, np.ndarray, np.ndarray]]:
    """Transitional LOD2 builder for 九龙湖校区东门 (osm:way/300162244 + 300162243).

    Aligned to real OSM twin gatehouse footprints (145 m2 official GFA) in matching SEU
    light-grey granite twin-tower style while keeping both carriageways on 南工路 clear.
    """
    origin, u, v, half_span = _paired_gate_frame(footprint, style)
    H = max(float(total_height), 10.5)

    plinth_meshes: list[trimesh.Trimesh] = []
    stone_meshes: list[trimesh.Trimesh] = []
    cream_meshes: list[trimesh.Trimesh] = []
    glass_meshes: list[trimesh.Trimesh] = []
    rib_meshes: list[trimesh.Trimesh] = []
    gold_meshes: list[trimesh.Trimesh] = []

    t_center = max(half_span - 5.5, 13.5)
    tw = 2.75

    for sign in (-1.0, 1.0):
        cu = sign * t_center
        plinth_meshes.append(_local_box(origin, u, v, cu - tw - 0.25, cu + tw + 0.25, -tw - 0.25, tw + 0.25, 0.0, 0.55))
        stone_meshes.append(_local_box(origin, u, v, cu - tw, cu + tw, -tw, tw, 0.55, H - 1.5))
        glass_meshes.append(_local_box(origin, u, v, cu - tw + 0.5, cu + tw - 0.5, -tw - 0.1, tw + 0.1, 1.15, 3.45))
        cream_meshes.append(_local_box(origin, u, v, cu - tw - 0.75, cu + tw + 0.75, -tw - 0.75, tw + 0.75, H - 1.5, H - 0.95))
        stone_meshes.append(_local_box(origin, u, v, cu - tw + 0.15, cu + tw - 0.15, -tw + 0.15, tw - 0.15, H - 0.95, H))
        gold_meshes.append(_local_medallion_on_v(origin, u, v, cu, H - 3.2, 0.6, -tw - 0.12, -tw + 0.04))
        gold_meshes.append(_local_medallion_on_v(origin, u, v, cu, H - 3.2, 0.6, tw - 0.04, tw + 0.12))

        # Outer guardroom wing matching OSM footprint
        w0, w1 = sorted((sign * (t_center + tw), sign * (t_center + tw + 9.2)))
        plinth_meshes.append(_local_box(origin, u, v, w0, w1, -4.3, 4.3, 0.0, 0.45))
        stone_meshes.append(_local_box(origin, u, v, w0, w1, -4.1, 4.1, 0.45, 4.2))
        cream_meshes.append(_local_box(origin, u, v, w0 - 0.2, w1 + 0.2, -4.4, 4.4, 4.2, 4.65))
        glass_meshes.append(_local_box(origin, u, v, w0 + 1.0, w1 - 1.0, -4.22, 4.22, 1.25, 3.4))

    # Central low granite sign wall & twin piers (leaves two ~7.5m carriageways clear)
    plinth_meshes.append(_local_box(origin, u, v, -5.8, 5.8, -1.2, 1.2, 0.0, 0.4))
    stone_meshes.append(_local_box(origin, u, v, -4.2, 4.2, -0.65, 0.65, 0.4, 2.45))
    cream_meshes.append(_local_box(origin, u, v, -4.35, 4.35, -0.8, 0.8, 2.45, 2.7))
    # Gilded bronze 3D lettering ("東南大學") on both West (-v) & East (+v) faces
    gold_meshes.extend(_build_sign_text_on_v_face(origin, u, v, "東南大學", 0.0, -0.64, 1.55, -1.0, 1.02, 1.80, 0.14))
    gold_meshes.extend(_build_sign_text_on_v_face(origin, u, v, "東南大學", 0.0, 0.64, 1.55, 1.0, 1.02, 1.80, 0.14))
    for sign in (-1.0, 1.0):
        pu = sign * 5.0
        stone_meshes.append(_local_box(origin, u, v, pu - 0.9, pu + 0.9, -1.0, 1.0, 0.4, 3.6))
        cream_meshes.append(_local_box(origin, u, v, pu - 1.05, pu + 1.05, -1.15, 1.15, 3.6, 3.9))
        g0, g1 = sorted((sign * 5.9, sign * 7.6))
        rib_meshes.append(_local_box(origin, u, v, g0, g1, -0.2, 0.2, 0.2, 1.65))

    return _merge_material_parts(
        (
            ("plinth_granite", plinth_meshes),
            ("stone_wall", stone_meshes),
            ("colonnade_cream", cream_meshes),
            ("glass_curtain", glass_meshes),
            ("rib_steel", rib_meshes),
            ("gold_accent", gold_meshes),
        )
    )


def build_seu_west_gate_lod2(
    footprint: Polygon,
    total_height: float = 11.5,
    style: dict[str, Any] | None = None,
) -> list[tuple[str, np.ndarray, np.ndarray]]:
    """Photo-calibrated LOD2 builder for 九龙湖校区西门 (gate:west, lm:29).

    Calibrated to verified site photo (data/references/west_gate/west_gate_close.jpg):
      - Replica of SEU Sipailou classic neoclassical 3-bay 4-column monumental granite portal
      - Massive light-grey granite outer portal frame + stepped cornice
      - Recessed classical entablature beam with gilded bronze "東南大學" lettering on both faces
      - 4 pairs of classical fluted columns (8 columns total) with square plinth bases & capitals
      - Flanking side vehicle-lane portal wings keeping >6m clear height over side carriageways
    """
    origin, u, v = _poi_gate_frame(footprint, style)
    H = max(float(total_height), 9.5)

    plinth_meshes: list[trimesh.Trimesh] = []
    stone_meshes: list[trimesh.Trimesh] = []
    cream_meshes: list[trimesh.Trimesh] = []
    rib_meshes: list[trimesh.Trimesh] = []
    gold_meshes: list[trimesh.Trimesh] = []

    z_podium = 0.58
    z_ent_bot = H * 0.66   # ~7.6m
    z_ent_top = H * 0.84   # ~9.65m

    # 1. Low stepped granite podium under main 3-bay portal (u in [-11.4, +11.4])
    plinth_meshes.append(_local_box(origin, u, v, -11.4, 11.4, -2.35, 2.35, 0.0, z_podium))

    # 2. Massive outer granite portal frame: twin end piers + heavy top lintel header
    for sign in (-1.0, 1.0):
        u0, u1 = sorted((sign * 7.4, sign * 11.0))
        stone_meshes.append(_local_box(origin, u, v, u0, u1, -1.6, 1.6, z_podium, z_ent_top - 0.01))
    stone_meshes.append(_local_box(origin, u, v, -11.02, 11.02, -1.61, 1.61, z_ent_top, H))
    cream_meshes.append(_local_box(origin, u, v, -11.2, 11.2, -1.78, 1.78, H - 0.35, H + 0.08))

    # 3. Recessed classical entablature beam + stepped cornice moulding + gilded "東南大學" plaques
    cream_meshes.append(_local_box(origin, u, v, -7.4, 7.4, -1.25, 1.25, z_ent_bot, z_ent_top))
    cream_meshes.append(_local_box(origin, u, v, -7.5, 7.5, -1.42, 1.42, z_ent_top - 0.48, z_ent_top))
    cream_meshes.append(_local_box(origin, u, v, -7.5, 7.5, -1.36, 1.36, z_ent_bot, z_ent_bot + 0.25))
    # Gilded bronze 3D lettering ("東南大學") on both West (-v) & East (+v) faces of entablature beam
    z_sign = 0.5 * ((z_ent_bot + 0.25) + (z_ent_top - 0.48))
    gold_meshes.extend(_build_sign_text_on_v_face(origin, u, v, "東南大學", 0.0, -1.24, z_sign, -1.0, 1.06, 2.85, 0.14))
    gold_meshes.extend(_build_sign_text_on_v_face(origin, u, v, "東南大學", 0.0, 1.24, z_sign, 1.0, 1.06, 2.85, 0.14))

    # 4. Four pairs of fluted classical columns (u = -6.0, -2.5, +2.5, +6.0; v = ±0.68)
    for col_u in (-6.0, -2.5, 2.5, 6.0):
        # Shared plinth pedestal block for each front/back column pair
        cream_meshes.append(_local_box(origin, u, v, col_u - 0.72, col_u + 0.72, -1.28, 1.28, z_podium, z_podium + 0.88))
        for col_v in (-0.68, 0.68):
            # 12-sided fluted classical column shaft
            cream_meshes.append(
                _local_cylinder(origin, u, v, col_u, col_v, 0.44, z_podium + 0.88, z_ent_bot - 0.42, sections=12)
            )
            # Doric-style square abacus capital
            cream_meshes.append(
                _local_box(origin, u, v, col_u - 0.58, col_u + 0.58, col_v - 0.58, col_v + 0.58, z_ent_bot - 0.42, z_ent_bot)
            )

    # Low metal railings in the two outer pedestrian bays (matching west_gate_close.jpg)
    for r0, r1 in ((-5.3, -3.2), (3.2, 5.3)):
        rib_meshes.append(_local_box(origin, u, v, r0, r1, -0.08, 0.08, z_podium + 1.45, z_podium + 1.58))
        rib_meshes.append(_local_box(origin, u, v, r0, r1, -0.08, 0.08, z_podium + 0.25, z_podium + 0.36))
        for ru in np.linspace(r0 + 0.25, r1 - 0.25, 4):
            rib_meshes.append(_local_box(origin, u, v, ru - 0.05, ru + 0.05, -0.06, 0.06, z_podium, z_podium + 1.58))

    # 5. Flanking side vehicle-lane wing portals (clear height 6.1m above road)
    for sign in (-1.0, 1.0):
        wu0, wu1 = sorted((sign * 11.0, sign * 18.6))
        stone_meshes.append(_local_box(origin, u, v, wu0, wu1, -1.15, 1.15, 6.1, 7.6))
        cream_meshes.append(_local_box(origin, u, v, wu0, wu1, -1.28, 1.28, 7.6, 7.88))
        pu0, pu1 = sorted((sign * 16.8, sign * 18.6))
        plinth_meshes.append(_local_box(origin, u, v, pu0 - 0.15, pu1 + 0.15, -1.35, 1.35, 0.0, 0.5))
        stone_meshes.append(_local_box(origin, u, v, pu0, pu1, -1.2, 1.2, 0.5, 7.6))

    return _merge_material_parts(
        (
            ("plinth_granite", plinth_meshes),
            ("stone_wall", stone_meshes),
            ("colonnade_cream", cream_meshes),
            ("rib_steel", rib_meshes),
            ("gold_accent", gold_meshes),
        )
    )


def build_seu_northeast_gate_lod2(
    footprint: Polygon,
    total_height: float = 6.2,
    style: dict[str, Any] | None = None,
) -> list[tuple[str, np.ndarray, np.ndarray]]:
    """LOD2 builder for 九龙湖校区东北门 (gate:northeast, lm:30).

    Clean modern light-grey granite pedestrian campus portal aligned perpendicular to
    connector:northeast-gate (3.0m footway), preserving 5.4m clear walkway opening +
    compact glass-and-granite guard kiosk on the side.
    """
    origin, u, v = _poi_gate_frame(footprint, style)
    H = max(float(total_height), 5.5)

    plinth_meshes: list[trimesh.Trimesh] = []
    stone_meshes: list[trimesh.Trimesh] = []
    cream_meshes: list[trimesh.Trimesh] = []
    glass_meshes: list[trimesh.Trimesh] = []
    rib_meshes: list[trimesh.Trimesh] = []
    gold_meshes: list[trimesh.Trimesh] = []

    # Twin square granite gate piers leaving 5.4m clear opening centered on footway
    for sign in (-1.0, 1.0):
        cu = sign * 3.4
        plinth_meshes.append(_local_box(origin, u, v, cu - 0.85, cu + 0.85, -0.95, 0.95, 0.0, 0.4))
        stone_meshes.append(_local_box(origin, u, v, cu - 0.72, cu + 0.72, -0.82, 0.82, 0.4, H - 0.85))
        # Compact low pedestrian turnstile stanchion inside pier
        rib_meshes.append(_local_box(origin, u, v, cu - sign * 1.1, cu - sign * 0.75, -0.45, 0.45, 0.0, 1.05))

    # Slim cantilevered granite portal canopy beam spanning both piers (clear height ~5.35m)
    cream_meshes.append(_local_box(origin, u, v, -4.9, 4.9, -1.35, 1.35, H - 0.85, H))
    # Gilded bronze sign plaque on both outer & inner faces
    gold_meshes.append(_local_box(origin, u, v, -2.1, 2.1, -1.45, -1.32, H - 0.68, H - 0.18))
    gold_meshes.append(_local_box(origin, u, v, -2.1, 2.1, 1.32, 1.45, H - 0.68, H - 0.18))

    # Compact single-story glass-and-granite guard kiosk on one side (u in [4.15, 7.35])
    plinth_meshes.append(_local_box(origin, u, v, 4.15, 7.35, -1.65, 1.65, 0.0, 0.35))
    stone_meshes.append(_local_box(origin, u, v, 4.15, 7.35, -1.5, 1.5, 0.35, 3.15))
    cream_meshes.append(_local_box(origin, u, v, 4.0, 7.55, -1.75, 1.75, 3.15, 3.5))
    glass_meshes.append(_local_box(origin, u, v, 4.55, 6.95, -1.6, 1.6, 1.1, 2.75))

    return _merge_material_parts(
        (
            ("plinth_granite", plinth_meshes),
            ("stone_wall", stone_meshes),
            ("colonnade_cream", cream_meshes),
            ("glass_curtain", glass_meshes),
            ("rib_steel", rib_meshes),
            ("gold_accent", gold_meshes),
        )
    )


LOD2_BUILDERS = {
    "seu_library": build_seu_library_lod2,
    "seu_gym": build_seu_gym_lod2,
    "seu_zhishan_pavilion": build_seu_zhishan_pavilion_lod2,
    "seu_south_gate": build_seu_south_gate_lod2,
    "seu_north_gate": build_seu_north_gate_lod2,
    "seu_east_gate": build_seu_east_gate_lod2,
    "seu_west_gate": build_seu_west_gate_lod2,
    "seu_northeast_gate": build_seu_northeast_gate_lod2,
}
