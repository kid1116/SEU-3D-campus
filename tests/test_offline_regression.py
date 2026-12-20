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

if __name__ == "__main__":
    unittest.main(verbosity=2)
