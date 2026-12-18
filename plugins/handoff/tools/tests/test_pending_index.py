import os
import subprocess
import tempfile
import unittest
from pathlib import Path

TOOLS_DIR = Path(__file__).resolve().parent.parent
SCRIPT_PATH = TOOLS_DIR / "pending_index.py"
FIXTURES_DIR = Path(__file__).resolve().parent / "fixtures"
REPO_ROOT = TOOLS_DIR.parent.parent.parent


class TestPendingIndex(unittest.TestCase):
    def test_en_fixture(self):
        fixture_text = (FIXTURES_DIR / "pending_en.md").read_text(encoding="utf-8")
        with tempfile.NamedTemporaryFile("w+", encoding="utf-8", suffix=".md", delete=False) as tf:
            tf.write(fixture_text)
            temp_path = Path(tf.name)

        try:
            # First run: build index
            res = subprocess.run(
                ["python3", str(SCRIPT_PATH), "--path", str(temp_path)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0, f"Script failed: {res.stderr}")

            updated_text = temp_path.read_text(encoding="utf-8")
            self.assertIn("## Index", updated_text)
            self.assertIn("Total 4 entries", updated_text)
            self.assertIn("[[#Refactor CSV loader]]", updated_text)
            self.assertIn("[[#Review architecture RFC]]", updated_text)
            self.assertIn("[[#Sync upstream vendor bundle]]", updated_text)
            self.assertIn("[[#Deploy caching layer]]", updated_text)

            # In index block, each entry title should appear under sections but correctly indexed
            start = updated_text.find("<!-- INDEX:BEGIN")
            end = updated_text.find("<!-- INDEX:END -->") + len("<!-- INDEX:END -->")
            index_block = updated_text[start:end]
            self.assertIn("[[#Refactor CSV loader]]", index_block)

            # Second run: reports up to date and file unchanged
            res2 = subprocess.run(
                ["python3", str(SCRIPT_PATH), "--path", str(temp_path)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res2.returncode, 0, f"Second run failed: {res2.stderr}")
            self.assertIn("Index is up to date, unchanged", res2.stdout)

            second_text = temp_path.read_text(encoding="utf-8")
            self.assertEqual(updated_text, second_text)
        finally:
            if temp_path.exists():
                temp_path.unlink()

    def test_zh_fixture(self):
        fixture_text = (FIXTURES_DIR / "pending_zh.md").read_text(encoding="utf-8")
        with tempfile.NamedTemporaryFile("w+", encoding="utf-8", suffix=".md", delete=False) as tf:
            tf.write(fixture_text)
            temp_path = Path(tf.name)

        try:
            res = subprocess.run(
                ["python3", str(SCRIPT_PATH), "--path", str(temp_path)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res.returncode, 0, f"Script failed: {res.stderr}")

            updated_text = temp_path.read_text(encoding="utf-8")
            self.assertIn("## 索引", updated_text)
            self.assertIn("共 4 則", updated_text)
            self.assertIn("[[#重構 CSV 讀取模組]]", updated_text)
            self.assertIn("[[#審查架構 RFC]]", updated_text)
            self.assertIn("[[#同步上游套件]]", updated_text)
            self.assertIn("[[#部署快取層]]", updated_text)
            self.assertIn("<!-- INDEX:BEGIN 由 pending_index.py 自動產生，勿手動編輯此區塊 -->", updated_text)
        finally:
            if temp_path.exists():
                temp_path.unlink()

    def test_check_flag(self):
        fixture_text = (FIXTURES_DIR / "pending_en.md").read_text(encoding="utf-8")
        with tempfile.NamedTemporaryFile("w+", encoding="utf-8", suffix=".md", delete=False) as tf:
            tf.write(fixture_text)
            temp_path = Path(tf.name)

        try:
            # Stale file check exits 1
            res_stale = subprocess.run(
                ["python3", str(SCRIPT_PATH), "--path", str(temp_path), "--check"],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res_stale.returncode, 1)

            # Rebuild index
            res_build = subprocess.run(
                ["python3", str(SCRIPT_PATH), "--path", str(temp_path)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res_build.returncode, 0)

            # Check after rebuild exits 0
            res_clean = subprocess.run(
                ["python3", str(SCRIPT_PATH), "--path", str(temp_path), "--check"],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res_clean.returncode, 0)
        finally:
            if temp_path.exists():
                temp_path.unlink()

    def test_zh_fixture_output_equals_old_script(self):
        # Fetch old script from main
        old_script_proc = subprocess.run(
            ["git", "show", "main:plugins/handoff/tools/pending_index.py"],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=True,
        )
        old_script_code = old_script_proc.stdout

        fixture_text = (FIXTURES_DIR / "pending_zh.md").read_text(encoding="utf-8")

        with tempfile.NamedTemporaryFile("w+", encoding="utf-8", suffix=".py", delete=False) as f_old_py, \
             tempfile.NamedTemporaryFile("w+", encoding="utf-8", suffix=".md", delete=False) as f_old_md, \
             tempfile.NamedTemporaryFile("w+", encoding="utf-8", suffix=".md", delete=False) as f_new_md:
            f_old_py.write(old_script_code)
            f_old_md.write(fixture_text)
            f_new_md.write(fixture_text)
            old_py_path = Path(f_old_py.name)
            old_md_path = Path(f_old_md.name)
            new_md_path = Path(f_new_md.name)

        try:
            # Run old script
            res_old = subprocess.run(
                ["python3", str(old_py_path), "--path", str(old_md_path)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res_old.returncode, 0, f"Old script failed: {res_old.stderr}")

            # Run new script
            res_new = subprocess.run(
                ["python3", str(SCRIPT_PATH), "--path", str(new_md_path)],
                capture_output=True,
                text=True,
            )
            self.assertEqual(res_new.returncode, 0, f"New script failed: {res_new.stderr}")

            old_bytes = old_md_path.read_bytes()
            new_bytes = new_md_path.read_bytes()
            self.assertEqual(old_bytes, new_bytes)
        finally:
            for p in (old_py_path, old_md_path, new_md_path):
                if p.exists():
                    p.unlink()


if __name__ == "__main__":
    unittest.main()
