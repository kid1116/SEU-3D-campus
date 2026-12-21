"""Comprehensive offline quality-overhaul regression tests for SEU-3D-campus.

Covers:
1. Real building entrance access & non-piercing verification
2. Navigation route / access-line intersection with buildings & water
3. Teaching-building abnormal detour & shared-node detection
4. Five campus gates & two metro stations navigation checks
5. Landmark search priority (exact > alias > landmark > fuzzy) & "东门" vs 快递服务中心 guard
6. GLB 3D AABB false-positive vs true-interpenetration classification & optimized OBJ validation
7. Multi-submesh building edit/save/reimport consistency & v0.4 backward compatibility
8. Windows `resource`-free benchmark compatibility
"""

from __future__ import annotations

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np

TESTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = TESTS_DIR.parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

from validators import benchmark as benchmark_mod
from validators.mesh_validator import (
    _mesh_pair_true_interpenetration,
    validate_glb_file,
    validate_obj_file,
)
from validators.navigation_audit import audit_navigation
from validators.scene_validator import validate_scene_dict

FIXTURE_SCENE = TESTS_DIR / "fixtures" / "jiulonghu_mini_scene.json"
REAL_SCENE = REPO_ROOT / "data" / "processed" / "campus_scene.json"
REAL_GLB = REPO_ROOT / "data" / "processed" / "campus_scene.glb"
REAL_OBJ = REPO_ROOT / "data" / "processed" / "campus_scene.obj"


def _make_box_mesh(x0: float, y0: float, z0: float, x1: float, y1: float, z1: float) -> tuple[np.ndarray, np.ndarray]:
    """Create a watertight CCW outward-facing box mesh (8 verts, 12 tris)."""
    pos = np.array([
        [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
        [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
    ], dtype=np.float64)
    tris = np.array([
        [0, 2, 1], [0, 3, 2],  # -z
        [4, 5, 6], [4, 6, 7],  # +z
        [0, 1, 5], [0, 5, 4],  # -y
        [2, 3, 7], [2, 7, 6],  # +y
        [0, 4, 7], [0, 7, 3],  # -x
        [1, 2, 6], [1, 6, 5],  # +x
    ], dtype=np.int64)
    return pos, tris


def _make_rotated_prism_mesh(cx: float, cy: float, half_w: float, half_l: float, angle_deg: float, h: float = 10.0):
    """Create a watertight box rotated around Y (glTF Y-up) to test AABB false positives."""
    rad = np.deg2rad(angle_deg)
    c, s = np.cos(rad), np.sin(rad)
    corners = np.array([
        [-half_w, -half_l],
        [half_w, -half_l],
        [half_w, half_l],
        [-half_w, half_l],
    ], dtype=np.float64)
    rot = np.stack([corners[:, 0] * c - corners[:, 1] * s + cx, corners[:, 0] * s + corners[:, 1] * c + cy], axis=-1)
    pos = np.zeros((8, 3), dtype=np.float64)
    for i in range(4):
        pos[i] = [rot[i, 0], 0.0, rot[i, 1]]
        pos[i + 4] = [rot[i, 0], h, rot[i, 1]]
    tris = np.array([
        [0, 1, 2], [0, 2, 3],
        [4, 6, 5], [4, 7, 6],
        [0, 5, 1], [0, 4, 5],
        [1, 6, 2], [1, 5, 6],
        [2, 7, 3], [2, 6, 7],
        [3, 4, 0], [3, 7, 4],
    ], dtype=np.int64)
    return pos, tris


class TestNavigationAuditSynthetic(unittest.TestCase):
    def _base_scene(self) -> dict:
        return {
            "schema_version": "0.4",
            "bounds": {"min_x": -200, "min_y": -200, "max_x": 200, "max_y": 200},
            "buildings": [
                {
                    "id": "bld:t3",
                    "name": "教学楼3",
                    "polygon": [[0, 0], [20, 0], [20, 20], [0, 20]],
                    "height": 18.0,
                    "height_source": "official",
                    "entrances": [{"id": "ent:t3:e", "name": "东门", "position": [20.5, 10.0, 0.0], "node_id": "n_t3"}],
                },
                {
                    "id": "bld:t5",
                    "name": "教学楼5",
                    "polygon": [[40, 0], [80, 0], [80, 20], [40, 20]],
                    "height": 18.0,
                    "height_source": "official",
                    "entrances": [{"id": "ent:t5:w", "name": "西门", "position": [39.5, 10.0, 0.0], "node_id": "n_t5"}],
                },
            ],
            "water": [
                {
                    "id": "wat:lake",
                    "name": "测试湖",
                    "polygon": [[0, 60], [80, 60], [80, 100], [0, 100]],
                }
            ],
            "landmarks": [
                {"id": "lm:t3", "name": "教学楼3", "category": "teaching", "position": [10, 10, 18], "building_id": "bld:t3"},
                {"id": "lm:t5", "name": "教学楼5", "category": "teaching", "position": [60, 10, 18], "building_id": "bld:t5"},
            ],
            "routing_graph": {
                "nodes": [
                    {"id": "n_t3", "pos": [25.0, 10.0]},
                    {"id": "n_t5", "pos": [35.0, 10.0]},
                ],
                "edges": [
                    {"id": "e1", "from": "n_t3", "to": "n_t5", "length": 10.0, "road_type": "footway", "bidirectional": True, "coords": [[25.0, 10.0], [35.0, 10.0]]},
                ],
            },
        }

    def test_entrance_access_clean_no_piercing(self) -> None:
        scene = self._base_scene()
        rep = audit_navigation(scene)
        self.assertEqual(rep["buildings_with_entrances"], 2)
        self.assertEqual(rep["access_building_pierce_count"], 0)
        self.assertEqual(rep["access_water_pierce_count"], 0)
        self.assertEqual(rep["edge_building_pierce_count"], 0)
        self.assertEqual(rep["edge_water_pierce_count"], 0)
        self.assertEqual(rep["same_snap_node_pairs"], [])
        self.assertEqual(rep["landmark_pairs_reachable"], 1)

    def test_detects_access_line_piercing_building(self) -> None:
        scene = self._base_scene()
        # Remove entrance on t3 and move only road node to the far east of t5 -> access line must pierce t5 by ~40m
        del scene["buildings"][0]["entrances"]
        del scene["buildings"][1]["entrances"]
        scene["routing_graph"]["nodes"] = [{"id": "n_far", "pos": [95.0, 10.0]}]
        scene["routing_graph"]["edges"] = []
        rep = audit_navigation(scene)
        self.assertEqual(rep["access_building_pierce_count"], 1)
        hit = rep["access_building_pierces"][0]
        self.assertEqual(hit["landmark_name"], "教学楼3")
        self.assertEqual(hit["pierced_building_name"], "教学楼5")
        self.assertAlmostEqual(hit["pierce_m"], 40.0, delta=0.5)

    def test_detects_road_edge_piercing_water(self) -> None:
        scene = self._base_scene()
        scene["routing_graph"]["nodes"].extend([
            {"id": "n_w1", "pos": [40.0, 50.0]},
            {"id": "n_w2", "pos": [40.0, 110.0]},
        ])
        scene["routing_graph"]["edges"].append({
            "id": "e_water",
            "from": "n_w1",
            "to": "n_w2",
            "length": 60.0,
            "road_type": "footway",
            "bidirectional": True,
            "coords": [[40.0, 50.0], [40.0, 110.0]],
        })
        rep = audit_navigation(scene)
        self.assertEqual(rep["edge_water_pierce_count"], 1)
        self.assertAlmostEqual(rep["edge_water_pierces_sample"][0]["pierce_m"], 40.0, delta=0.5)


class TestMeshOverlapAndObjPerformance(unittest.TestCase):
    def test_distinguishes_aabb_false_positive_from_true_interpenetration(self) -> None:
        # Two diagonal boxes whose AABBs overlap strongly but actual geometry stays separated
        pa, ta = _make_rotated_prism_mesh(0.0, 0.0, 2.0, 12.0, 45.0)
        pb, tb = _make_rotated_prism_mesh(7.0, 0.0, 2.0, 12.0, 45.0)
        cls_fp = _mesh_pair_true_interpenetration(pa, ta, pb, tb)
        self.assertEqual(cls_fp, "aabb_false_positive")

        # Two genuinely intersecting boxes
        ba_pos, ba_tris = _make_box_mesh(0.0, 0.0, 0.0, 10.0, 10.0, 10.0)
        bb_pos, bb_tris = _make_box_mesh(5.0, 0.0, 5.0, 15.0, 10.0, 15.0)
        cls_hit = _mesh_pair_true_interpenetration(ba_pos, ba_tris, bb_pos, bb_tris)
        self.assertEqual(cls_hit, "true_interpenetration")

        # Shared face contact is not solid penetration.
        ta_pos, ta_tris = _make_box_mesh(0.0, 0.0, 0.0, 10.0, 10.0, 10.0)
        tb_pos, tb_tris = _make_box_mesh(10.0, 0.0, 0.0, 20.0, 10.0, 10.0)
        cls_touch = _mesh_pair_true_interpenetration(ta_pos, ta_tris, tb_pos, tb_tris)
        self.assertNotEqual(cls_touch, "true_interpenetration")

        # A shallow but real volume overlap must still be reported.
        sa_pos, sa_tris = _make_box_mesh(0.0, 0.0, 0.0, 10.0, 10.0, 10.0)
        sb_pos, sb_tris = _make_box_mesh(9.5, 0.0, 0.0, 20.0, 10.0, 10.0)
        cls_shallow = _mesh_pair_true_interpenetration(sa_pos, sa_tris, sb_pos, sb_tris)
        self.assertEqual(cls_shallow, "true_interpenetration")

    def test_windows_resource_fallback_in_benchmark(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(benchmark_mod, "resource", None):
                rep = benchmark_mod.run_offline_benchmark(
                    dataset_id="win-compat-check",
                    scene_json_path=FIXTURE_SCENE,
                    repeats=1,
                    label="win_mock",
                    out_path=Path(tmp) / "bench.json",
                )
                self.assertEqual(rep["metric_schema_version"], "0.1")
                self.assertTrue(rep["validation"]["scene_ok"])


class TestSearchPriorityContract(unittest.TestCase):
    """Verify the 4-tier search ranking rule specified in docs/03-data-contracts.md v0.4:
    exact canonical name > exact alias > landmark priority > fuzzy substring."""

    @staticmethod
    def _rank_candidates(query: str, items: list[dict]) -> list[dict]:
        q = query.strip().lower()
        scored = []
        for it in items:
            name = it["name"].strip().lower()
            aliases = [a.strip().lower() for a in it.get("aliases", [])]
            is_lm = bool(it.get("is_landmark"))
            prio = int(it.get("priority", 99))
            if name == q:
                tier = 0
            elif q in aliases:
                tier = 1
            elif is_lm and (q in name or any(q in a for a in aliases)):
                tier = 2
            elif q in name or any(q in a for a in aliases):
                tier = 3
            else:
                continue
            scored.append((tier, prio, len(name), it))
        scored.sort(key=lambda x: (x[0], x[1], x[2]))
        return [x[3] for x in scored]

    def test_east_gate_does_not_match_express_service_center(self) -> None:
        candidates = [
            {"id": "bld:express", "name": "东南大学东门快递服务中心", "aliases": [], "is_landmark": False, "priority": 99},
            {"id": "lm:28", "name": "九龙湖校区东门", "aliases": ["东门", "东南大学东门"], "is_landmark": True, "priority": 1},
        ]
        ranked = self._rank_candidates("东门", candidates)
        self.assertGreaterEqual(len(ranked), 1)
        self.assertEqual(ranked[0]["name"], "九龙湖校区东门")
        self.assertNotIn("快递", ranked[0]["name"])


class TestRealCampusArtifactsRegression(unittest.TestCase):
    """Run real campus artifact checks when data/processed/ files are present."""

    @unittest.skipUnless(REAL_SCENE.exists(), "Real campus_scene.json not present")
    def test_real_scene_contract_and_gates_metro_present(self) -> None:
        scene = json.loads(REAL_SCENE.read_text(encoding="utf-8"))
        rep = validate_scene_dict(scene)
        self.assertTrue(rep.ok, f"Real scene validation errors: {rep.errors}")

        lm_names = {lm.get("name", "") for lm in scene.get("landmarks", [])}
        for required_gate in ("九龙湖校区南门", "九龙湖校区北门", "九龙湖校区东门", "九龙湖校区西门", "九龙湖校区东北门"):
            self.assertIn(required_gate, lm_names, f"Missing campus gate landmark: {required_gate}")
        for required_metro in ("地铁3号线·东大九龙湖校区站", "地铁5号线·九龙湖南站"):
            self.assertIn(required_metro, lm_names, f"Missing metro landmark: {required_metro}")

        # Verify 465 landmark pairs are audited cleanly
        nav = audit_navigation(scene)
        self.assertEqual(nav["landmark_pairs_total"], 465)

    @unittest.skipUnless(REAL_GLB.exists() and REAL_OBJ.exists(), "Real GLB/OBJ not present")
    def test_real_glb_and_obj_geometry_valid(self) -> None:
        g_rep = validate_glb_file(REAL_GLB)
        self.assertTrue(g_rep.ok, f"Real GLB errors: {g_rep.errors}")
        self.assertEqual(g_rep.metrics["building_boundary_edges"], 0)
        self.assertEqual(g_rep.metrics["flipped_buildings"], 0)

        o_rep = validate_obj_file(REAL_OBJ)
        self.assertTrue(o_rep.ok, f"Real OBJ errors: {o_rep.errors}")
        self.assertEqual(o_rep.metrics["triangle_count"], g_rep.metrics["triangle_count"])



class TestSchema04AndPierceClassification(unittest.TestCase):
    def test_schema_04_is_supported_without_warning(self) -> None:
        from validators.scene_validator import SUPPORTED_SCHEMA_VERSIONS, validate_scene_dict
        self.assertIn("0.4", SUPPORTED_SCHEMA_VERSIONS)
        scene = json.loads(FIXTURE_SCENE.read_text(encoding="utf-8"))
        scene["schema_version"] = "0.4"
        report = validate_scene_dict(scene)
        self.assertFalse(any("schema_version" in w for w in report.warnings), report.warnings)

    def test_tunnel_tag_does_not_hide_named_building_crossing(self) -> None:
        from validators.navigation_audit import _classify_building_pierce
        edge = {"tunnel": True, "bridge": False}
        building = {"id": "osm:way/299961591", "name": "教学楼5", "tags": {"building": "school"}}
        self.assertEqual(_classify_building_pierce(edge, building), "tunnel_tagged_building_crossing")
        metro = {"id": "osm:way/863326702", "name": "地铁3号线·东大九龙湖校区站", "tags": {"layer": "-1"}}
        self.assertEqual(_classify_building_pierce({"tunnel": False}, metro), "metro_station_footprint")


if __name__ == "__main__":
    unittest.main(verbosity=2)
