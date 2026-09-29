"""`/mcp` 端点的契约:只认令牌、有自己的限流、只看得到令牌主人的数据、不泄露媒体地址。"""

from __future__ import annotations

import asyncio
import json
import socket
import threading
import time

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from videotranscriber.infrastructure import storage
from videotranscriber.services import abuse
from videotranscriber.services import authentication as auth
from videotranscriber.services import mcp_tokens, mcp_tools
from videotranscriber.web import application as app_module

PASSWORD = "right-pass-123"
MCP_HEADERS = {"Accept": "application/json, text/event-stream"}
BILI = "https://www.bilibili.com/video/BV1xx411c7mD"


def _user(email: str) -> dict:
    return storage.create_user(
        email, auth.hash_password(PASSWORD), role="user", status="approved", must_change_password=False
    )


def _task(owner_id: str, task_id: str, *, title: str, source_type: str = "bilibili", source: str = BILI,
          segments: list[dict] | None = None, summary: str = "", status: str = "success",
          media_path: str | None = None) -> None:
    now = storage.now_iso()
    with storage.connect() as conn:
        conn.execute(
            """INSERT INTO tasks(id,title,source_type,source,source_key,media_path,status,progress,duration,
                                 segments_json,chapters_json,summary_md,created_at,updated_at,owner_id)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (task_id, title, source_type, source, storage.platform_source_key(source) or source, media_path,
             status, 100 if status == "success" else 10, 120,
             json.dumps(segments or [{"start": 0, "end": 5, "text": f"{title} 的开场白"}], ensure_ascii=False),
             json.dumps([{"title": "开场", "start": 0, "end": 60, "summary": "介绍"}], ensure_ascii=False),
             summary, now, now, owner_id),
        )


@pytest.fixture()
def accounts():
    storage.init_db()
    with storage.connect() as conn:
        for table in ("mcp_tokens", "sessions", "tasks", "users"):
            conn.execute(f"DELETE FROM {table}")
    app_module._rate_attempts.clear()
    alice, bob = _user("alice@example.com"), _user("bob@example.com")
    return alice, bob, mcp_tokens.create_token(alice, "test")["token"]


@pytest.fixture()
def env(accounts):
    alice, bob, alice_token = accounts
    with TestClient(app_module.app) as client:
        yield client, alice, bob, alice_token


def _rpc(client: TestClient, token: str | None, method: str, params: dict | None = None):
    headers = dict(MCP_HEADERS)
    if token is not None:
        headers["Authorization"] = f"Bearer {token}"
    return client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}},
                       headers=headers)


def _call(client: TestClient, token: str, name: str, **arguments) -> tuple[bool, str]:
    response = _rpc(client, token, "tools/call", {"name": name, "arguments": arguments})
    assert response.status_code == 200, response.text
    result = response.json()["result"]
    return bool(result.get("isError")), result["content"][0]["text"]


def test_requires_a_bearer_token_and_ignores_the_login_cookie(env):
    client, _, _, _ = env
    missing = _rpc(client, None, "tools/list")
    assert missing.status_code == 401
    assert missing.headers["www-authenticate"] == "Bearer"
    assert _rpc(client, "vtm_not-a-real-token", "tools/list").status_code == 401
    assert client.post("/api/login", json={"email": "alice@example.com", "password": PASSWORD}).status_code == 200
    assert _rpc(client, None, "tools/list").status_code == 401


def test_mcp_has_its_own_rate_limit(env, monkeypatch):
    client, _, _, token = env
    monkeypatch.setattr(abuse, "MCP_REQUESTS", abuse.Rule(2, 60))
    assert _rpc(client, token, "tools/list").status_code == 200
    assert _rpc(client, token, "tools/list").status_code == 200
    limited = _rpc(client, token, "tools/list")
    assert limited.status_code == 429
    assert int(limited.headers["retry-after"]) >= 1


def test_tools_only_see_the_token_owners_videos(env):
    client, alice, bob, token = env
    _task(alice["id"], "alice-task", title="Alice 的量子课")
    _task(bob["id"], "bob-task", title="Bob 的量子课", source=BILI + "?p=2")
    for name in ("get_video_status", "get_video_notes", "get_transcript"):
        is_error, text = _call(client, token, name, task_id="bob-task")
        assert is_error and "任务不存在" in text
        assert "Bob" not in text
    _, listed = _call(client, token, "list_videos")
    _, found = _call(client, token, "search_videos", query="量子")
    for text in (listed, found):
        assert "Alice 的量子课" in text
        assert "Bob" not in text and "bob-task" not in text


@pytest.mark.parametrize("url", [
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.douyin.com/video/7300000000000000000",
])
def test_transcribe_video_keeps_the_server_side_fetch_boundary(env, url):
    client, alice, _, token = env
    is_error, text = _call(client, token, "transcribe_video", url=url)
    assert is_error
    assert "扩展" in text and "search_videos" in text
    assert storage.list_task_summaries(owner_id=alice["id"]) == []


def test_transcribe_video_reuses_an_existing_task(env):
    client, alice, _, token = env
    _task(alice["id"], "existing", title="已经转过的视频")
    is_error, text = _call(client, token, "transcribe_video", url=BILI)
    assert not is_error
    assert "直接复用" in text and "existing" in text
    assert [item["id"] for item in storage.list_task_summaries(owner_id=alice["id"])] == ["existing"]


def test_transcribe_video_creates_a_task_within_intake_capacity(env, monkeypatch):
    client, alice, _, token = env
    is_error, text = _call(client, token, "transcribe_video", url=BILI)
    assert not is_error and "已提交转录" in text
    assert len(storage.list_task_summaries(owner_id=alice["id"])) == 1

    def full(owner_id):
        raise HTTPException(429, "转录队列已满，请稍后再试")

    monkeypatch.setattr(app_module, "ensure_intake_capacity", full)
    is_error, text = _call(client, token, "transcribe_video", url=BILI + "?p=3")
    assert is_error and "队列已满" in text
    assert len(storage.list_task_summaries(owner_id=alice["id"])) == 1


def test_transcript_pages_chain_without_gaps_or_overlap():
    segments = [{"start": float(i * 30), "end": float(i * 30 + 29), "text": f"第{i}段。" + "内容" * 120}
                for i in range(40)]
    item = {"id": "t", "title": "长视频", "status": "success", "source_type": "upload", "source": None,
            "segments": segments, "paragraphs": list(range(40))}
    seen: list[str] = []
    start: float | None = 0
    pages = 0
    while start is not None:
        text, start = mcp_tools.transcript_page(item, "https://vt.test", start, 1000)
        seen.extend(line.split(" ", 1)[1][:4] for line in text.splitlines() if line.startswith("["))
        pages += 1
        assert pages <= 40
    assert seen == [f"第{i}段。"[:4] for i in range(40)]
    assert pages > 1
    tiny, _ = mcp_tools.transcript_page(item, "https://vt.test", 0, 10)
    assert tiny.count("\n[") >= 2  # 低于下限时按 1000 字符处理,不是 10


def test_tool_output_never_exposes_media_locations(env):
    client, alice, _, token = env
    private = "https://cdn.example.com/private/audio.m4a?sign=secret-signature"
    _task(alice["id"], "upload-task", title="私有音频", source_type="url", source=private,
          media_path="/srv/vt/data/uploads/upload-task.m4a", summary="## 要点\n- [00:01] 讲了什么")
    outputs = [
        _call(client, token, "list_videos")[1],
        _call(client, token, "search_videos", query="私有音频")[1],
        _call(client, token, "get_video_notes", task_id="upload-task")[1],
        _call(client, token, "get_transcript", task_id="upload-task")[1],
        _call(client, token, "get_video_status", task_id="upload-task")[1],
    ]
    for text in outputs:
        assert "secret-signature" not in text and "cdn.example.com" not in text
        assert "/uploads/" not in text and "/api/tasks/" not in text


def test_official_client_round_trip_over_real_http(accounts):
    """用 MCP SDK 自带的 streamable HTTP 客户端连一个真实监听的实例(由 uvicorn 负责启停)。"""
    import httpx
    import uvicorn
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client

    alice, _, token = accounts
    _task(alice["id"], "round-trip", title="往返测试视频")
    probe = socket.socket()
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
    probe.close()
    server = uvicorn.Server(uvicorn.Config(app_module.app, host="127.0.0.1", port=port, log_level="error"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.time() + 10
    while not server.started and time.time() < deadline:
        time.sleep(0.05)
    assert server.started
    url = f"http://127.0.0.1:{port}/mcp"

    async def exercise() -> tuple[list[str], str, int]:
        authorized = httpx.AsyncClient(headers={"Authorization": f"Bearer {token}"})
        async with authorized, streamable_http_client(url, http_client=authorized) as (read, write, _):
            async with ClientSession(read, write) as session:
                await session.initialize()
                tools = [tool.name for tool in (await session.list_tools()).tools]
                listed = await session.call_tool("list_videos", {})
        async with httpx.AsyncClient() as plain:
            rejected = await plain.post(url, json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"},
                                        headers={**MCP_HEADERS, "Authorization": "Bearer vtm_invalid"})
        return tools, listed.content[0].text, rejected.status_code

    try:
        tools, listed, rejected = asyncio.run(exercise())
    finally:
        server.should_exit = True
        thread.join(timeout=10)
    assert sorted(tools) == sorted([
        "list_videos", "search_videos", "transcribe_video",
        "get_video_status", "get_video_notes", "get_transcript",
    ])
    assert "往返测试视频" in listed
    assert rejected == 401
