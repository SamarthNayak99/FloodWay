import json
from pathlib import Path
from secrets import token_urlsafe

import pytest
from fastapi.testclient import TestClient

from apps.api.domain import Error, Role
from apps.api.main import app


@pytest.fixture
def credentials(monkeypatch):
    tokens = {role: token_urlsafe(32) for role in Role}
    monkeypatch.setenv("FLOODWAY_TOKENS", json.dumps(tokens))
    return {
        role: {"Authorization": f"Bearer {value}"} for role, value in tokens.items()
    }


def test_contract():
    assert app.openapi() == json.loads(Path("contracts/openapi.json").read_text())


def test_no_role_spoofing(credentials):
    client = TestClient(app)
    response = client.get("/v1/audit", headers={"X-Role": "coordinator"})
    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"
    assert Error.model_validate(response.json()).code == "unauthorized"
    for role in set(Role) - {Role.COORDINATOR}:
        response = client.get(
            "/v1/audit?role=coordinator",
            headers={**credentials[role], "X-Role": "coordinator"},
        )
        assert response.status_code == 403
        assert Error.model_validate(response.json()).code == "forbidden"


def test_bad_credentials_fail_closed(monkeypatch):
    token = token_urlsafe(32)
    for config in (
        "",
        "{}",
        "invalid",
        json.dumps({"driver": token, "coordinator": token}),
    ):
        monkeypatch.setenv("FLOODWAY_TOKENS", config)
        response = TestClient(app).get(
            "/v1/district", headers={"Authorization": f"Bearer {token}"}
        )
        assert response.status_code == 503
        assert token not in response.text


def test_missing_storage(monkeypatch):
    from apps.api.storage import engine

    engine.cache_clear()
    monkeypatch.delenv("DATABASE_URL", raising=False)
    response = TestClient(app).get("/healthz")
    assert response.status_code == 503
    assert response.json() == {"code": "unavailable", "message": "Storage unavailable"}
