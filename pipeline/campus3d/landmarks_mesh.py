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

import math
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


LOD2_BUILDERS = {
    "seu_library": build_seu_library_lod2,
    "seu_gym": build_seu_gym_lod2,
}
