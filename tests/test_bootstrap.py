import subprocess
from pathlib import Path


def test_missing_setup(tmp_path):
    makefile = Path(__file__).resolve().parents[1] / "Makefile"
    result = subprocess.run(
        ["make", "-f", str(makefile), "doctor"],
        check=False,
        cwd=tmp_path,
        capture_output=True,
        text=True,
    )
    assert result.returncode and "make setup" in result.stdout


def test_runtime():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    assert TestClient(FastAPI()).get("/openapi.json").status_code == 200
