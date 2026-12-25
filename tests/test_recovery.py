import os

import pytest

from infra.recovery import drill


@pytest.mark.skipif(
    not os.getenv("TEST_DATABASE_URL"), reason="requires local PostgreSQL with CREATEDB"
)
def test_database_restore():
    assert drill() == {"revision": 1, "requests": 3, "kits": 120, "events": 1}


@pytest.mark.parametrize(
    "url",
    [
        "postgresql://remote.invalid/example",
        "postgresql://127.0.0.1/example?host=remote.invalid",
        "postgresql:///example?host=/tmp,remote.invalid",
    ],
)
def test_reject_remote_database(monkeypatch, url):
    monkeypatch.setenv("TEST_DATABASE_URL", url)
    with pytest.raises(ValueError, match="local disposable"):
        drill()
