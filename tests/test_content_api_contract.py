from __future__ import annotations

import os
import tempfile

os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(prefix="vt-content-api-pytest-"))
os.environ.setdefault("VIDEO_TRANSCRIBER_COOKIE_SECURE", "0")

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from types import SimpleNamespace

from videotranscriber.web import application as app_module
from videotranscriber.api.schemas import QuestionInput, SummaryUpdateInput
from videotranscriber.services import authentication as auth
from videotranscriber.infrastructure import storage
from videotranscriber.services.content import AIServiceError, local_notes

PASSWORD = "ContentPass123!"
SEGMENTS = [{"start": 0, "end": 2, "text": "只属于当前视频的证据"}]


@pytest.fixture()
def matrix(monkeypatch):
    monkeypatch.delenv("VIDEO_TRANSCRIBER_PASSWORD", raising=False)
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")
    owners = [
        storage.create_user(f"content-{i}@example.com", auth.hash_password(PASSWORD), role="user", status="approved", must_change_password=False)
        for i in (1, 2)
    ]
    for owner in owners:
        for status in ("pending", "processing", "failed", "success"):
            storage.create_task({
                "id": f"{owner['id']}-{status}", "owner_id": owner["id"], "title": status,
                "source_type": "upload", "source": "a.mp4", "status": status,
                "segments": SEGMENTS, "summary_md": "# 原摘要", "chapters": [{"title": "原章节", "start": 0, "end": 2, "summary": "原"}],
            })
        storage.create_task({
            "id": f"{owner['id']}-empty", "owner_id": owner["id"], "title": "empty",
            "source_type": "upload", "source": "a.mp4", "status": "success", "segments": [],
            "summary_md": "# 空片段旧摘要", "chapters": [],
        })
    with app_module._rate_lock:
        app_module._rate_attempts.clear()
    yield owners


def _client(email: str) -> TestClient:
    client = TestClient(app_module.app)
    assert client.post("/api/login", json={"email": email, "password": PASSWORD}).status_code == 200
    return client


def test_route_handlers_bind_all_content_access_to_request_owner(matrix, monkeypatch):
    owner1, owner2 = matrix
    foreign_id = f"{owner2['id']}-success"
    # 真正的 Request 一定带 client(可能是 None)。少了它,任何读来源地址的
    # 代码——比如 AI 接口前面那道滥用闸——在这个替身上会直接 AttributeError。
    request = SimpleNamespace(state=SimpleNamespace(user=owner1), headers={}, client=None)
    def endpoint(path: str, method: str):
        return next(
            route.endpoint for route in app_module.app.routes
            if getattr(route, "path", None) == path and method in (route.methods or ())
        )

    with pytest.raises(HTTPException) as summary_error:
        endpoint("/api/tasks/{task_id}/summary", "POST")(foreign_id, request)
    assert summary_error.value.status_code == 404

    with pytest.raises(HTTPException) as update_error:
        endpoint("/api/tasks/{task_id}/summary", "PATCH")(
            foreign_id,
            SummaryUpdateInput(
                summary_md="# 越权",
                expected_content_revision=0,
                expected_summary_signature=app_module._mindmap_source_signature("# 原摘要"),
            ),
            request,
        )
    assert update_error.value.status_code == 404

    with pytest.raises(HTTPException) as question_error:
        endpoint("/api/tasks/{task_id}/questions", "POST")(foreign_id, QuestionInput(question="证据是什么"), request)
    assert question_error.value.status_code == 404


@pytest.mark.parametrize("operation", ["summary", "question"])
def test_content_endpoints_hide_other_owner_as_404(matrix, operation):
    owner1, owner2 = matrix
    with _client(owner1["email"]) as client:
        task_id = f"{owner2['id']}-success"
        response = client.post(f"/api/tasks/{task_id}/summary") if operation == "summary" else client.post(f"/api/tasks/{task_id}/questions", json={"question": "证据是什么"})
        assert response.status_code == 404
        assert response.json() == {"detail": "任务不存在"}


@pytest.mark.parametrize("status", ["pending", "processing", "failed"])
@pytest.mark.parametrize("operation", ["summary", "question"])
def test_content_endpoints_reject_non_success_without_mutation(matrix, status, operation):
    owner, _ = matrix
    task_id = f"{owner['id']}-{status}"
    before = storage.get_task(task_id, owner_id=owner["id"])
    with _client(owner["email"]) as client:
        response = client.post(f"/api/tasks/{task_id}/summary") if operation == "summary" else client.post(f"/api/tasks/{task_id}/questions", json={"question": "证据是什么"})
    assert response.status_code == 409
    after = storage.get_task(task_id, owner_id=owner["id"])
    assert (after["status"], after["summary_md"], after["chapters"]) == (before["status"], before["summary_md"], before["chapters"])


@pytest.mark.parametrize("operation", ["summary", "question"])
def test_content_endpoints_reject_success_with_empty_segments(matrix, operation):
    owner, _ = matrix
    task_id = f"{owner['id']}-empty"
    with _client(owner["email"]) as client:
        response = client.post(f"/api/tasks/{task_id}/summary") if operation == "summary" else client.post(f"/api/tasks/{task_id}/questions", json={"question": "证据是什么"})
    assert response.status_code == 409


def test_summary_persists_chapters_and_markdown_across_fresh_client(matrix, monkeypatch):
    owner, _ = matrix
    task_id = f"{owner['id']}-success"
    generated = {"summary_md": "# 新摘要", "chapters": [{"title": "新章节", "start": 0, "end": 2, "summary": "新"}], "mode": "local"}
    monkeypatch.setattr(app_module, "generate_notes", lambda *args, **kwargs: generated)
    with _client(owner["email"]) as client:
        response = client.post(f"/api/tasks/{task_id}/summary")
        assert response.status_code == 200
    with _client(owner["email"]) as fresh_client:
        persisted = fresh_client.get(f"/api/tasks/{task_id}")
        assert persisted.status_code == 200
        assert persisted.json()["summary_md"] == generated["summary_md"]
        assert persisted.json()["chapters"] == generated["chapters"]


def test_detail_marks_an_exact_legacy_local_draft_without_rewriting_it(matrix):
    owner, _ = matrix
    task_id = f"{owner['id']}-success"
    draft = local_notes("success", SEGMENTS)["summary_md"]
    storage.update_task(task_id, summary_md=draft)
    with _client(owner["email"]) as client:
        body = client.get(f"/api/tasks/{task_id}").json()
    assert body["summary_mode"] == "local_fallback"
    assert body["summary_md"] == draft


def test_summary_generation_failure_does_not_pollute_success_task(matrix, monkeypatch):
    owner, _ = matrix
    task_id = f"{owner['id']}-success"
    before = storage.get_task(task_id, owner_id=owner["id"])
    monkeypatch.setattr(app_module, "generate_notes", lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("provider failed")))
    with _client(owner["email"]) as client:
        with pytest.raises(RuntimeError, match="provider failed"):
            client.post(f"/api/tasks/{task_id}/summary")
    after = storage.get_task(task_id, owner_id=owner["id"])
    assert (after["status"], after["error"], after["summary_md"], after["chapters"]) == (before["status"], before["error"], before["summary_md"], before["chapters"])


def test_expected_ai_failure_returns_502_without_overwriting_existing_notes(matrix, monkeypatch):
    owner, _ = matrix
    task_id = f"{owner['id']}-success"
    before = storage.get_task(task_id, owner_id=owner["id"])
    monkeypatch.setattr(
        app_module,
        "generate_notes",
        lambda *args, **kwargs: (_ for _ in ()).throw(AIServiceError("上游超时")),
    )
    with _client(owner["email"]) as client:
        response = client.post(f"/api/tasks/{task_id}/summary")
    assert response.status_code == 502
    assert "原有笔记未被覆盖" in response.json()["detail"]
    after = storage.get_task(task_id, owner_id=owner["id"])
    assert (after["summary_md"], after["chapters"]) == (before["summary_md"], before["chapters"])


def test_summary_discards_stale_result_when_transcript_changes(matrix, monkeypatch):
    owner, _ = matrix
    task_id = f"{owner['id']}-success"

    def fake_generate(title, segments, **_):
        changed = [dict(segment) for segment in segments]
        changed[0]["text"] = "用户在生成中修改的字幕"
        storage.update_task(task_id, segments=changed)
        return {"summary_md": "# 过期摘要", "chapters": [{"title": "过期章节", "start": 0, "end": 2}], "mode": "local"}

    monkeypatch.setattr(app_module, "generate_notes", fake_generate)
    with _client(owner["email"]) as client:
        response = client.post(f"/api/tasks/{task_id}/summary")
    assert response.status_code == 409
    task = storage.get_task(task_id, owner_id=owner["id"])
    assert task["segments"][0]["text"] == "用户在生成中修改的字幕"
    assert task["summary_md"] == "# 原摘要"
    assert task["content_revision"] == 1


def test_summary_generation_cannot_overwrite_a_manual_edit_made_while_ai_runs(matrix, monkeypatch):
    owner, _ = matrix
    task_id = f"{owner['id']}-success"

    def fake_generate(*_args, **_kwargs):
        storage.update_task(task_id, summary_md="# 用户刚保存的笔记", mindmap={})
        return {"summary_md": "# 慢请求旧结果", "chapters": [], "mode": "local"}

    monkeypatch.setattr(app_module, "generate_notes", fake_generate)
    with _client(owner["email"]) as client:
        response = client.post(f"/api/tasks/{task_id}/summary")
    assert response.status_code == 409
    assert storage.get_task(task_id, owner_id=owner["id"])["summary_md"] == "# 用户刚保存的笔记"


def test_slow_summary_cannot_write_after_owner_is_disabled(matrix, monkeypatch):
    owner, _ = matrix
    task_id = f"{owner['id']}-success"

    def fake_generate(*_args, **_kwargs):
        storage.update_user_status(owner["id"], "disabled", approved_by=owner["id"])
        return {"summary_md": "# 不应保存", "chapters": [], "mode": "local"}

    monkeypatch.setattr(app_module, "generate_notes", fake_generate)
    try:
        with _client(owner["email"]) as client:
            response = client.post(f"/api/tasks/{task_id}/summary")
        assert response.status_code == 403
        assert storage.get_task(task_id)["summary_md"] == "# 原摘要"
    finally:
        storage.update_user_status(owner["id"], "approved", approved_by=owner["id"])

@pytest.mark.parametrize(("failure", "reason"), [
    ("未配置 AI API", "尚未配置 AI，请打开 AI 设置"),
    ("AI API 返回 HTTP 401", "AI 身份验证失败，请检查 AI 设置中的密钥"),
    ("AI API 返回 HTTP 429", "AI 请求已限流，请稍后重试或检查 AI 配置"),
    ("AI API 返回 HTTP 404", "AI 接口地址或模型不可用，请检查 AI 设置"),
    ("AI API 超时", "AI 响应超时，请稍后重试或检查连接"),
    ("私有上游错误详情", "AI 服务暂不可用，请检查 AI 设置并测试连接"),
])
def test_question_fallback_exposes_actionable_reason_without_raw_upstream(matrix, monkeypatch, failure, reason):
    from videotranscriber.services import content
    def fail(*args, **kwargs):
        raise AIServiceError(failure)
    monkeypatch.setattr(content, "_api_request", fail)
    owner = matrix[0]
    with _client(owner["email"]) as client:
        response = client.post(f"/api/tasks/{owner['id']}-success/questions", json={"question": "什么证据？"})
    assert response.status_code == 200
    assert (response.json()["mode"], response.json()["fallback_reason"]) == ("local", reason)


@pytest.mark.parametrize('change_revision', [False, True])
def test_question_sse_emits_partial_but_only_commits_valid_final(matrix, monkeypatch, change_revision):
    import json
    from videotranscriber.services import content
    owner = matrix[0]
    task_id = f"{owner['id']}-success"
    def answer(system, user, config=None, on_delta=None):
        assert on_delta is not None
        on_delta('{"answer":"部分')
        if change_revision:
            task = storage.get_task(task_id)
            storage.update_task(task_id, segments=task['segments'] + [{'start': 2, 'end': 3, 'text': '新增内容'}])
        return '{"answer":"部分与完整答案","followups":["追问"]}'
    monkeypatch.setattr(content, '_api_request', answer)
    with _client(owner['email']) as client:
        response = client.post(f'/api/tasks/{task_id}/questions', json={'question':'验证流式'}, headers={'Accept':'text/event-stream'})
        messages = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith('data: ')]
        threads = client.get(f'/api/tasks/{task_id}/conversations').json()['items']
    assert response.headers['content-type'].startswith('text/event-stream')
    assert messages[0] == {'text':'部分'}
    if change_revision:
        assert messages[-1]['status'] == 409
        assert threads == []
    else:
        assert messages[-1]['assistant_message']['content'] == '部分与完整答案'
        assert len(threads) == 1
