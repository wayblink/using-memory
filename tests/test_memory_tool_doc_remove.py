"""``remove-doc`` must delete the file *and* its docs/index.json entry.

A doc lives in two places: the physical file under ``docs/`` and an entry in
``docs/index.json``. Deleting only one of them leaves the kind of rot
``maintain`` later "repairs" into a fresh (wrong) entry, so every case below
asserts both halves. The command is intentionally hard-delete only: the docs
tree lives in a git repo, so recovery is ``git checkout -- docs/...``.
"""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
TOOL = ROOT / "scripts" / "memory_tool.py"


class RemoveDocTests(unittest.TestCase):
    def run_tool(self, *args, expect_ok=True):
        env = os.environ.copy()
        env.pop("USING_MEMORY_CONFIG", None)
        proc = subprocess.run(
            [sys.executable, str(TOOL), *args],
            cwd=ROOT,
            env=env,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        if expect_ok:
            self.assertEqual(proc.returncode, 0, proc.stderr)
            return json.loads(proc.stdout)
        self.assertNotEqual(proc.returncode, 0, proc.stdout)
        return proc

    def make_repo(self, base: Path, documents: dict[str, dict] | None = None) -> Path:
        repo = base / "primary"
        (repo / ".git").mkdir(parents=True)
        scoped = repo / "main"
        (scoped / "log").mkdir(parents=True)
        (scoped / "local").mkdir()
        (scoped / "docs").mkdir()
        (scoped / "MEMORY.md").write_text("# memory\n", encoding="utf-8")
        (scoped / "SPEC.md").write_text("# spec\n", encoding="utf-8")
        docs = documents or {}
        (scoped / "docs" / "index.json").write_text(
            json.dumps({"version": 1, "documents": list(docs.values())}),
            encoding="utf-8",
        )
        for rel in docs:
            path = scoped / "docs" / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(f"# {rel}\n", encoding="utf-8")
        return repo

    def write_config(self, path: Path, primary: Path) -> None:
        path.write_text(
            f"""version: 1
memory_roots:
  - path: {primary}
    role: primary
    writable: true
    namespace: main
    machine_id: primary-machine
    priority: 100
defaults:
  read_today: true
  read_yesterday: true
  log_days: 0
  load_docs_on_demand: true
""",
            encoding="utf-8",
        )

    def entry(self, rel: str, title: str) -> dict:
        return {
            "path": rel,
            "title": title,
            "type": "wiki",
            "modified": "2026-05-06",
            "projects": [],
            "tags": [],
        }

    def index_paths(self, repo: Path) -> list[str]:
        index = json.loads((repo / "main" / "docs" / "index.json").read_text(encoding="utf-8"))
        return [d["path"] for d in index["documents"]]

    def test_remove_doc_deletes_file_and_index_entry(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            repo = self.make_repo(base, {"junk-upload.md": self.entry("junk-upload.md", "Junk")})
            config = base / "config.yaml"
            self.write_config(config, repo)
            doc_path = repo / "main" / "docs" / "junk-upload.md"

            result = self.run_tool(
                "remove-doc", "--config", str(config), "--doc", "junk-upload.md", "--json"
            )

            self.assertTrue(result["changed"])
            self.assertTrue(result["index_entry_removed"])
            self.assertEqual(Path(result["path"]).resolve(), doc_path.resolve())
            self.assertFalse(doc_path.exists())
            self.assertEqual(self.index_paths(repo), [])

    def test_remove_doc_leaves_other_documents_alone(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            repo = self.make_repo(
                base,
                {
                    "keep.md": self.entry("keep.md", "Keep"),
                    "junk.md": self.entry("junk.md", "Junk"),
                },
            )
            config = base / "config.yaml"
            self.write_config(config, repo)

            self.run_tool("remove-doc", "--config", str(config), "--doc", "junk.md", "--json")

            self.assertEqual(self.index_paths(repo), ["keep.md"])
            self.assertTrue((repo / "main" / "docs" / "keep.md").exists())
            self.assertFalse((repo / "main" / "docs" / "junk.md").exists())

    def test_remove_doc_handles_file_missing_from_index(self):
        """Unindexed files are the most common junk; deleting them must work."""
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            repo = self.make_repo(base, {})
            config = base / "config.yaml"
            self.write_config(config, repo)
            stray = repo / "main" / "docs" / "stray.md"
            stray.write_text("# stray\n", encoding="utf-8")

            result = self.run_tool(
                "remove-doc", "--config", str(config), "--doc", "stray.md", "--json"
            )

            self.assertTrue(result["changed"])
            self.assertFalse(result["index_entry_removed"])
            self.assertFalse(stray.exists())

    def test_remove_doc_missing_file_fails_without_touching_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            repo = self.make_repo(base, {"keep.md": self.entry("keep.md", "Keep")})
            config = base / "config.yaml"
            self.write_config(config, repo)

            proc = self.run_tool(
                "remove-doc", "--config", str(config), "--doc", "ghost.md", "--json",
                expect_ok=False,
            )

            self.assertIn("not found", proc.stderr)
            self.assertEqual(self.index_paths(repo), ["keep.md"])

    def test_remove_doc_dry_run_reports_without_deleting(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            repo = self.make_repo(base, {"junk.md": self.entry("junk.md", "Junk")})
            config = base / "config.yaml"
            self.write_config(config, repo)

            result = self.run_tool(
                "remove-doc", "--config", str(config), "--doc", "junk.md",
                "--dry-run", "--json",
            )

            self.assertFalse(result["changed"])
            self.assertTrue(result["would_remove"])
            self.assertTrue(result["index_entry_present"])
            self.assertTrue((repo / "main" / "docs" / "junk.md").exists())
            self.assertEqual(self.index_paths(repo), ["junk.md"])

    def test_remove_doc_prunes_empty_subdirectory(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            repo = self.make_repo(
                base, {"tmp/scratch.md": self.entry("tmp/scratch.md", "Scratch")}
            )
            config = base / "config.yaml"
            self.write_config(config, repo)

            self.run_tool(
                "remove-doc", "--config", str(config), "--doc", "tmp/scratch.md", "--json"
            )

            self.assertFalse((repo / "main" / "docs" / "tmp").exists())
            self.assertTrue((repo / "main" / "docs").exists())
            self.assertTrue((repo / "main" / "docs" / "index.json").exists())

    def test_remove_doc_rejects_path_escape(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            repo = self.make_repo(base, {})
            config = base / "config.yaml"
            self.write_config(config, repo)
            victim = repo / "main" / "MEMORY.md"

            proc = self.run_tool(
                "remove-doc", "--config", str(config), "--doc", "../MEMORY.md", "--json",
                expect_ok=False,
            )

            self.assertIn("invalid doc name", proc.stderr)
            self.assertTrue(victim.exists())


if __name__ == "__main__":
    unittest.main()
