"""tools/py picks the first Python 3 that really runs (issue #1: Windows python3 Store stub)."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parent.parent
REAL_PY = sys.executable
SH = shutil.which("sh")

STUB = "#!/bin/sh\necho 'Python was not found; run without arguments to install from the Microsoft Store' >&2\nexit 9009\n"


def make_bin(d: Path, name: str, body: str) -> None:
    p = d / name
    p.write_text(body, encoding="utf-8")
    p.chmod(0o755)


class LauncherTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        # a tool that reports which interpreter ran it and echoes its arguments
        self.tools = self.tmp / "tools"
        self.tools.mkdir()
        shutil.copy(TOOLS / "py", self.tools / "py")
        (self.tools / "probe.py").write_text(
            "import os, sys\nprint(os.environ.get('WHO'), os.environ.get('PYTHONUTF8'), *sys.argv[1:])\n",
            encoding="utf-8",
        )
        # basic tools the launcher needs (dirname), and nothing named python*
        for tool in ("dirname",):
            os.symlink(shutil.which(tool), self.bin / tool)

    def tearDown(self):
        shutil.rmtree(self.tmp)

    def wrapper(self, who: str) -> str:
        return f'#!/bin/sh\nWHO={who} exec "{REAL_PY}" "$@"\n'

    def run_launcher(self, *args):
        env = {"PATH": str(self.bin)}
        return subprocess.run([SH, str(self.tools / "py"), "probe.py", *args],
                              env=env, capture_output=True, text=True)

    def test_skips_store_stub_and_uses_python(self):
        make_bin(self.bin, "python3", STUB)
        make_bin(self.bin, "python", self.wrapper("python"))
        r = self.run_launcher("--path", "a b.md")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.strip(), "python 1 --path a b.md")

    def test_falls_back_to_py_dash_3(self):
        make_bin(self.bin, "python3", STUB)
        make_bin(self.bin, "py", '#!/bin/sh\n[ "$1" = "-3" ] || exit 2\nshift\nWHO=py exec "%s" "$@"\n' % REAL_PY)
        r = self.run_launcher("x")
        self.assertEqual(r.returncode, 0, r.stderr)
        self.assertEqual(r.stdout.strip(), "py 1 x")

    def test_prefers_working_python3(self):
        make_bin(self.bin, "python3", self.wrapper("python3"))
        make_bin(self.bin, "python", self.wrapper("python"))
        r = self.run_launcher()
        self.assertEqual(r.stdout.strip(), "python3 1")

    def test_no_python_explains_and_exits_127(self):
        make_bin(self.bin, "python3", STUB)
        r = self.run_launcher()
        self.assertEqual(r.returncode, 127)
        self.assertIn("no working Python 3.8+", r.stderr)
        self.assertIn("App execution aliases", r.stderr)


if __name__ == "__main__":
    unittest.main()
