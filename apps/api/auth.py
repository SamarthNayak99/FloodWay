"""One local actor per simulation role. Never accept a role from request data."""

import os
from hmac import compare_digest
from typing import Annotated

from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import SecretStr, TypeAdapter, ValidationError

from apps.api.domain import PERMISSIONS, Action, Role

bearer = HTTPBearer(auto_error=False)


def identity(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> Role:
    try:
        tokens = TypeAdapter(dict[Role, SecretStr]).validate_json(
            os.getenv("FLOODWAY_TOKENS", "")
        )
    except ValidationError:
        raise HTTPException(503, "Authentication unavailable") from None
    values = [token.get_secret_value() for token in tokens.values()]
    if (
        not values
        or len(values) != len(set(values))
        or any(
            len(v) < 32 or not v.isascii() or not v.isprintable() or " " in v
            for v in values
        )
    ):
        raise HTTPException(503, "Authentication unavailable")
    if credentials and credentials.credentials.isascii():
        for role, token in tokens.items():
            if compare_digest(credentials.credentials, token.get_secret_value()):
                return role
    raise HTTPException(
        401, "Authentication required", headers={"WWW-Authenticate": "Bearer"}
    )


def require(action: Action):
    def authorize(actor: Annotated[Role, Depends(identity)]) -> Role:
        if action not in PERMISSIONS[actor]:
            raise HTTPException(403, "Permission denied")
        return actor

    return authorize
