"""Offline regression tests for campus-3d geometry quality, data contracts, and benchmarks."""

from __future__ import annotations

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

TESTS_DIR = Path(__file__).resolve().parent
if str(TESTS_DIR) not in sys.path:
    sys.path.insert(0, str(TESTS_DIR))

from fixtures.make_synthetic_assets import build_synthetic_glb_and_obj
from validators.benchmark import compare_reports, run_offline_benchmark
from validators.mesh_validator import enu_to_gltf, gltf_to_enu, validate_glb_file, validate_obj_file
from validators.scene_validator import validate_scene_dict, validate_scene_file


FIXTURE_SCENE = TESTS_DIR / "fixtures" / "jiulonghu_mini_scene.json"


class TestCoordinateTransform(unittest.TestCase):
    def test_enu_gltf_roundtrip_and_handedness(self) -> None:
        pts = np.array([[10.0, 25.0, 18.0], [-40.0, 12.5, 0.0], [0.0, 0.0, 24.0]])
        gltf_pts = enu_to_gltf(pts)
        # (x, y, z)_enu -> (x, z, -y)_gltf
        np.testing.assert_allclose(gltf_pts[0], [10.0, 18.0, -25.0])
        np.testing.assert_allclose(gltf_to_enu(gltf_pts), pts)

        # Verify pure rotation (det = +1) preserves right-handedness
        basis = np.eye(3)
        rot = enu_to_gltf(basis).T
        self.assertAlmostEqual(float(np.linalg.det(rot)), 1.0, places=9)


class TestSceneValidator(unittest.TestCase):
    def setUp(self) -> None:
        self.scene = json.loads(FIXTURE_SCENE.read_text(encoding="utf-8"))

    def test_valid_jiulonghu_mini_scene(self) -> None:
        report = validate_scene_file(FIXTURE_SCENE)
        self.assertTrue(report.ok, f"Unexpected errors: {report.errors}")
        self.assertEqual(report.metrics["building_count"], 3)
        self.assertEqual(report.metrics["building_overlap_pairs"], 0)

    def test_detects_degree_scale_error(self) -> None:
        bad = copy.deepcopy(self.scene)
        bad["bounds"] = {"min_x": 118.81, "min_y": 31.88, "max_x": 118.83, "max_y": 31.89}
        report = validate_scene_dict(bad)
        self.assertFalse(report.ok)
        self.assertTrue(any("degrees" in e for e in report.errors))

    def test_detects_building_overlap(self) -> None:
        bad = copy.deepcopy(self.scene)
        bad["buildings"].append({
            "id": "osm:way/seu_overlap_bad",
            "name": "重叠测试楼",
            "polygon": [[0.0, 0.0], [60.0, 0.0], [60.0, 40.0], [0.0, 40.0]],
            "height": 15.0,
        })
        report = validate_scene_dict(bad)
        self.assertFalse(report.ok)
        self.assertEqual(report.metrics["building_overlap_pairs"], 1)

    def test_detects_self_intersecting_polygon(self) -> None:
        bad = copy.deepcopy(self.scene)
        bad["buildings"][0]["polygon"] = [[-40, -20], [40, 20], [40, -20], [-40, 20]]
        report = validate_scene_dict(bad)
        self.assertFalse(report.ok)
        self.assertTrue(any("self-intersecting" in e for e in report.errors))


class TestMeshValidator(unittest.TestCase):
    def setUp(self) -> None:
        self.scene = json.loads(FIXTURE_SCENE.read_text(encoding="utf-8"))
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_dir = Path(self.tmp.name)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_valid_glb_and_obj_pass(self) -> None:
        glb_p = self.tmp_dir / "valid.glb"
        obj_p = self.tmp_dir / "valid.obj"
        build_synthetic_glb_and_obj(self.scene, glb_p, obj_p)

        r_glb = validate_glb_file(glb_p)
        self.assertTrue(r_glb.ok, f"GLB errors: {r_glb.errors}")
        self.assertEqual(r_glb.metrics["flipped_buildings"], 0)
        self.assertEqual(r_glb.metrics["building_boundary_edges"], 0)
        self.assertEqual(set(r_glb.metrics["categories_present"]), {"buildings", "roads", "water", "green"})

        r_obj = validate_obj_file(obj_p)
        self.assertTrue(r_obj.ok, f"OBJ errors: {r_obj.errors}")

    def test_detects_flipped_building_normals(self) -> None:
        glb_p = self.tmp_dir / "flipped.glb"
        obj_p = self.tmp_dir / "flipped.obj"
        build_synthetic_glb_and_obj(self.scene, glb_p, obj_p, flip_first_building=True)

        r_glb = validate_glb_file(glb_p)
        self.assertFalse(r_glb.ok)
        self.assertEqual(r_glb.metrics["flipped_buildings"], 1)

    def test_detects_broken_open_face(self) -> None:
        glb_p = self.tmp_dir / "broken.glb"
        obj_p = self.tmp_dir / "broken.obj"
        build_synthetic_glb_and_obj(self.scene, glb_p, obj_p, drop_first_building_top=True)

        r_glb = validate_glb_file(glb_p)
        self.assertFalse(r_glb.ok)
        self.assertGreater(r_glb.metrics["building_boundary_edges"], 0)


class TestBenchmarkAndDiff(unittest.TestCase):
    def test_benchmark_and_strict_comparison(self) -> None:
        scene = json.loads(FIXTURE_SCENE.read_text(encoding="utf-8"))
        with tempfile.TemporaryDirectory() as td:
            td_p = Path(td)
            glb_p = td_p / "mini.glb"
            obj_p = td_p / "mini.obj"
            build_synthetic_glb_and_obj(scene, glb_p, obj_p)

            base = run_offline_benchmark(
                dataset_id="seu-jiulonghu-core-mini",
                scene_json_path=FIXTURE_SCENE,
                glb_path=glb_p,
                obj_path=obj_p,
                repeats=3,
                label="baseline",
            )
            self.assertTrue(base["validation"]["scene_ok"])
            self.assertTrue(base["validation"]["glb_ok"])
            self.assertTrue(base["validation"]["obj_ok"])

            # Simulate a regressed & improved candidate under the exact same schema/dataset
            cand = copy.deepcopy(base)
            cand["label"] = "candidate"
            cand["metrics"]["glb_validate_ms"] = base["metrics"]["glb_validate_ms"] * 0.5
            cand["metrics"]["glb_bytes"] = int(base["metrics"]["glb_bytes"] * 1.5)
            diff = compare_reports(base, cand)
            self.assertTrue(any(x["metric"] == "glb_validate_ms" for x in diff["improved"]))
            self.assertTrue(any(x["metric"] == "glb_bytes" for x in diff["regressed"]))

            # Different dataset_id must be rejected
            wrong_ds = copy.deepcopy(base)
            wrong_ds["dataset_id"] = "other-campus"
            with self.assertRaises(ValueError):
                compare_reports(base, wrong_ds)




class TestContractV02(unittest.TestCase):
    def setUp(self) -> None:
        self.scene = json.loads(FIXTURE_SCENE.read_text(encoding="utf-8"))

    def test_v02_boundary_and_landmarks_pass(self) -> None:
        report = validate_scene_dict(self.scene)
        self.assertTrue(report.ok, f"Unexpected v0.2 errors: {report.errors}")
        self.assertTrue(report.metrics["has_campus_boundary"])
        self.assertEqual(report.metrics["gate_count"], 1)
        self.assertEqual(report.metrics["landmark_count"], 3)
        self.assertEqual(report.metrics["linked_landmark_count"], 2)

    def test_detects_missing_landmark_building_id(self) -> None:
        bad = copy.deepcopy(self.scene)
        bad["landmarks"][0]["building_id"] = "osm:way/does_not_exist"
        report = validate_scene_dict(bad)
        self.assertFalse(report.ok)
        self.assertTrue(any("missing building_id" in e for e in report.errors))

    def test_detects_drifted_landmark_position(self) -> None:
        bad = copy.deepcopy(self.scene)
        bad["landmarks"][0]["position"] = [250.0, 200.0, 24.0]
        report = validate_scene_dict(bad)
        self.assertFalse(report.ok)
        self.assertTrue(any("away from linked building" in e for e in report.errors))

    def test_active_scene_pointer_validation(self) -> None:
        from validators.scene_validator import validate_active_scene_pointer

        with tempfile.TemporaryDirectory() as td:
            pdir = Path(td)
            sdir = pdir / "demo"
            sdir.mkdir()
            (sdir / "campus_scene.json").write_text("{}", encoding="utf-8")
            (sdir / "campus_scene.glb").write_bytes(b"glTF")
            (pdir / "active_scene.json").write_text(
                json.dumps({
                    "scene_id": "demo",
                    "scene_json": "demo/campus_scene.json",
                    "glb": "demo/campus_scene.glb",
                }),
                encoding="utf-8",
            )
            r_ok = validate_active_scene_pointer(pdir)
            self.assertTrue(r_ok.ok, r_ok.errors)

            (sdir / "campus_scene.glb").unlink()
            r_bad = validate_active_scene_pointer(pdir)
            self.assertFalse(r_bad.ok)



class TestRoutingGraphV03(unittest.TestCase):
    def _sample_scene_with_graph(self) -> dict:
        scene = json.loads(FIXTURE_SCENE.read_text(encoding="utf-8"))
        scene["schema_version"] = "0.3"
        scene["routing_graph"] = {
            "nodes": [
                {"id": "n0", "pos": [-120.0, 85.0]},
                {"id": "n1", "pos": [0.0, 0.0]},
                {"id": "n2", "pos": [0.0, -155.0]},
                {"id": "n3", "pos": [-80.0, -155.0]},
            ],
            "edges": [
                {"id": "e0", "from": "n0", "to": "n1", "length": 147.054, "road_type": "primary", "bidirectional": True, "coords": [[-120.0, 85.0], [0.0, 0.0]]},
                {"id": "e1", "from": "n1", "to": "n2", "length": 155.0, "road_type": "secondary", "bidirectional": True, "coords": [[0.0, 0.0], [0.0, -155.0]]},
                {"id": "e2", "from": "n2", "to": "n3", "length": 80.0, "road_type": "footway", "bidirectional": True, "coords": [[0.0, -155.0], [-80.0, -155.0]]},
            ],
        }
        return scene

    def test_valid_routing_graph_and_shortest_path(self) -> None:
        from validators.routing_validator import shortest_path, validate_routing_graph

        scene = self._sample_scene_with_graph()
        rep = validate_routing_graph(scene)
        self.assertTrue(rep.ok, f"Unexpected routing errors: {rep.errors}")
        self.assertEqual(rep.metrics["component_count"], 1)
        self.assertEqual(rep.metrics["landmark_pairs_reachable"], rep.metrics["landmark_pairs_total"])

        sp = shortest_path(scene["routing_graph"], "n0", "n3")
        self.assertIsNotNone(sp)
        dist, path = sp
        self.assertEqual(path, ["n0", "n1", "n2", "n3"])
        self.assertAlmostEqual(dist, 147.054 + 155.0 + 80.0, places=2)

    def test_detects_disconnected_graph_and_length_mismatch(self) -> None:
        from validators.routing_validator import validate_routing_graph

        scene = self._sample_scene_with_graph()
        scene["routing_graph"]["edges"][0]["length"] = 999.0
        scene["routing_graph"]["edges"].pop()  # disconnect n3 (lm-lake)
        rep = validate_routing_graph(scene)
        self.assertFalse(rep.ok)
        self.assertEqual(rep.metrics["length_mismatches"], 1)
        self.assertEqual(rep.metrics["component_count"], 2)
        self.assertLess(rep.metrics["landmark_pairs_reachable"], rep.metrics["landmark_pairs_total"])

    def test_transit_landmarks_and_campus_reachability(self) -> None:
        from validators.routing_validator import validate_routing_graph

        scene = self._sample_scene_with_graph()
        # Expand bounds to host an off-campus metro station outside campus_boundary
        scene["bounds"]["max_x"] = 400.0
        scene["bounds"]["min_y"] = -400.0
        scene["landmarks"].append({
            "id": "lm-metro-3",
            "name": "地铁3号线·东大九龙湖校区站",
            "category": "transit",
            "position": [320.0, -320.0, 0.0],
            "building_id": None,
            "priority": 1,
            "meta": {"line": "3号线", "color": "#009A44"},
        })
        scene["routing_graph"]["nodes"].append({"id": "n4", "pos": [320.0, -320.0]})
        scene["routing_graph"]["edges"].append({
            "id": "e3", "from": "n2", "to": "n4", "length": 360.035,
            "road_type": "primary", "bidirectional": True,
            "coords": [[0.0, -155.0], [320.0, -320.0]],
        })

        rep_scene = validate_scene_dict(scene)
        self.assertTrue(rep_scene.ok, f"Unexpected scene errors: {rep_scene.errors}")
        self.assertEqual(rep_scene.metrics["transit_landmark_count"], 1)

        rep_route = validate_routing_graph(scene)
        self.assertTrue(rep_route.ok, f"Unexpected routing errors: {rep_route.errors}")
        self.assertGreater(rep_route.metrics["transit_pairs_total"], 0)
        self.assertEqual(
            rep_route.metrics["transit_pairs_reachable"],
            rep_route.metrics["transit_pairs_total"],
        )

        # Invalid meta type should fail validation
        scene["landmarks"][-1]["meta"] = "3号线"
        rep_bad = validate_scene_dict(scene)
        self.assertFalse(rep_bad.ok)

if __name__ == "__main__":
    unittest.main(verbosity=2)
