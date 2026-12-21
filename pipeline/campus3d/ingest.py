"""Data ingestion: read OSM/GeoJSON, classify, clean, clip, deduplicate, extract campus boundary/gates/landmarks, and project to local ENU (Z-up)."""

from __future__ import annotations

import json
import math
import re
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

import yaml
from pyproj import CRS, Transformer
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Point, Polygon, box
from shapely.geometry.polygon import orient
from shapely.ops import linemerge, polygonize
from shapely.validation import make_valid

from .scene import validate_scene


DEFAULT_DEFAULTS: dict[str, Any] = {
    "building_height": 12.0,
    "level_height": 3.2,
    "road_width": {
        "primary": 12.0,
        "secondary": 8.0,
        "tertiary": 7.0,
        "residential": 6.0,
        "service": 5.0,
        "unclassified": 6.0,
        "footway": 2.0,
        "path": 2.0,
        "cycleway": 2.5,
        "pedestrian": 4.0,
        "steps": 2.0,
        "default": 4.0,
    },
    "roof": "flat",
}

GREEN_LEISURE = {"park", "garden", "pitch", "track", "playground", "golf_course", "nature_reserve"}
GREEN_LANDUSE = {"grass", "forest", "meadow", "recreation_ground", "village_green", "orchard"}
GREEN_NATURAL = {"wood", "grassland", "scrub", "heath"}
SKIP_HIGHWAYS = {"proposed", "construction", "bus_stop", "elevator", "platform", "crossing"}


def _parse_number(val: str | None) -> float | None:
    if val is None:
        return None
    s = str(val).strip()
    m = re.match(r"^([0-9]+(?:\.[0-9]+)?)", s)
    if not m:
        return None
    num = float(m.group(1))
    return num if num > 0 and math.isfinite(num) else None


def _parse_int(val: str | None) -> int | None:
    num = _parse_number(val)
    if num is None:
        return None
    iv = int(round(num))
    return iv if iv > 0 else None


def _make_projector(lon0: float, lat0: float) -> Transformer:
    wgs84 = CRS.from_epsg(4326)
    aeqd = CRS.from_proj4(
        f"+proj=aeqd +lat_0={lat0} +lon_0={lon0} +datum=WGS84 +units=m +no_defs"
    )
    return Transformer.from_crs(wgs84, aeqd, always_xy=True)


def _classify_tags(tags: dict[str, str]) -> tuple[str | None, str | None]:
    if not tags:
        return None, None
    if "building" in tags and tags["building"] not in ("no", ""):
        return "buildings", tags["building"]
    if tags.get("natural") == "water" or tags.get("waterway") in ("riverbank", "pond", "canal", "basin"):
        kind = tags.get("water") or tags.get("waterway") or "water"
        return "water", kind
    if (
        tags.get("leisure") in GREEN_LEISURE
        or tags.get("landuse") in GREEN_LANDUSE
        or tags.get("natural") in GREEN_NATURAL
    ):
        kind = tags.get("leisure") or tags.get("landuse") or tags.get("natural") or "green"
        return "green", kind
    if "highway" in tags and tags["highway"] not in SKIP_HIGHWAYS:
        if tags.get("area") == "yes":
            return None, None
        return "roads", tags["highway"]
    return None, None


def _round_coords(coords: list[tuple[float, float]]) -> list[list[float]]:
    pts = [[round(float(x), 3), round(float(y), 3)] for x, y in coords]
    if len(pts) > 3 and pts[0] == pts[-1]:
        pts = pts[:-1]
    return pts


def _extract_polygons(geom: Any, clip_geom: Any, min_area: float = 1.0) -> list[Polygon]:
    if geom is None or geom.is_empty:
        return []
    if not geom.is_valid:
        geom = make_valid(geom)
    if clip_geom is not None:
        geom = geom.intersection(clip_geom)
    if geom.is_empty:
        return []
    polys: list[Polygon] = []
    if isinstance(geom, Polygon):
        polys.append(geom)
    elif isinstance(geom, MultiPolygon):
        polys.extend(geom.geoms)
    elif hasattr(geom, "geoms"):
        for g in geom.geoms:
            if isinstance(g, Polygon):
                polys.append(g)
            elif isinstance(g, MultiPolygon):
                polys.extend(g.geoms)
    cleaned: list[Polygon] = []
    for p in polys:
        if not p.is_valid:
            p = make_valid(p)
        if isinstance(p, Polygon) and p.area >= min_area:
            cleaned.append(orient(p, sign=1.0))
    return cleaned


def _extract_lines(geom: Any, clip_geom: Any, min_length: float = 0.5) -> list[LineString]:
    if geom is None or geom.is_empty:
        return []
    if clip_geom is not None:
        geom = geom.intersection(clip_geom)
    if geom.is_empty:
        return []
    lines: list[LineString] = []
    if isinstance(geom, LineString):
        lines.append(geom)
    elif isinstance(geom, MultiLineString):
        lines.extend(geom.geoms)
    elif hasattr(geom, "geoms"):
        for g in geom.geoms:
            if isinstance(g, LineString):
                lines.append(g)
            elif isinstance(g, MultiLineString):
                lines.extend(g.geoms)
    return [ln for ln in lines if ln.length >= min_length]


def _assemble_multipolygon(
    outer_lines: list[LineString],
    inner_lines: list[LineString],
) -> list[Polygon]:
    def rings_from_lines(lines: list[LineString]) -> list[Polygon]:
        if not lines:
            return []
        merged = linemerge(lines)
        return list(polygonize(merged))

    outers = rings_from_lines(outer_lines)
    inners = rings_from_lines(inner_lines)
    if not outers:
        return []
    result: list[Polygon] = []
    for outer in outers:
        holes = [list(inner.exterior.coords) for inner in inners if outer.contains(inner.representative_point())]
        poly = Polygon(outer.exterior.coords, holes)
        if not poly.is_valid:
            poly = make_valid(poly)
        if isinstance(poly, Polygon) and not poly.is_empty:
            result.append(orient(poly, sign=1.0))
        elif isinstance(poly, MultiPolygon):
            for sub in poly.geoms:
                if not sub.is_empty:
                    result.append(orient(sub, sign=1.0))
    return result


def _parse_osm_xml(
    osm_path: Path,
    transformer: Transformer,
    boundary_way_id: str | None = None,
) -> tuple[list[tuple[str, dict[str, str], Any]], Polygon | None, list[dict[str, Any]], list[dict[str, Any]]]:
    tree = ET.parse(osm_path)
    root = tree.getroot()

    nodes: dict[str, tuple[float, float]] = {}
    gate_nodes: list[dict[str, Any]] = []
    entrance_nodes: list[dict[str, Any]] = []
    for nd in root.findall("node"):
        nid = nd.attrib["id"]
        lon = float(nd.attrib["lon"])
        lat = float(nd.attrib["lat"])
        x, y = transformer.transform(lon, lat)
        nodes[nid] = (x, y)
        tags = {t.attrib["k"]: t.attrib["v"] for t in nd.findall("tag")}
        nm = tags.get("name", "")
        if nm in ("南门", "北门", "东门", "西门", "东北门"):
            gate_nodes.append({"name": nm, "x": x, "y": y})
        if "entrance" in tags:
            entrance_nodes.append(
                {
                    "osm_id": f"osm:node/{nid}",
                    "x": x,
                    "y": y,
                    "entrance_type": tags.get("entrance", "yes"),
                    "name": nm or None,
                    "tags": tags,
                }
            )

    ways_coords: dict[str, list[tuple[float, float]]] = {}
    ways_tags: dict[str, dict[str, str]] = {}
    boundary_poly: Polygon | None = None

    for w in root.findall("way"):
        wid = w.attrib["id"]
        coords = [nodes[ref.attrib["ref"]] for ref in w.findall("nd") if ref.attrib["ref"] in nodes]
        tags = {t.attrib["k"]: t.attrib["v"] for t in w.findall("tag")}
        ways_coords[wid] = coords
        ways_tags[wid] = tags
        if boundary_way_id and wid == str(boundary_way_id) and len(coords) >= 4:
            p = Polygon(coords)
            if not p.is_valid:
                p = make_valid(p)
            if isinstance(p, Polygon):
                boundary_poly = orient(p, sign=1.0)
        elif boundary_poly is None and tags.get("amenity") == "university" and len(coords) >= 4:
            p = Polygon(coords)
            if not p.is_valid:
                p = make_valid(p)
            if isinstance(p, Polygon):
                boundary_poly = orient(p, sign=1.0)

    rel_member_ways: set[str] = set()
    features: list[tuple[str, dict[str, str], Any]] = []

    for rel in root.findall("relation"):
        rid = rel.attrib["id"]
        tags = {t.attrib["k"]: t.attrib["v"] for t in rel.findall("tag")}
        cat, _ = _classify_tags(tags)
        if cat not in ("buildings", "water", "green"):
            continue
        outer_lines: list[LineString] = []
        inner_lines: list[LineString] = []
        for m in rel.findall("member"):
            if m.attrib.get("type") != "way":
                continue
            ref = m.attrib.get("ref", "")
            coords = ways_coords.get(ref)
            if not coords or len(coords) < 2:
                continue
            role = m.attrib.get("role", "outer")
            line = LineString(coords)
            if role == "inner":
                inner_lines.append(line)
                rel_member_ways.add(ref)
            else:
                outer_lines.append(line)
                rel_member_ways.add(ref)
        polys = _assemble_multipolygon(outer_lines, inner_lines)
        for idx, poly in enumerate(polys):
            fid = f"osm:relation/{rid}" if len(polys) == 1 else f"osm:relation/{rid}#{idx}"
            features.append((fid, tags, poly))

    for wid, coords in ways_coords.items():
        if len(coords) < 2:
            continue
        tags = ways_tags[wid]
        cat, _ = _classify_tags(tags)
        if cat is None:
            continue
        if wid in rel_member_ways and cat in ("buildings", "water", "green"):
            continue
        if cat == "roads":
            features.append((f"osm:way/{wid}", tags, LineString(coords)))
        else:
            if len(coords) >= 4 and coords[0] == coords[-1]:
                features.append((f"osm:way/{wid}", tags, Polygon(coords)))
            elif len(coords) >= 3:
                features.append((f"osm:way/{wid}", tags, Polygon(coords + [coords[0]])))

    return features, boundary_poly, gate_nodes, entrance_nodes


def _parse_geojson(
    gj_path: Path,
    transformer: Transformer,
) -> list[tuple[str, dict[str, str], Any]]:
    with open(gj_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    def proj_ring(ring: list[list[float]]) -> list[tuple[float, float]]:
        return [transformer.transform(pt[0], pt[1]) for pt in ring]

    features: list[tuple[str, dict[str, str], Any]] = []
    for idx, feat in enumerate(data.get("features", [])):
        props = feat.get("properties") or {}
        tags = {str(k): str(v) for k, v in props.items() if v is not None}
        fid = str(feat.get("id") or props.get("id") or f"geojson:{idx}")
        geom = feat.get("geometry") or {}
        gtype = geom.get("type")
        coords = geom.get("coordinates")
        if not coords:
            continue
        if gtype == "Polygon":
            ext = proj_ring(coords[0])
            holes = [proj_ring(h) for h in coords[1:]]
            features.append((fid, tags, Polygon(ext, holes)))
        elif gtype == "MultiPolygon":
            for p_idx, poly_coords in enumerate(coords):
                ext = proj_ring(poly_coords[0])
                holes = [proj_ring(h) for h in poly_coords[1:]]
                sub_id = fid if len(coords) == 1 else f"{fid}#{p_idx}"
                features.append((sub_id, tags, Polygon(ext, holes)))
        elif gtype == "LineString":
            features.append((fid, tags, LineString(proj_ring(coords))))
        elif gtype == "MultiLineString":
            for l_idx, line_coords in enumerate(coords):
                sub_id = fid if len(coords) == 1 else f"{fid}#{l_idx}"
                features.append((sub_id, tags, LineString(proj_ring(line_coords))))
    return features


def _match_landmark(name: str | None, rules: list[dict[str, Any]]) -> dict[str, Any] | None:
    if not name or not rules:
        return None
    for rule in rules:
        pattern = str(rule.get("match", "")).strip()
        if not pattern:
            continue
        if rule.get("exact"):
            if name == pattern:
                return rule
        elif name == pattern or pattern in name:
            return rule
    return None


def _deduplicate_buildings(
    building_entries: list[tuple[dict[str, Any], Polygon]],
) -> list[tuple[dict[str, Any], Polygon]]:
    """Resolve overlapping or touching OSM building footprints with a small 0.06m separation."""
    ordered = sorted(
        building_entries,
        key=lambda pair: (
            pair[0].get("tags", {}).get("is_landmark") == "true",
            bool(pair[0].get("name")),
            pair[1].area,
        ),
        reverse=True,
    )
    kept: list[tuple[dict[str, Any], Polygon]] = []
    for item, poly in ordered:
        cur = poly
        dropped = False
        for _, existing_poly in kept:
            if not cur.intersects(existing_poly.buffer(0.02)):
                continue
            inter = cur.intersection(existing_poly)
            if inter.area / max(cur.area, 1e-6) > 0.5:
                dropped = True
                break
            # Clip with 0.06m gap so adjacent OSM wings neither overlap nor trigger touching-vertex checks
            diff = cur.difference(existing_poly.buffer(0.06, join_style="mitre"))
            if diff.is_empty:
                dropped = True
                break
            if isinstance(diff, Polygon):
                cur = orient(diff, sign=1.0)
            elif isinstance(diff, MultiPolygon):
                largest = max(diff.geoms, key=lambda g: g.area)
                cur = orient(largest, sign=1.0)
            else:
                dropped = True
                break
            if not cur.is_valid:
                cur = make_valid(cur)
                if isinstance(cur, MultiPolygon):
                    cur = max(cur.geoms, key=lambda g: g.area)
            if not isinstance(cur, Polygon) or cur.area < 4.0:
                dropped = True
                break
        if not dropped and isinstance(cur, Polygon) and cur.area >= 4.0:
            item["polygon"] = _round_coords(list(cur.exterior.coords))
            item["holes"] = [_round_coords(list(h.coords)) for h in cur.interiors]
            if len(item["polygon"]) >= 3:
                kept.append((item, cur))
    return kept


def _write_debug_geojson(scene: dict[str, Any], out_path: Path) -> None:
    gj_features: list[dict[str, Any]] = []
    for cat in ("buildings", "water", "green"):
        for item in scene[cat]:
            rings = [item["polygon"] + [item["polygon"][0]]]
            for h in item.get("holes") or []:
                rings.append(h + [h[0]])
            props = {k: v for k, v in item.items() if k not in ("polygon", "holes")}
            props["category"] = cat
            gj_features.append(
                {
                    "type": "Feature",
                    "id": item["id"],
                    "properties": props,
                    "geometry": {"type": "Polygon", "coordinates": rings},
                }
            )
    for item in scene["roads"]:
        props = {k: v for k, v in item.items() if k != "line"}
        props["category"] = "roads"
        gj_features.append(
            {
                "type": "Feature",
                "id": item["id"],
                "properties": props,
                "geometry": {"type": "LineString", "coordinates": item["line"]},
            }
        )
    fc = {"type": "FeatureCollection", "features": gj_features}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(fc, f, ensure_ascii=False, indent=2)



def _apply_building_calibration(
    buildings: list[dict[str, Any]],
    landmarks: list[dict[str, Any]],
    defaults: dict[str, Any],
    cfg_path: Path,
    cfg: dict[str, Any],
) -> None:
    """Apply verified official heights/levels. official = meters from an official source; official_levels = official floor count, height still levels × level_height."""
    rel = cfg.get("building_calibration") or "data/references/building_calibration.json"
    cal_path = Path(rel)
    if not cal_path.is_absolute():
        cal_path = (cfg_path.parent / cal_path).resolve()
        if not cal_path.exists():
            cal_path = (cfg_path.parent.parent / rel).resolve()
    if not cal_path.exists():
        return
    with open(cal_path, "r", encoding="utf-8") as f:
        cal = json.load(f)
    by_id = {b["id"]: b for b in buildings}
    level_h = float(defaults.get("level_height", 3.6))
    updated: dict[str, float] = {}
    for row in cal.get("verified_upgrades_from_default") or []:
        ids = list(row.get("building_ids") or [])
        if row.get("building_id"):
            ids.append(row["building_id"])
        height_m = row.get("height_m")
        levels = row.get("levels")
        for bid in ids:
            b = by_id.get(bid)
            if b is None:
                continue
            if height_m is not None:
                b["height"] = float(height_m)
                b["height_source"] = "official"
                if levels is not None:
                    b["levels"] = int(levels)
            elif levels is not None:
                b["levels"] = int(levels)
                b["height"] = round(float(levels) * level_h, 2)
                b["height_source"] = "official_levels"
            else:
                continue
            if row.get("confidence"):
                b["confidence"] = str(row["confidence"])
            tags = b.setdefault("tags", {})
            if isinstance(tags, dict):
                if row.get("source_url"):
                    tags["height_source_url"] = row["source_url"]
                if row.get("note"):
                    tags["height_note"] = row["note"]
                tags["height_calibration"] = "data/references/building_calibration.json"
            updated[bid] = float(b["height"])
    for lm in landmarks:
        bid = lm.get("building_id")
        if bid in updated and isinstance(lm.get("position"), list) and len(lm["position"]) >= 3:
            lm["position"][2] = round(updated[bid], 2)


def ingest(config_path: str, out_dir: str | None = None) -> dict[str, Any]:
    """Read YAML config and raw OSM/GeoJSON, return standardized v0.2 scene dict, and write campus_scene.json."""
    cfg_path = Path(config_path).resolve()
    with open(cfg_path, "r", encoding="utf-8") as f:
        cfg = yaml.safe_load(f)

    if not isinstance(cfg, dict):
        raise ValueError(f"Invalid config file: {cfg_path}")

    scene_name = cfg.get("name", "campus")
    area = cfg.get("area") or {}
    center = area.get("center")
    if not center or len(center) != 2:
        raise ValueError("config.area.center must be [lon, lat]")
    lon0, lat0 = float(center[0]), float(center[1])
    transformer = _make_projector(lon0, lat0)

    clip_geom = None
    if area.get("bbox"):
        min_lon, min_lat, max_lon, max_lat = [float(v) for v in area["bbox"]]
        x0, y0 = transformer.transform(min_lon, min_lat)
        x1, y1 = transformer.transform(max_lon, max_lat)
        clip_geom = box(min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
    elif area.get("radius"):
        r = float(area["radius"])
        clip_geom = box(-r, -r, r, r)

    inputs = cfg.get("inputs") or {}
    raw_rel = inputs.get("osm") or inputs.get("geojson")
    if not raw_rel:
        raise ValueError("config.inputs must specify osm or geojson path")
    raw_path = (cfg_path.parent / raw_rel).resolve()
    if not raw_path.exists():
        raise FileNotFoundError(f"Input data file not found: {raw_path}")

    boundary_poly: Polygon | None = None
    gate_nodes: list[dict[str, Any]] = []
    entrance_nodes: list[dict[str, Any]] = []
    if raw_path.suffix.lower() == ".osm":
        raw_features, boundary_poly, gate_nodes, entrance_nodes = _parse_osm_xml(
            raw_path, transformer, boundary_way_id=area.get("campus_boundary_way")
        )
        source_info = {"type": "OSM", "file": raw_path.name, "license": "ODbL 1.0"}
    elif raw_path.suffix.lower() in (".geojson", ".json"):
        raw_features = _parse_geojson(raw_path, transformer)
        source_info = {"type": "GeoJSON", "file": raw_path.name}
    else:
        raise ValueError(f"Unsupported input format: {raw_path.suffix}")

    defaults = json.loads(json.dumps(DEFAULT_DEFAULTS))
    if isinstance(cfg.get("defaults"), dict):
        for k, v in cfg["defaults"].items():
            if k == "road_width" and isinstance(v, dict):
                defaults["road_width"].update(v)
            else:
                defaults[k] = v

    landmark_rules: list[dict[str, Any]] = cfg.get("landmarks") or []

    building_entries: list[tuple[dict[str, Any], Polygon]] = []
    roads: list[dict[str, Any]] = []
    water: list[dict[str, Any]] = []
    green: list[dict[str, Any]] = []
    landmarks: list[dict[str, Any]] = []

    all_xs: list[float] = []
    all_ys: list[float] = []

    def record_bounds(pts: list[list[float]]) -> None:
        for x, y in pts:
            all_xs.append(x)
            all_ys.append(y)

    # Track best (largest) water polygon per landmark name so lakes aren't duplicated
    water_landmarks: dict[str, tuple[float, dict[str, Any]]] = {}

    for fid, tags, geom in raw_features:
        cat, subtype = _classify_tags(tags)
        if cat is None:
            continue
        name = tags.get("name") or tags.get("name:zh") or None

        if cat == "buildings":
            polys = _extract_polygons(geom, clip_geom, min_area=4.0)
            lm_rule = _match_landmark(name, landmark_rules)
            for idx, poly in enumerate(polys):
                item_id = fid if len(polys) == 1 else f"{fid}#{idx}"
                ext = _round_coords(list(poly.exterior.coords))
                holes = [_round_coords(list(h.coords)) for h in poly.interiors]
                if len(ext) < 3:
                    continue
                height = _parse_number(tags.get("height"))
                levels = _parse_int(tags.get("building:levels"))
                min_h = _parse_number(tags.get("min_height")) or 0.0
                item_tags = dict(tags)
                if height is not None:
                    h_source = "osm_height"
                    h_conf = "medium"
                elif levels is not None:
                    h_source = "osm_levels"
                    h_conf = "medium"
                else:
                    h_source = "default"
                    h_conf = "low"
                if lm_rule is not None:
                    item_tags["is_landmark"] = "true"
                    item_tags["landmark_category"] = str(lm_rule.get("category", "landmark"))
                    item_tags["landmark_priority"] = str(lm_rule.get("priority", 2))
                    if height is None and levels is None and lm_rule.get("fallback_height"):
                        height = float(lm_rule["fallback_height"])
                        item_tags["height_source"] = "landmark_fallback"
                        h_source = "photo_estimated"
                        h_conf = "low"
                item = {
                    "id": item_id,
                    "name": name,
                    "aliases": [],
                    "polygon": ext,
                    "holes": holes,
                    "height": height,
                    "height_source": h_source,
                    "confidence": h_conf,
                    "levels": levels,
                    "min_height": min_h,
                    "elevation": 0.0,
                    "entrances": [],
                    "roof": defaults.get("roof", "flat"),
                    "tags": item_tags,
                }
                building_entries.append((item, poly))

        elif cat == "roads":
            lines = _extract_lines(geom, clip_geom, min_length=0.5)
            for idx, ln in enumerate(lines):
                item_id = fid if len(lines) == 1 else f"{fid}#{idx}"
                pts = [[round(float(x), 3), round(float(y), 3)] for x, y in ln.coords]
                if len(pts) < 2:
                    continue
                record_bounds(pts)
                width = _parse_number(tags.get("width"))
                rtype = subtype or "default"
                from .nav_graph import infer_road_permissions
                r_walk, r_bike, r_drive = infer_road_permissions(rtype, tags)
                kept_tags = {
                    k: v
                    for k, v in tags.items()
                    if k in ("highway", "bridge", "tunnel", "layer", "oneway", "access", "foot", "bicycle", "motor_vehicle", "surface", "lanes")
                }
                roads.append(
                    {
                        "id": item_id,
                        "name": name,
                        "line": pts,
                        "type": rtype,
                        "width": width,
                        "walkable": r_walk,
                        "bikeable": r_bike,
                        "drivable": r_drive,
                        "elevation": 0.0,
                        "confidence": "high",
                        "tags": kept_tags,
                    }
                )

        elif cat in ("water", "green"):
            polys = _extract_polygons(geom, clip_geom, min_area=4.0)
            target = water if cat == "water" else green
            lm_rule = _match_landmark(name, landmark_rules) if cat == "water" else None
            for idx, poly in enumerate(polys):
                item_id = fid if len(polys) == 1 else f"{fid}#{idx}"
                ext = _round_coords(list(poly.exterior.coords))
                holes = [_round_coords(list(h.coords)) for h in poly.interiors]
                if len(ext) < 3:
                    continue
                record_bounds(ext)
                target.append(
                    {
                        "id": item_id,
                        "name": name,
                        "polygon": ext,
                        "holes": holes,
                        "kind": subtype or cat,
                    }
                )
                if lm_rule is not None and name:
                    rp = poly.representative_point()
                    cx, cy = round(float(rp.x), 2), round(float(rp.y), 2)
                    entry = {
                        "name": name,
                        "category": str(lm_rule.get("category", "lake")),
                        "priority": int(lm_rule.get("priority", 1)),
                        "position": [cx, cy, 0.5],
                        "building_id": None,
                    }
                    prev = water_landmarks.get(name)
                    if prev is None or poly.area > prev[0]:
                        water_landmarks[name] = (poly.area, entry)

    # Deduplicate overlapping buildings and build v0.2 landmarks
    deduped_buildings = _deduplicate_buildings(building_entries)
    buildings: list[dict[str, Any]] = []
    lm_idx = 1

    # Add water landmarks
    for _, (_, entry) in water_landmarks.items():
        landmarks.append({"id": f"lm:{lm_idx}", **entry})
        lm_idx += 1

    # Track seen landmark names for buildings with multiple wings (keep largest wing as primary pin)
    seen_bldg_lm_names: set[str] = set()
    for item, poly in deduped_buildings:
        record_bounds(item["polygon"])
        buildings.append(item)
        if item.get("tags", {}).get("is_landmark") == "true" and item.get("name"):
            if item["name"] in seen_bldg_lm_names:
                continue
            seen_bldg_lm_names.add(item["name"])
            rp = poly.representative_point()
            cx, cy = round(float(rp.x), 2), round(float(rp.y), 2)
            h = (
                float(item["height"])
                if item.get("height") is not None
                else (
                    float(item["levels"]) * float(defaults.get("level_height", 3.2))
                    if item.get("levels") is not None
                    else float(defaults.get("building_height", 12.0))
                )
            )
            h = round(h, 2)
            landmarks.append(
                {
                    "id": f"lm:{lm_idx}",
                    "name": item["name"],
                    "category": item["tags"].get("landmark_category", "landmark"),
                    "priority": int(item["tags"].get("landmark_priority", 2)),
                    "position": [cx, cy, h],
                    "building_id": item["id"],
                }
            )
            lm_idx += 1

    # Add configured extra_roads (e.g. gate pedestrian connectors closing OSM micro-gaps)
    for er in cfg.get("extra_roads") or []:
        pts = [[round(float(p[0]), 3), round(float(p[1]), 3)] for p in (er.get("line") or [])]
        if len(pts) < 2:
            continue
        rtype = str(er.get("type", "footway"))
        from .nav_graph import infer_road_permissions as _infer_er_perm
        er_w, er_b, er_d = _infer_er_perm(rtype, er.get("tags") or {})
        roads.append(
            {
                "id": str(er.get("id") or f"connector:{len(roads)}"),
                "name": er.get("name"),
                "type": rtype,
                "width": float(er.get("width", defaults["road_width"].get(rtype, 3.0))),
                "line": pts,
                "walkable": er_w,
                "bikeable": er_b,
                "drivable": er_d,
                "elevation": 0.0,
                "confidence": "medium",
                "tags": {"highway": rtype, "source": "config_connector"},
            }
        )
        record_bounds(pts)

    # Apply config-driven building_name_overrides (e.g. OSM label fixes)
    name_overrides: dict[str, str] = cfg.get("building_name_overrides") or {}
    if name_overrides:
        for b in buildings:
            if b["id"] in name_overrides:
                new_nm = str(name_overrides[b["id"]])
                b["name"] = new_nm
                if isinstance(b.get("tags"), dict) and "name" in b["tags"]:
                    b["tags"]["name"] = new_nm

    # Apply LOD2 landmark style & height metadata (v1.2 contract)
    lod2_cfg: dict[str, Any] = cfg.get("lod2_landmarks") or {}
    bldg_by_id = {b["id"]: b for b in buildings}
    gate_lm_to_bldg: dict[str, str] = {}
    if lod2_cfg:
        for b in buildings:
            if b["id"] in lod2_cfg:
                lcfg = lod2_cfg[b["id"]]
                b["lod"] = "lod2"
                if lcfg.get("height"):
                    b["height"] = float(lcfg["height"])
                    b["height_source"] = str(lcfg.get("height_source") or "photo_estimated")
                    b["confidence"] = str(lcfg.get("confidence") or "medium")
                style_obj: dict[str, Any] = {
                    "preset": lcfg.get("preset"),
                    "roof": lcfg.get("roof", "flat"),
                    "facade": lcfg.get("facade", "standard"),
                    "palette": lcfg.get("palette") or {},
                }
                pair_id = lcfg.get("pair_building_id")
                if pair_id and pair_id in bldg_by_id:
                    style_obj["pair_building_id"] = pair_id
                    style_obj["pair_polygon"] = bldg_by_id[pair_id]["polygon"]
                b["style"] = style_obj
                b["custom_asset"] = lcfg.get("custom_asset")
                if lcfg.get("gate_landmark_name"):
                    gate_lm_to_bldg[str(lcfg["gate_landmark_name"])] = b["id"]

    # Suppress secondary paired OSM buildings so twin gatehouses do not overlap
    suppress_ids = set(cfg.get("suppress_building_ids") or [])
    if suppress_ids:
        buildings = [b for b in buildings if b["id"] not in suppress_ids]

    # Add configured POI landmarks (e.g. nearby metro stations), linking to existing OSM building if present
    for poi in cfg.get("poi_landmarks") or []:
        plon, plat = float(poi["lon"]), float(poi["lat"])
        px, py = transformer.transform(plon, plat)
        px, py = round(float(px), 2), round(float(py), 2)
        pname = str(poi["name"])
        pid = str(poi.get("id") or f"poi:{lm_idx}")
        pt = Point(px, py)
        b_id = None
        z_top = 8.0
        matched_b = None
        for b in buildings:
            bp = Polygon(b["polygon"])
            if bp.contains(pt) or bp.distance(pt) <= 15.0:
                matched_b = b
                break
        if matched_b is not None:
            b_id = matched_b["id"]
            if not matched_b.get("name"):
                matched_b["name"] = pname
            z_top = float(matched_b.get("height") or 8.0)
        else:
            pav = poi.get("pavilion")
            if pav and len(pav) == 3:
                pw, pd, ph = float(pav[0]), float(pav[1]), float(pav[2])
                hx, hy = pw / 2.0, pd / 2.0
                ring = [
                    [round(px - hx, 3), round(py - hy, 3)],
                    [round(px + hx, 3), round(py - hy, 3)],
                    [round(px + hx, 3), round(py + hy, 3)],
                    [round(px - hx, 3), round(py + hy, 3)],
                    [round(px - hx, 3), round(py - hy, 3)],
                ]
                pav_poly = Polygon(ring)
                if not any(pav_poly.intersects(Polygon(b["polygon"])) for b in buildings):
                    b_id = pid
                    buildings.append(
                        {
                            "id": b_id,
                            "name": pname,
                            "polygon": ring,
                            "holes": [],
                            "height": ph,
                            "levels": None,
                            "min_height": 0.0,
                            "roof": defaults["roof"],
                            "tags": {"railway": "station", "station": "subway", "source": "osm_node"},
                        }
                    )
                    record_bounds(ring)
                    z_top = ph
        record_bounds([[px, py]])
        lm_entry: dict[str, Any] = {
            "id": f"lm:{lm_idx}",
            "name": pname,
            "category": str(poi.get("category", "transit")),
            "priority": int(poi.get("priority", 1)),
            "position": [px, py, round(z_top, 2)],
            "building_id": b_id,
            "description": poi.get("description"),
        }
        if poi.get("meta"):
            lm_entry["meta"] = dict(poi["meta"])
        landmarks.append(lm_entry)
        lm_idx += 1

    # Build campus_boundary + gates (v0.2)
    campus_boundary: dict[str, Any] | None = None
    if boundary_poly is not None:
        b_polys = _extract_polygons(boundary_poly, clip_geom, min_area=100.0)
        if b_polys:
            bp = max(b_polys, key=lambda p: p.area)
            b_ring = _round_coords(list(bp.exterior.coords))
            record_bounds(b_ring)
            gates_out: list[dict[str, Any]] = []
            seen_gates: set[str] = set()
            gate_id_map = {"南门": "gate:south", "北门": "gate:north", "东门": "gate:east", "西门": "gate:west", "东北门": "gate:northeast"}
            for gn in gate_nodes:
                nm = gn["name"]
                if nm in seen_gates:
                    continue
                pt = Point(gn["x"], gn["y"])
                if clip_geom is not None and not clip_geom.contains(pt):
                    continue
                seen_gates.add(nm)
                gx, gy = round(float(gn["x"]), 2), round(float(gn["y"]), 2)
                record_bounds([[gx, gy]])
                gate_full_name = f"九龙湖校区{nm}"
                gate_aliases = [nm, f"九龙湖{nm}", f"东南大学{nm}"]
                if nm == "南门":
                    gate_aliases.append("正门")
                gate_bid = gate_lm_to_bldg.get(gate_full_name)
                gate_lm_id = f"lm:{lm_idx}"
                gates_out.append(
                    {
                        "id": gate_id_map.get(nm, f"gate:{len(gates_out)+1}"),
                        "name": gate_full_name,
                        "aliases": gate_aliases,
                        "position": [gx, gy, 0.0],
                        "building_id": gate_bid,
                        "landmark_id": gate_lm_id,
                    }
                )
                landmarks.append(
                    {
                        "id": gate_lm_id,
                        "name": gate_full_name,
                        "aliases": gate_aliases,
                        "category": "gate",
                        "priority": 1,
                        "position": [gx, gy, 6.0],
                        "building_id": gate_bid,
                        "confidence": "high",
                    }
                )
                lm_idx += 1
            campus_boundary = {
                "polygon": b_ring,
                "gates": gates_out,
            }

    # Note: paired gate landmarks sit on road centerline (>15m from single wing polygon), so keep building_id=None

    # Instantiate lod2_poi_structures (gates without OSM building polygons, e.g. west/northeast gates)
    for poi_s in cfg.get("lod2_poi_structures") or []:
        lm_name = str(poi_s.get("landmark_name") or poi_s.get("name") or "")
        target_lm = next((lm for lm in landmarks if lm.get("name") == lm_name), None)
        if target_lm is None:
            continue
        gx, gy = float(target_lm["position"][0]), float(target_lm["position"][1])
        road_ang_deg = float(poi_s.get("road_angle_deg", 0.0))
        # Span axis u is perpendicular to the incoming road; depth axis v is along the road
        rad = math.radians(road_ang_deg)
        vx, vy = math.cos(rad), math.sin(rad)
        ux, uy = -vy, vx
        fp_size = poi_s.get("footprint_size") or [16.0, 4.0]
        hu, hv = float(fp_size[0]) * 0.5, float(fp_size[1]) * 0.5
        corners = [
            [round(gx - hu * ux - hv * vx, 3), round(gy - hu * uy - hv * vy, 3)],
            [round(gx + hu * ux - hv * vx, 3), round(gy + hu * uy - hv * vy, 3)],
            [round(gx + hu * ux + hv * vx, 3), round(gy + hu * uy + hv * vy, 3)],
            [round(gx - hu * ux + hv * vx, 3), round(gy - hu * uy + hv * vy, 3)],
        ]
        # Ensure CCW polygon orientation
        poly_check = orient(Polygon(corners), sign=1.0)
        ring = _round_coords(list(poly_check.exterior.coords))
        sid = str(poi_s.get("id") or f"poi_struct:{lm_idx}")
        sh = float(poi_s.get("height", 8.0))
        buildings.append(
            {
                "id": sid,
                "name": str(poi_s.get("name") or lm_name),
                "polygon": ring,
                "holes": [],
                "height": sh,
                "levels": None,
                "min_height": 0.0,
                "roof": str(poi_s.get("roof", "flat")),
                "tags": {"barrier": "gate", "is_landmark": "true", "landmark_category": "gate", "source": "lod2_poi_structure"},
                "lod": "lod2",
                "style": {
                    "preset": poi_s.get("preset"),
                    "roof": poi_s.get("roof", "flat"),
                    "facade": poi_s.get("facade", "standard"),
                    "palette": poi_s.get("palette") or {},
                    "road_angle_deg": road_ang_deg,
                },
                "custom_asset": poi_s.get("custom_asset"),
            }
        )
        record_bounds(ring)
        target_lm["building_id"] = sid
        target_lm["position"] = [round(gx, 2), round(gy, 2), round(sh, 2)]
        if campus_boundary and campus_boundary.get("gates"):
            for g_rec in campus_boundary["gates"]:
                if g_rec.get("name") == lm_name:
                    g_rec["building_id"] = sid

    if all_xs and all_ys:
        bounds = {
            "min_x": round(min(all_xs), 3),
            "min_y": round(min(all_ys), 3),
            "max_x": round(max(all_xs), 3),
            "max_y": round(max(all_ys), 3),
        }
    else:
        bounds = {"min_x": 0.0, "min_y": 0.0, "max_x": 0.0, "max_y": 0.0}

    # Attach real OSM entrance=* nodes to matching buildings (v0.4)
    if entrance_nodes:
        bldg_polys_for_ent = [(b, Polygon(b["polygon"])) for b in buildings if len(b.get("polygon") or []) >= 3]
        for en in entrance_nodes:
            ep = Point(en["x"], en["y"])
            best_b = None
            best_d = 10.0
            best_poly = None
            for b, bp in bldg_polys_for_ent:
                d = bp.exterior.distance(ep)
                if d < best_d:
                    best_d = d
                    best_b = b
                    best_poly = bp
            if best_b is not None and best_poly is not None:
                proj_pt = best_poly.exterior.interpolate(best_poly.exterior.project(ep))
                etype = en.get("entrance_type", "yes")
                norm_type = "main" if etype in ("main", "yes") else ("side" if etype in ("secondary", "service") else "pedestrian")
                ents = best_b.setdefault("entrances", [])
                ents.append(
                    {
                        "id": f"{best_b['id']}#ent:{len(ents)}",
                        "name": en.get("name") or f"{best_b.get('name') or '建筑'}入口",
                        "position": [round(float(proj_pt.x), 3), round(float(proj_pt.y), 3)],
                        "type": norm_type,
                        "walkable": True,
                        "bikeable": False,
                        "confidence": "high",
                        "source": "osm_entrance",
                    }
                )

    # Populate standard Chinese aliases on landmarks & their linked buildings (v0.4)
    _CN_NUM = {"1": "一", "2": "二", "3": "三", "4": "四", "5": "五", "6": "六", "7": "七", "8": "八"}
    _STD_ALIASES: dict[str, list[str]] = {
        "李文正图书馆": ["图书馆", "李文正馆", "九龙湖图书馆"],
        "九龙湖体育馆": ["体育馆", "钢菊"],
        "焦廷标馆": ["焦馆"],
        "圆形报告厅": ["圆报"],
        "大学生活动中心": ["大活"],
        "行政办公楼": ["行政楼"],
        "地铁3号线·东大九龙湖校区站": ["东大九龙湖校区站", "3号线", "地铁3号线"],
        "地铁5号线·九龙湖南站": ["九龙湖南站", "5号线", "地铁5号线"],
    }
    bldg_lookup = {b["id"]: b for b in buildings}
    for lm in landmarks:
        lname = str(lm.get("name") or "")
        aliases = list(lm.get("aliases") or [])
        if lname in _STD_ALIASES:
            for a in _STD_ALIASES[lname]:
                if a not in aliases:
                    aliases.append(a)
        if lname.startswith("教学楼") and len(lname) == 4 and lname[3] in _CN_NUM:
            dig = lname[3]
            cn = _CN_NUM[dig]
            for a in (f"教{dig}", f"教{cn}", f"{cn}教", f"教学楼{cn}"):
                if a not in aliases:
                    aliases.append(a)
        if aliases:
            lm["aliases"] = aliases
            bid = lm.get("building_id")
            if bid and bid in bldg_lookup:
                b_al = bldg_lookup[bid].setdefault("aliases", [])
                for a in aliases:
                    if a not in b_al:
                        b_al.append(a)
        lm.setdefault("confidence", "high" if lm.get("category") in ("gate", "transit") else "medium")

    _apply_building_calibration(buildings, landmarks, defaults, cfg_path, cfg)

    scene: dict[str, Any] = {
        "schema_version": "0.4",
        "name": scene_name,
        "crs": {
            "input": "EPSG:4326",
            "local": "ENU",
            "up_axis": "z",
            "unit": "meter",
        },
        "origin": {"lon": lon0, "lat": lat0, "alt": 0.0},
        "bounds": bounds,
        "defaults": defaults,
        "buildings": buildings,
        "roads": roads,
        "water": water,
        "green": green,
        "campus_boundary": campus_boundary,
        "landmarks": landmarks,
        "routing_graph": None,
        "terrain": None,
        "sources": [source_info],
    }

    from .nav_graph import build_routing_graph, to_road_graph_json
    routing_graph = build_routing_graph(scene, snap_tol_m=1.0)
    scene["routing_graph"] = routing_graph

    errs = validate_scene(scene)
    if errs:
        raise ValueError(f"Generated scene failed validation: {errs[:5]}")

    out_path_dir = Path(out_dir).resolve() if out_dir else (cfg_path.parent / cfg.get("output_dir", "processed")).resolve()
    out_path_dir.mkdir(parents=True, exist_ok=True)
    with open(out_path_dir / "campus_scene.json", "w", encoding="utf-8") as f:
        json.dump(scene, f, ensure_ascii=False, indent=2)
    _write_debug_geojson(scene, out_path_dir / "features.geojson")

    road_graph = to_road_graph_json(scene, routing_graph)
    with open(out_path_dir / "road_graph.json", "w", encoding="utf-8") as f:
        json.dump(road_graph, f, ensure_ascii=False, separators=(",", ":"))

    stem = cfg.get("output_stem") or scene_name
    with open(out_path_dir / "active_scene.json", "w", encoding="utf-8") as f:
        json.dump(
            {
                "scene_id": scene_name,
                "scene_json": "campus_scene.json",
                "glb": f"{stem}.glb",
                "road_graph": "road_graph.json",
            },
            f,
            ensure_ascii=False,
            indent=2,
        )
    return scene
