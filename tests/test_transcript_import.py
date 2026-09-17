from __future__ import annotations

# 数据目录隔离由项目根 conftest.py 统一强制到临时目录。
import pytest
from fastapi.testclient import TestClient

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.services import transcription as media_pipeline
from videotranscriber.infrastructure import storage
from videotranscriber.services.transcript_import import TranscriptImportError, normalize_segments, parse_transcript_text

EMAIL = "importer@example.com"
PASSWORD = "ImportPass123!"
YT = "https://www.youtube.com/watch?v=O6D7dMQylhU"
PASTED = "0:00\n大家好\n0:05\n今天讲设计隔离\n1:02:03\n最后一段"


def _reset() -> str:
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM users")
        conn.execute("DELETE FROM settings")
    return storage.create_user(EMAIL, auth.hash_password(PASSWORD), role="admin",
                               status="approved", must_change_password=False)["id"]


@pytest.fixture()
def client():
    _reset()
    app_module._rate_attempts.clear()
    with TestClient(app_module.app) as test_client:
        assert test_client.post("/api/login", json={"email": EMAIL, "password": PASSWORD}).status_code == 200
        yield test_client


# ---- 解析器 ----

def test_parse_handles_both_layouts_and_hours():
    stacked = parse_transcript_text(PASTED)
    assert [s["text"] for s in stacked] == ["大家好", "今天讲设计隔离", "最后一段"]
    assert stacked[0]["start"] == 0.0 and stacked[1]["start"] == 5.0
    assert stacked[2]["start"] == 3723.0                      # 1:02:03 → 小时格式
    assert stacked[0]["end"] == 5.0                           # end 用下一句的 start 补齐
    inline = parse_transcript_text("0:00 大家好\n0:07 第二句")
    assert [s["start"] for s in inline] == [0.0, 7.0]


def test_parse_rejects_text_without_timestamps():
    for bad in ["", "   ", "一段没有时间戳的话"]:
        with pytest.raises(TranscriptImportError):
            parse_transcript_text(bad)


def test_normalize_segments_sorts_and_drops_junk():
    out = normalize_segments([
        {"start": 5, "end": 9, "text": "b"},
        {"start": 0, "text": "a"},
        {"start": 3, "text": "   "},        # 空文本丢弃
        "不是字典",                          # 垃圾丢弃
    ])
    assert [s["text"] for s in out] == ["a", "b"]
    assert out[0]["end"] == 5.0             # 用下一句 start 补 end


# ---- 端点:同源 cookie 鉴权 ----

def test_import_pasted_transcript_creates_pending_task(client):
    resp = client.post("/api/tasks/transcript-import", json={"url": YT, "text": PASTED, "title": "设计隔离"})
    assert resp.status_code == 202, resp.text
    body = resp.json()
    assert body["segments"] == 3
    task = storage.get_task(body["id"])
    assert task["status"] == "pending"           # 交给 worker 跑 AI 加工
    assert task["source_type"] == "youtube"      # 保留来源 → 封面卡与原站深链照常
    assert task["imported_transcript"] is True     # 扩展/粘贴导入不可退回旧的服务端重试路线
    assert not task.get("media_path")            # 零存储
    assert [s["text"] for s in task["segments"]] == ["大家好", "今天讲设计隔离", "最后一段"]


def test_import_rejects_garbage_text(client):
    resp = client.post("/api/tasks/transcript-import", json={"url": YT, "text": "没有时间戳"})
    assert resp.status_code == 400
    assert "时间戳" in resp.text


def test_import_requires_auth():
    _reset()
    with TestClient(app_module.app) as anon:
        resp = anon.post("/api/tasks/transcript-import", json={"text": PASTED})
        assert resp.status_code == 401


# ---- 端点:bookmarklet 令牌鉴权(跨站,没有 cookie) ----

def test_import_with_token_works_without_cookie(client):
    token = client.post("/api/import-token").json()["token"]
    assert client.get("/api/import-token").json()["configured"] is True
    with TestClient(app_module.app) as anon:                    # 全新客户端 = 无登录 cookie
        resp = anon.post("/api/tasks/transcript-import",
                         headers={"X-Import-Token": token},
                         json={"url": YT, "segments": [{"start": 0, "end": 2, "text": "来自扩展"}]})
        assert resp.status_code == 202, resp.text
        assert storage.get_task(resp.json()["id"])["segments"][0]["text"] == "来自扩展"


def test_bad_and_revoked_tokens_are_rejected(client):
    token = client.post("/api/import-token").json()["token"]
    with TestClient(app_module.app) as anon:
        assert anon.post("/api/tasks/transcript-import", headers={"X-Import-Token": "wrong"},
                         json={"text": PASTED}).status_code == 401
        assert client.delete("/api/import-token").status_code == 204   # 吊销
        assert anon.post("/api/tasks/transcript-import", headers={"X-Import-Token": token},
                         json={"text": PASTED}).status_code == 401


def test_reissuing_token_invalidates_the_old_one(client):
    first = client.post("/api/import-token").json()["token"]
    second = client.post("/api/import-token").json()["token"]
    assert first != second
    assert storage.user_id_for_import_token(first) is None
    assert storage.user_id_for_import_token(second) is not None


def test_token_is_never_stored_in_plaintext(client):
    token = client.post("/api/import-token").json()["token"]
    assert token not in (storage.get_setting("import_tokens") or "")


def test_cors_preflight_allows_youtube_only(client):
    ok = client.options("/api/tasks/transcript-import", headers={"Origin": "https://www.youtube.com"})
    assert ok.headers.get("access-control-allow-origin") == "https://www.youtube.com"
    assert "X-Import-Token" in ok.headers.get("access-control-allow-headers", "")
    evil = client.options("/api/tasks/transcript-import", headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in evil.headers


# ---- worker:导入任务跳过抓取,直接 AI 加工 ----

def test_worker_processes_imported_task_without_network(client, monkeypatch):
    task_id = client.post("/api/tasks/transcript-import",
                          json={"url": YT, "text": PASTED, "title": "设计隔离"}).json()["id"]

    def boom(*args, **kwargs):  # 任何抓取都不该发生
        raise AssertionError("导入任务不得触发下载/转录")

    monkeypatch.setattr(media_pipeline, "transcribe_media", boom)
    monkeypatch.setattr(media_pipeline, "_shared_ai_config", lambda: None)   # 不联网做 AI
    monkeypatch.setattr(media_pipeline, "generate_notes",
                        lambda title, segments, ai_config=None: {"chapters": [], "summary_md": "# 笔记"})
    assert storage.claim_next_task("w-import")["id"] == task_id
    media_pipeline.process_task(task_id, "w-import")
    done = storage.get_task(task_id)
    assert done["status"] == "success" and done["stage"] == "完成"
    assert not done.get("media_path")                       # 零存储
    assert len(done["segments"]) == 3


def test_retry_clears_segments_so_normal_tasks_are_not_mistaken_for_imports(client):
    """queue_task 必须清 segments,否则重试普通任务会被当成导入任务而跳过转录。"""
    owner = storage.get_user_by_email(EMAIL)
    storage.create_task({"id": "bili1", "owner_id": owner["id"], "title": "B站", "source_type": "bilibili",
                         "source": "https://www.bilibili.com/video/BV1x", "status": "success",
                         "segments": [{"start": 0, "end": 1, "text": "旧文字"}],
                         "translations": ["old translation"], "translation_lang": "en", "paragraphs": [0],
                         "summary_md": "# 旧摘要", "chapters": [{"title": "旧章节", "start": 0}],
                         "mindmap": {"nodes": {"old": {"title": "旧"}}}, "translation_visible": True})
    storage.queue_task("bili1")
    retried = storage.get_task("bili1")
    assert retried["segments"] == [] and retried["translations"] == []
    assert retried["translation_lang"] is None and retried["paragraphs"] == []
    assert retried["summary_md"] == "" and retried["chapters"] == [] and retried["mindmap"] == {}
    assert retried["translation_visible"] is False


def test_imported_transcript_cannot_be_retried_as_server_side_youtube(client):
    task_id = client.post("/api/tasks/transcript-import", json={"url": YT, "text": PASTED}).json()["id"]
    storage.update_task(task_id, status="failed", error="AI 服务暂不可用")
    response = client.post(f"/api/tasks/{task_id}/retry")
    assert response.status_code == 409
    assert "回到原视频页再次导入" in response.text
    assert storage.get_task(task_id)["segments"]  # 拒绝重试不能清掉用户已导入的字幕


# ---- 去重(0.11.2):同一原视频重复导入不再建重复任务 ----

def test_duplicate_import_returns_existing_task(client):
    first = client.post("/api/tasks/transcript-import", json={"url": YT, "text": PASTED, "title": "第一次"})
    assert first.status_code == 202
    again = client.post("/api/tasks/transcript-import", json={"url": YT, "text": PASTED, "title": "第二次"})
    assert again.status_code == 200                     # 200 而非 202 = 复用旧任务
    assert again.json()["duplicate"] is True
    assert again.json()["id"] == first.json()["id"]     # 同一条,不是新建
    assert len(storage.list_tasks()) == 1


def test_force_flag_cannot_bypass_source_reuse(client):
    first = client.post("/api/tasks/transcript-import", json={"url": YT, "text": PASTED})
    again = client.post("/api/tasks/transcript-import", json={"url": YT, "text": PASTED, "force": True})
    assert again.status_code == 422
    assert first.status_code == 202
    assert len(storage.list_tasks()) == 1


def test_failed_task_does_not_block_reimport(client):
    """失败的任务不该挡住重导——用户就是想重来一次。"""
    first = client.post("/api/tasks/transcript-import", json={"url": YT, "text": PASTED}).json()["id"]
    storage.update_task(first, status="failed", error="AI 挂了")
    again = client.post("/api/tasks/transcript-import", json={"url": YT, "text": PASTED})
    assert again.status_code == 202 and again.json()["id"] != first


@pytest.mark.parametrize("source, origin, expected", [
    ("https://www.bilibili.com/video/BV1ys411472E?p=2", "ai", "ai"),
    ("https://www.bilibili.com/video/BV1ys411472E?p=2", "manual", "manual"),
    (YT, "ai", ""),
    ("", "ai", ""),
])
def test_subtitle_origin_is_persisted_only_for_bilibili(client, source, origin, expected):
    response = client.post("/api/tasks/transcript-import", json={
        "url": source, "text": PASTED, "subtitle_origin": origin,
    })
    assert response.status_code == 202, response.text
    assert storage.get_task(response.json()["id"])["subtitle_origin"] == expected


def test_subtitle_origin_rejects_unknown_values(client):
    response = client.post("/api/tasks/transcript-import", json={"text": PASTED, "subtitle_origin": "translation"})
    assert response.status_code == 422
