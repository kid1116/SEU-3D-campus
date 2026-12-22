"""Export outdoor collision solids and walkable range without changing model geometry.

Coordinates are local ENU metres, Z-up, matching campus_scene.json.
Ordinary buildings use their footprint. 至善亭 and the campus gates are special:
the OSM outline of 至善亭 is the plaza, and gate outlines either miss the paired
gatehouse or cover the passage. Those solids are taken from the already built
LOD2 mesh, sliced at walking height, and written only to the sidecar.
"""

from __future__ import annotations

import argparse
import json
import math
import struct
from pathlib import Path

import numpy as np
from shapely.geometry import LineString, MultiPolygon, Point, Polygon
from shapely.ops import unary_union

SPECIAL = {
    "osm:way/1315047648": {"role": "zhishan_pavilion", "z0": 1.25, "z1": 3.5},
    "osm:way/630686644": {"role": "jiulonghu_gym", "z0": 3.6, "z1": 5.5},
    "osm:way/300020032": {"role": "south_gate", "z0": 1.0, "z1": 3.0},
    "osm:way/300162244": {"role": "east_gate", "z0": 1.0, "z1": 3.0},
    "osm:way/300165432": {"role": "north_gate", "z0": 1.0, "z1": 3.0},
    "gate_struct:west": {"role": "west_gate", "z0": 1.0, "z1": 3.0},
    "gate_struct:northeast": {"role": "northeast_gate", "z0": 0.8, "z1": 2.5},
}

GATE_ROADS = {
    "south_gate": "osm:way/630102519",
    "east_gate": "osm:way/630100634",
    "north_gate": "osm:way/630102514",
    "west_gate": "osm:way/300165435",
    "northeast_gate": "connector:northeast-gate",
}


def _read_glb(path: Path):
    data = path.read_bytes()
    jlen = struct.unpack_from("<I", data, 12)[0]
    gltf = json.loads(data[20 : 20 + jlen])
    bin_off = 20 + jlen
    blob = data[bin_off + 8 : bin_off + 8 + struct.unpack_from("<I", data, bin_off)[0]]
    return gltf, blob


def _accessor(gltf, blob, idx):
    acc = gltf["accessors"][idx]
    view = gltf["bufferViews"][acc["bufferView"]]
    off = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    n = acc["count"]
    if acc["type"] == "VEC3":
        return np.frombuffer(blob, dtype=np.float32, count=n * 3, offset=off).reshape(n, 3).astype(np.float64)
    dtype = {5121: np.uint8, 5123: np.uint16, 5125: np.uint32}[acc["componentType"]]
    return np.frombuffer(blob, dtype=dtype, count=n, offset=off)


def _parents(gltf):
    parents = {}
    for node in gltf["nodes"]:
        extras = node.get("extras") or {}
        bid = extras.get("id")
        if bid in SPECIAL and "children" in node:
            parents[bid] = node
    return parents


def mesh_solids(gltf, blob, bid: str, z0: float, z1: float) -> list[Polygon]:
    """Horizontal footprint of mesh parts that occupy walking height.

    Vertical faces project to lines, so they are buffered slightly before union.
    Decorative gold/bronze is ignored. Low plinths below z0 are not included,
    because this round does not climb steps and the plaza stays walkable.
    """
    parents = _parents(gltf)
    node = parents[bid]
    pieces = []
    nodes = gltf["nodes"]
    meshes = gltf["meshes"]
    for child_index in node["children"]:
        child = nodes[child_index]
        name = child.get("name") or ""
        if "gold" in name or "bronze" in name:
            continue
        mesh_index = child.get("mesh")
        if mesh_index is None:
            continue
        for prim in meshes[mesh_index]["primitives"]:
            verts = _accessor(gltf, blob, prim["attributes"]["POSITION"])
            faces = _accessor(gltf, blob, prim["indices"]).reshape(-1, 3)
            enu = np.column_stack([verts[:, 0], -verts[:, 2], verts[:, 1]])
            for tri in faces:
                pts = enu[tri]
                if pts[:, 2].max() < z0 or pts[:, 2].min() > z1:
                    continue
                xy = pts[:, :2]
                poly = Polygon(xy)
                if poly.is_valid and poly.area > 0.02:
                    pieces.append(poly)
                else:
                    line = LineString(xy)
                    if line.length > 0.05:
                        pieces.append(line.buffer(0.04, cap_style=2))
    if not pieces:
        return []
    merged = unary_union(pieces).buffer(0.08).buffer(-0.08)
    geoms = list(merged.geoms) if isinstance(merged, MultiPolygon) else [merged]
    solids = []
    for geom in geoms:
        if geom.area <= 0.25:
            continue
        simple = geom.simplify(0.08, preserve_topology=True)
        if simple.geom_type == "Polygon" and simple.area > 0.25:
            # Fill interior rings created by buffering wall faces. Those rings
            # are inside the solid, not rooms the player can enter.
            solids.append(Polygon(simple.exterior))
    solids.sort(key=lambda g: -g.area)
    return solids


def ring(poly: Polygon, ndigits: int = 3) -> list[list[float]]:
    coords = list(poly.exterior.coords)
    if len(coords) > 1 and coords[0] == coords[-1]:
        coords = coords[:-1]
    return [[round(x, ndigits), round(y, ndigits)] for x, y in coords]


def polygon_record(poly: Polygon, ndigits: int = 3) -> dict:
    holes = []
    for interior in poly.interiors:
        coords = list(interior.coords)
        if len(coords) > 1 and coords[0] == coords[-1]:
            coords = coords[:-1]
        if len(coords) >= 3:
            holes.append([[round(x, ndigits), round(y, ndigits)] for x, y in coords])
    return {"polygon": ring(poly, ndigits), "holes": holes}


def polygon_of(feature) -> Polygon:
    return Polygon(feature["polygon"], feature.get("holes") or [])



def _gym_podium_retaining_walls(footprint: Polygon) -> list[Polygon]:
    """North & South retaining-wall arcs along the 3.4 m circular podium perimeter.

    Leaves the West (-u) and East (+u) 26 m grand staircase entries (|v| <= 13.0 m)
    completely open while blocking horizontal walk-in against the 3.4 m vertical
    granite wall on the North and South sides.
    """
    mrr = footprint.minimum_rotated_rectangle
    pts = np.asarray(list(mrr.exterior.coords)[:-1], dtype=np.float64)
    e0 = pts[1] - pts[0]
    e1 = pts[2] - pts[1]
    l0 = float(np.linalg.norm(e0))
    l1 = float(np.linalg.norm(e1))
    if l0 >= l1:
        u = e0 / l0
        hv = l1 * 0.5
    else:
        u = e1 / l1
        hv = l0 * 0.5
    if u[0] < 0:
        u = -u
    v = np.array([-u[1], u[0]], dtype=np.float64)
    origin = np.mean(pts, axis=0)

    podium_r = min(40.5, hv * 0.58)
    r_in = podium_r - 0.65
    r_out = podium_r + 0.05
    half_stair_v = 13.1
    theta_open = math.asin(min(0.95, half_stair_v / podium_r))

    arcs: list[Polygon] = []
    for th0, th1 in (
        (theta_open, math.pi - theta_open),
        (math.pi + theta_open, 2.0 * math.pi - theta_open),
    ):
        thetas = np.linspace(th0, th1, 20)
        outer_pts = [
            (
                float(origin[0] + r_out * math.cos(t) * u[0] + r_out * math.sin(t) * v[0]),
                float(origin[1] + r_out * math.cos(t) * u[1] + r_out * math.sin(t) * v[1]),
            )
            for t in thetas
        ]
        inner_pts = [
            (
                float(origin[0] + r_in * math.cos(t) * u[0] + r_in * math.sin(t) * v[0]),
                float(origin[1] + r_in * math.cos(t) * u[1] + r_in * math.sin(t) * v[1]),
            )
            for t in reversed(thetas)
        ]
        poly = Polygon(outer_pts + inner_pts)
        if poly.is_valid and poly.area > 0.25:
            arcs.append(poly)
    return arcs


def gate_passage(building: dict, solids: list[Polygon], footprint: Polygon):
    """Open area inside the gate span, after subtracting solid piers and gatehouses.

    Paired gates keep the second wing in style.pair_polygon, not in buildings.
    The span is the convex hull of both wings and the modeled solids, so the
    road between them is included. Outside portions stay within the gate depth.
    """
    pair = (building.get("style") or {}).get("pair_polygon")
    parts = [footprint] + ([Polygon(pair)] if pair else []) + list(solids)
    span = unary_union(parts).convex_hull
    opening = span.difference(unary_union(solids)) if solids else span
    if opening.is_empty:
        return []
    geoms = list(opening.geoms) if isinstance(opening, MultiPolygon) else [opening]
    return [g for g in geoms if g.area >= 2]


def build(scene_path: Path, glb_path: Path) -> dict:
    scene = json.loads(scene_path.read_text())
    gltf, blob = _read_glb(glb_path)
    buildings = {b["id"]: b for b in scene["buildings"]}

    obstacles = []
    special_notes = []
    passages = []

    for building in scene["buildings"]:
        bid = building["id"]
        footprint = polygon_of(building)
        if bid not in SPECIAL:
            obstacles.append(
                {
                    "id": bid,
                    "kind": "building",
                    "name": building.get("name"),
                    "polygon": ring(footprint),
                }
            )
            continue

        spec = SPECIAL[bid]
        solids = mesh_solids(gltf, blob, bid, spec["z0"], spec["z1"])
        if spec["role"] == "jiulonghu_gym":
            solids.extend(_gym_podium_retaining_walls(footprint))
        if not solids:
            raise RuntimeError(f"no walking-height solids for {bid}")
        for i, solid in enumerate(solids):
            obstacles.append(
                {
                    "id": f"{bid}#solid{i}",
                    "kind": "special_solid",
                    "source_building_id": bid,
                    "name": building.get("name"),
                    "role": spec["role"],
                    "polygon": ring(solid),
                }
            )
        is_gate = spec["role"].endswith("_gate")
        gate_openings = []
        if is_gate:
            gate_openings = gate_passage(building, solids, footprint)
            for i, passage in enumerate(gate_openings):
                rec = polygon_record(passage)
                passages.append(
                    {
                        "id": f"passage:{spec['role']}:{i}",
                        "building_id": bid,
                        "name": building.get("name"),
                        "polygon": rec["polygon"],
                        "holes": rec["holes"],
                    }
                )
        solid_union = unary_union(solids)
        walkable_inside = footprint.difference(solid_union)
        holes = []
        if not walkable_inside.is_empty:
            parts = list(walkable_inside.geoms) if isinstance(walkable_inside, MultiPolygon) else [walkable_inside]
            for part in parts:
                if part.area > 0.5:
                    holes.append(ring(part))
        special_notes.append(
            {
                "building_id": bid,
                "name": building.get("name"),
                "role": spec["role"],
                "footprint_area_m2": round(footprint.area, 2),
                "solid_count": len(solids),
                "solid_area_m2": round(solid_union.area, 2),
                "collision_holes": holes,
                "collision_passages": [polygon_record(p) for p in gate_openings] if is_gate else [],
                "collision_solids": [ring(s) for s in solids],
            }
        )

    for water in scene["water"]:
        obstacles.append(
            {
                "id": water["id"],
                "kind": "water",
                "name": water.get("name"),
                "polygon": ring(polygon_of(water)),
            }
        )

    boundary = Polygon(scene["campus_boundary"]["polygon"])
    allowed = boundary
    if passages:
        allowed = unary_union(
            [boundary]
            + [Polygon(p["polygon"], p.get("holes") or []) for p in passages]
        )
    # Gate markers can sit a few millimetres outside the boundary ring.
    allowed = allowed.buffer(0.05)
    if isinstance(allowed, MultiPolygon):
        allowed_polys = [ring(g) for g in allowed.geoms]
    else:
        allowed_polys = [ring(allowed)]

    spawn = {"x": -101.01, "y": -640.0, "heading_deg": 0.0, "note": "南门内侧，朝向校园内部（正北）"}
    spawn_pt = Point(spawn["x"], spawn["y"])
    blocked = False
    for obs in obstacles:
        poly = Polygon(obs["polygon"])
        if poly.distance(spawn_pt) < 0.4:
            blocked = True
            break
    spawn["blocked_at_radius_0_4"] = blocked
    spawn["inside_allowed_area"] = allowed.covers(spawn_pt)

    return {
        "schema": "collision-walkable/1",
        "source_scene": str(scene_path.name),
        "crs": {"local": "ENU", "unit": "meter", "up_axis": "z"},
        "player_radius_m": 0.4,
        "notes": [
            "不修改 campus_scene.glb / campus_scene.obj 的外形。",
            "普通建筑用原轮廓作为实心碰撞。",
            "至善亭的 OSM 轮廓是广场，碰撞使用 z=1.25~3.5 m 切片（四角立柱与角部花池台墩），十字台基、四向 5 级大台阶与亭内平台可走。",
            "九龙湖体育馆碰撞使用 z=3.6~5.5 m 切片（中央核心筒与 4 座附楼）并补齐圆形台基南北侧无台阶挡墙，放行东西广场、东西 6 级入口大台阶与圆形环廊平台。",
            "李文正图书馆当前模型基座覆盖轮廓内缩区（含南侧台阶凹槽），保持完整轮廓阻挡以防穿入 4.8 m 实心基座。",
            "南门、东门、北门的另一侧门楼在场景里被 suppress，不在 buildings 中；碰撞固体从已生成模型在步行高度的切片提取，包含两侧门楼和中间墙，车道保持可走。",
            "西门、东北门的结构轮廓跨过通道，碰撞只用门柱和门房，通道可走。",
            "水体不可走。可行走范围是校区边界，并并入校门通道多边形，允许走到门洞，不向外延伸出校。",
            "渲染侧若仍直接使用 buildings[].polygon，至善亭广场和西门、东北门通道会被挡住，配对校门的另一侧门楼则不会挡住。请改用本文件的 obstacles。",
        ],
        "spawn": spawn,
        "walkable_area": {
            "boundary": ring(boundary),
            "allowed_polygons": allowed_polys,
        },
        "gate_passages": passages,
        "special_buildings": special_notes,
        "obstacles": obstacles,
        "counts": {
            "obstacles": len(obstacles),
            "building_obstacles": sum(1 for o in obstacles if o["kind"] == "building"),
            "special_solids": sum(1 for o in obstacles if o["kind"] == "special_solid"),
            "water_obstacles": sum(1 for o in obstacles if o["kind"] == "water"),
            "gate_passages": len(passages),
        },
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="导出第一人称碰撞与可行走范围")
    parser.add_argument("--scene", default="/workspace/campus-3d/data/processed/campus_scene.json")
    parser.add_argument("--glb", default="/workspace/campus-3d/data/processed/campus_scene.glb")
    parser.add_argument("--out", default="/workspace/campus-3d/data/processed/collision_walkable.json")
    args = parser.parse_args(argv)
    result = build(Path(args.scene), Path(args.glb))
    out = Path(args.out)
    out.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps({"out": str(out), "counts": result["counts"], "spawn": result["spawn"]}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
