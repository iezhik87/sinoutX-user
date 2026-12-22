"""Exercise the real setup script against a disposable .env without Docker or network."""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

source = Path(__file__).with_name("enable-onlyoffice.sh").read_text(encoding="utf-8")
stubs = r"""
python3() {
  if [[ $2 == resolve || $2 == write ]]; then "$TEST_PY" "$@"
  else cat >/dev/null; echo proxy-test; fi
}
docker() {
  echo docker >> calls
  if [[ $1 == run ]]; then echo true; fi
}
curl() {
  echo "$*" >> calls
  if [[ $FAIL_TLS == yes ]]; then return 22; fi
  if [[ $* == *healthcheck ]]; then echo true; else echo DocsAPI; fi
}
"""
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    script = root / "scripts" / "setup.sh"
    script.parent.mkdir()
    script.write_text(stubs + source, encoding="utf-8", newline="\n")
    env = root / ".env"
    calls = root / "calls"
    env.write_text("APP_URL=https://notes.example.org\n", encoding="utf-8")

    def run(*args, fail=False, tls=True):
        calls.write_text("")
        result = subprocess.run([os.getenv("TEST_BASH", "bash"), "scripts/setup.sh", *args],
            cwd=root, capture_output=True, text=True,
            env=dict(os.environ, TEST_PY=sys.executable.replace("\\", "/"), FAIL_TLS="no" if tls else "yes"))
        assert (result.returncode != 0) == fail, (args, result.stdout, result.stderr)
        return calls.read_text()

    for bad in ("", "https://docs.example.org", "bad..org", "a.example/path", "-bad.example"):
        assert run("prepare", bad, fail=True) == ""
    assert run("on", fail=True) == ""
    run("prepare", "Docs.Example.org")
    assert "ONLYOFFICE_SETUP_DOMAIN=docs.example.org" in env.read_text()
    assert "ONLYOFFICE_URL=" not in env.read_text()
    assert "https://docs.example.org/healthcheck" in run("on")
    assert "ONLYOFFICE_URL=https://docs.example.org" in env.read_text()
    env.write_text(env.read_text().replace("ONLYOFFICE_SETUP_DOMAIN=", "# legacy"))
    assert "https://docs.example.org/healthcheck" in run("check")
    run("prepare", "new.example.org")
    before = env.read_bytes()
    assert "https://new.example.org/healthcheck" in run("on", tls=False, fail=True)
    assert before == env.read_bytes()
    assert "https://docs.example.org/healthcheck" in run("check")
    run("on")
    assert "https://new.example.org/healthcheck" in run("check")
    assert "https://" not in run("off")
    assert "ONLYOFFICE_URL=https" not in env.read_text()
    assert "APP_URL=https://notes.example.org" in env.read_text()
    print("PASS domain validation, setup, legacy settings, failed TLS, domain change and shutdown")
