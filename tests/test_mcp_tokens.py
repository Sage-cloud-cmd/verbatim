"""MCP 令牌的契约:明文只出现一次、库里只有哈希、数量上限、只能管自己的、随账号失效。"""

from __future__ import annotations

import hashlib

import pytest
from fastapi.testclient import TestClient

from videotranscriber.infrastructure import storage
from videotranscriber.services import authentication as auth
from videotranscriber.services import mcp_tokens
from videotranscriber.web import application as app_module

PASSWORD = "right-pass-123"
MCP_HEADERS = {"Accept": "application/json, text/event-stream"}


def _user(email: str) -> dict:
    return storage.create_user(
        email, auth.hash_password(PASSWORD), role="user", status="approved", must_change_password=False
    )


@pytest.fixture()
def env():
    storage.init_db()
    with storage.connect() as conn:
        for table in ("mcp_tokens", "sessions", "tasks", "users"):
            conn.execute(f"DELETE FROM {table}")
    app_module._rate_attempts.clear()
    alice, bob = _user("alice@example.com"), _user("bob@example.com")
    with TestClient(app_module.app) as client:
        assert client.post("/api/login", json={"email": "alice@example.com", "password": PASSWORD}).status_code == 200
        yield client, alice, bob


def _list_tools(client: TestClient, token: str):
    return client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {}},
        headers={**MCP_HEADERS, "Authorization": f"Bearer {token}"},
    )


def test_plaintext_is_returned_once_and_only_its_hash_is_stored(env):
    client, alice, _ = env
    created = client.post("/api/me/mcp-tokens", json={"name": "DeepTutor"})
    assert created.status_code == 201
    token = created.json()["token"]
    assert token.startswith("vtm_")
    with storage.connect() as conn:
        row = dict(conn.execute("SELECT * FROM mcp_tokens WHERE user_id=?", (alice["id"],)).fetchone())
    assert row["token_hash"] == hashlib.sha256(token.encode()).hexdigest()
    assert token not in row.values()
    listed = client.get("/api/me/mcp-tokens").json()
    assert listed["limit"] == mcp_tokens.TOKEN_LIMIT
    assert [item["name"] for item in listed["tokens"]] == ["DeepTutor"]
    for item in listed["tokens"]:
        assert set(item) == {"id", "name", "prefix", "created_at", "last_used_at"}
        assert token not in item.values()
    assert _list_tools(client, token).status_code == 200


def test_each_account_is_capped_at_the_token_limit(env):
    client, _, _ = env
    for index in range(mcp_tokens.TOKEN_LIMIT):
        assert client.post("/api/me/mcp-tokens", json={"name": f"client {index}"}).status_code == 201
    refused = client.post("/api/me/mcp-tokens", json={"name": "one too many"})
    assert refused.status_code == 400
    assert len(client.get("/api/me/mcp-tokens").json()["tokens"]) == mcp_tokens.TOKEN_LIMIT


def test_names_are_required_and_bounded(env):
    client, _, _ = env
    assert client.post("/api/me/mcp-tokens", json={"name": "   "}).status_code == 400
    assert client.post("/api/me/mcp-tokens", json={"name": "x" * (mcp_tokens.NAME_MAX + 1)}).status_code == 400
    assert client.post("/api/me/mcp-tokens", json={"name": "x" * mcp_tokens.NAME_MAX}).status_code == 201


def test_revocation_is_owner_only_and_immediate(env):
    client, alice, bob = env
    token = client.post("/api/me/mcp-tokens", json={"name": "DeepTutor"}).json()["token"]
    token_id = client.get("/api/me/mcp-tokens").json()["tokens"][0]["id"]
    bob_client = TestClient(app_module.app)
    assert bob_client.post("/api/login", json={"email": "bob@example.com", "password": PASSWORD}).status_code == 200
    assert bob_client.delete(f"/api/me/mcp-tokens/{token_id}").status_code == 404
    assert _list_tools(client, token).status_code == 200
    assert client.delete(f"/api/me/mcp-tokens/{token_id}").status_code == 204
    assert _list_tools(client, token).status_code == 401


def test_deleting_the_account_deletes_its_tokens(env):
    _, alice, _ = env
    token = mcp_tokens.create_token(alice, "DeepTutor")["token"]
    assert storage.resolve_mcp_token(token) is not None
    storage.delete_user(alice["id"])
    assert storage.resolve_mcp_token(token) is None


@pytest.mark.parametrize("change", [
    {"status": "disabled"},
    {"status": "pending"},
    {"must_change_password": 1},
])
def test_token_stops_working_when_the_account_is_not_usable(env, change):
    client, alice, _ = env
    token = mcp_tokens.create_token(alice, "DeepTutor")["token"]
    column, value = next(iter(change.items()))
    with storage.connect() as conn:
        conn.execute(f"UPDATE users SET {column}=? WHERE id=?", (value, alice["id"]))
    assert _list_tools(client, token).status_code == 403
