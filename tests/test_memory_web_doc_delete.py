"""Doc deletion from the web UI: hard delete of the file *and* its index entry.

The doc page and the docs list both expose a delete button behind a
confirmation prompt. Deleting must remove the physical file under docs/ and,
when present, the matching ``docs/index.json`` entry — a half delete leaves
either a 404 in the index or a stray file that ``maintain`` re-indexes.
"""

import json
import sys
import tempfile
import unittest
from pathlib import Path

import yaml
from fastapi.testclient import TestClient


ROOT = Path(__file__).resolve().parents[1]
WEB_SRC = ROOT / "web" / "src"
if str(WEB_SRC) not in sys.path:
    sys.path.insert(0, str(WEB_SRC))

from memory_web.app import create_app


class DocDeleteTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        base = Path(self.tmp.name)
        self.memory_root = base / "memories"
        self.ns_root = self.memory_root / "main"
        # Write paths (upsert/remove) require a git-backed memory repo — that is
        # also what makes a hard delete recoverable via `git checkout`.
        (self.memory_root / ".git").mkdir(parents=True)
        (self.ns_root / "docs").mkdir(parents=True)
        (self.ns_root / "log").mkdir()
        (self.ns_root / "MEMORY.md").write_text("# Memory\n", encoding="utf-8")
        (self.ns_root / "SPEC.md").write_text("# Spec\n", encoding="utf-8")
        self.docs_dir = self.ns_root / "docs"
        (self.docs_dir / "index.json").write_text(
            json.dumps(
                {
                    "version": 1,
                    "documents": [
                        {
                            "path": "junk-upload.md",
                            "title": "Junk upload",
                            "type": "wiki",
                            "modified": "2026-05-06",
                            "projects": [],
                            "tags": [],
                        },
                        {
                            "path": "keep.md",
                            "title": "Keep me",
                            "type": "wiki",
                            "modified": "2026-05-06",
                            "projects": [],
                            "tags": [],
                        },
                    ],
                }
            ),
            encoding="utf-8",
        )
        (self.docs_dir / "junk-upload.md").write_text("# Junk upload\n", encoding="utf-8")
        (self.docs_dir / "keep.md").write_text("# Keep me\n", encoding="utf-8")
        # A file on disk with no index entry: the most common junk shape.
        (self.docs_dir / "stray.md").write_text("# Stray\n", encoding="utf-8")

        self.config_path = base / "config.yaml"
        self.config_path.write_text(
            yaml.safe_dump(
                {
                    "version": 1,
                    "memory_roots": [
                        {
                            "path": str(self.memory_root),
                            "role": "primary",
                            "writable": True,
                            "namespace": "main",
                            "machine_id": "test-main",
                            "priority": 100,
                        }
                    ],
                    "defaults": {
                        "read_today": True,
                        "read_yesterday": True,
                        "load_docs_on_demand": True,
                    },
                },
                sort_keys=False,
                allow_unicode=True,
            ),
            encoding="utf-8",
        )
        self.client = TestClient(create_app(config_path=str(self.config_path)))

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def index_paths(self) -> list[str]:
        index = json.loads((self.docs_dir / "index.json").read_text(encoding="utf-8"))
        return [d["path"] for d in index["documents"]]

    def test_delete_removes_file_and_index_entry(self):
        resp = self.client.post("/docs/junk-upload.md/delete", follow_redirects=False)

        self.assertEqual(resp.status_code, 303)
        self.assertEqual(resp.headers["location"], "/docs")
        self.assertFalse((self.docs_dir / "junk-upload.md").exists())
        self.assertEqual(self.index_paths(), ["keep.md"])

    def test_delete_keeps_other_documents_and_valid_json(self):
        self.client.post("/docs/junk-upload.md/delete", follow_redirects=False)

        self.assertTrue((self.docs_dir / "keep.md").exists())
        index = json.loads((self.docs_dir / "index.json").read_text(encoding="utf-8"))
        self.assertEqual(index["version"], 1)
        self.assertEqual(len(index["documents"]), 1)

    def test_delete_unindexed_file(self):
        self.assertNotIn("stray.md", self.index_paths())

        resp = self.client.post("/docs/stray.md/delete", follow_redirects=False)

        self.assertEqual(resp.status_code, 303)
        self.assertFalse((self.docs_dir / "stray.md").exists())
        self.assertEqual(self.index_paths(), ["junk-upload.md", "keep.md"])

    def test_delete_missing_doc_reports_error_without_deleting_anything(self):
        resp = self.client.post("/docs/ghost.md/delete", follow_redirects=False)

        self.assertEqual(resp.status_code, 303)
        self.assertIn("error=", resp.headers["location"])
        self.assertTrue((self.docs_dir / "keep.md").exists())
        self.assertEqual(self.index_paths(), ["junk-upload.md", "keep.md"])

    def test_doc_page_exposes_delete_with_confirmation(self):
        html = self.client.get("/docs/junk-upload.md").text

        self.assertIn('action="/docs/junk-upload.md/delete"', html)
        self.assertIn("data-confirm=", html)

    def test_docs_list_exposes_delete_with_confirmation(self):
        html = self.client.get("/docs").text

        self.assertIn('action="/docs/junk-upload.md/delete"', html)
        self.assertIn('action="/docs/stray.md/delete"', html)

    def test_confirmation_handler_is_registered_once_per_page(self):
        """base.html owns the confirm handler; pages must not add a second one."""
        for path in ("/docs", "/docs/junk-upload.md", "/memory", "/spec"):
            html = self.client.get(path).text
            self.assertEqual(
                html.count("dataset.confirm"),
                1,
                f"{path} should wire the confirm handler exactly once",
            )


if __name__ == "__main__":
    unittest.main()
