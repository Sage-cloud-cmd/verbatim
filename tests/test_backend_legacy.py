"""Legacy end-to-end backend regression suite."""

from __future__ import annotations

import hashlib
import json
import os
import socket
import sqlite3
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
import http.cookiejar
import uuid
from pathlib import Path
from unittest import mock

# Isolate every test run before importing modules whose paths are environment-derived.
_TEMP = tempfile.TemporaryDirectory(prefix="video-transcriber-tests-")
os.environ["VIDEO_TRANSCRIBER_DATA_DIR"] = _TEMP.name
os.environ["TRANSCRIBE_WORKERS"] = "1"
os.environ["VIDEO_TRANSCRIBER_ADMIN_EMAIL"] = "admin@example.com"
os.environ["VIDEO_TRANSCRIBER_ADMIN_PASSWORD"] = "AdminPass123!"
os.environ["VIDEO_TRANSCRIBER_COOKIE_SECURE"] = "0"

from videotranscriber.web import application as app_module
from videotranscriber.services import authentication as auth
from videotranscriber.services import transcription as media_pipeline
from videotranscriber.infrastructure import storage


_COOKIE_JAR = http.cookiejar.CookieJar()
urllib.request.install_opener(urllib.request.build_opener(
    urllib.request.ProxyHandler({}),
    urllib.request.HTTPCookieProcessor(_COOKIE_JAR),
))


def request(method: str, url: str, body: bytes | None = None, headers: dict[str, str] | None = None):
    req = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as response:
            raw = response.read()
            return response.status, json.loads(raw) if raw else None
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        return exc.code, json.loads(raw) if raw else None


def new_client():
    return urllib.request.build_opener(
        urllib.request.ProxyHandler({}),
        urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()),
    )


def client_request(client, method: str, url: str, payload: dict | None = None, headers: dict[str, str] | None = None):
    body = json.dumps(payload).encode() if payload is not None else None
    merged = {"Content-Type": "application/json"} if payload is not None else {}
    merged.update(headers or {})
    req = urllib.request.Request(url, data=body, headers=merged, method=method)
    try:
        with client.open(req, timeout=5) as response:
            raw = response.read()
            content_type = response.headers.get("Content-Type", "")
            return response.status, json.loads(raw) if raw and "json" in content_type else raw
    except urllib.error.HTTPError as exc:
        raw = exc.read()
        return exc.code, json.loads(raw) if raw else None


class SecurityTests(unittest.TestCase):
    def test_filename_is_flattened_and_mime_must_match(self) -> None:
        clean, ext = media_pipeline.validate_media("../../unsafe/name.mp3", "audio/mpeg")
        self.assertEqual(clean, "name.mp3")
        self.assertEqual(ext, ".mp3")
        with self.assertRaisesRegex(media_pipeline.PipelineError, "MIME"):
            media_pipeline.validate_media("clip.mp3", "text/plain")
        with self.assertRaisesRegex(media_pipeline.PipelineError, "扩展名"):
            media_pipeline.validate_media("payload.exe", "application/octet-stream")

    def test_url_rejects_credentials_private_and_non_http(self) -> None:
        for value in ("file:///etc/passwd", "http://user:pass@example.com/a.mp3", ""):
            with self.subTest(value=value), self.assertRaises(media_pipeline.PipelineError):
                media_pipeline.validate_public_url(value)
        # 坑①:【不做 DNS 解析】(Fake-IP 下解析域名成 198.18.x 会误杀 youtube/抖音)。
        # 只拦 IP 字面量与整数/短式 IPv4 写法指向本机/内网/保留段。
        for value in ("http://127.0.0.1/a.mp3", "http://169.254.169.254/meta", "http://2130706433/a",
                      "http://localhost/a.mp3", "http://10.0.0.5/a.mp3"):
            with self.subTest(value=value), self.assertRaisesRegex(media_pipeline.PipelineError, "本机|私网|保留"):
                media_pipeline.validate_public_url(value)
        # 域名一律放行(不解析),公开平台链接照常通过
        for value in ("https://www.youtube.com/watch?v=abc", "https://example.test/a.mp3"):
            with self.subTest(value=value):
                self.assertEqual(media_pipeline.validate_public_url(value), value)


class Stage1DatabaseTests(unittest.TestCase):
    def _storage_paths(self, root: Path) -> dict[str, Path]:
        return {
            "DATA_DIR": root,
            "DB_PATH": root / "app.db",
            "UPLOAD_DIR": root / "uploads",
            "EXPORT_DIR": root / "exports",
        }

    def test_old_schema_migrates_idempotently_and_backfills_owner(self) -> None:
        with tempfile.TemporaryDirectory(prefix="video-transcriber-old-db-") as temp:
            paths = self._storage_paths(Path(temp))
            with mock.patch.multiple(storage, **paths):
                with sqlite3.connect(paths["DB_PATH"]) as conn:
                    conn.executescript("""
                    CREATE TABLE tasks (
                      id TEXT PRIMARY KEY, title TEXT NOT NULL, source_type TEXT NOT NULL, source TEXT,
                      media_path TEXT, status TEXT NOT NULL DEFAULT 'pending', progress INTEGER NOT NULL DEFAULT 0,
                      error TEXT, duration REAL, language TEXT DEFAULT 'zh',
                      segments_json TEXT NOT NULL DEFAULT '[]', chapters_json TEXT NOT NULL DEFAULT '[]',
                      summary_md TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                      completed_at TEXT
                    );
                    INSERT INTO tasks (
                      id, title, source_type, status, created_at, updated_at
                    ) VALUES ('legacy', '旧任务', 'url', 'failed', '2026-01-01', '2026-01-01');
                    """)
                storage.init_db()
                storage.init_db()
                admin = storage.ensure_admin(
                    "legacy-admin@example.com", auth.hash_password("LegacyAdmin123!")
                )
                storage.ensure_admin(
                    "legacy-admin@example.com", auth.hash_password("IgnoredPassword123!")
                )
                with storage.connect() as conn:
                    columns = {row["name"] for row in conn.execute("PRAGMA table_info(tasks)")}
                    owner_id = conn.execute(
                        "SELECT owner_id FROM tasks WHERE id = 'legacy'"
                    ).fetchone()[0]
                    indexes = {row["name"] for row in conn.execute("PRAGMA index_list(tasks)")}
                    with self.assertRaises(sqlite3.IntegrityError):
                        conn.execute("UPDATE tasks SET owner_id = NULL WHERE id = 'legacy'")
                self.assertIn("owner_id", columns)
                self.assertEqual(owner_id, admin["id"])
                self.assertIn("idx_tasks_owner_created", indexes)

    def test_twenty_approved_accounts_use_hashed_secrets_and_sessions_revoke(self) -> None:
        with tempfile.TemporaryDirectory(prefix="video-transcriber-auth-db-") as temp:
            paths = self._storage_paths(Path(temp))
            with mock.patch.multiple(storage, **paths):
                storage.init_db()
                plaintext = "ApprovedUser123!"
                password_hash = auth.hash_password(plaintext)
                users = [
                    storage.create_user(
                        f"approved-{index}@example.com", password_hash, status="approved"
                    )
                    for index in range(20)
                ]
                tokens = [auth.create_session(user["id"]) for user in users]
                self.assertEqual(len(set(tokens)), 20)
                for user, token in zip(users, tokens):
                    self.assertEqual(auth.user_for_token(token)["id"], user["id"])
                with self.assertRaises(ValueError):
                    storage.create_user("account-21@example.com", password_hash, status="approved")
                with storage.connect() as conn:
                    saved_passwords = [row[0] for row in conn.execute("SELECT password_hash FROM users")]
                    saved_tokens = [row[0] for row in conn.execute("SELECT token_hash FROM sessions")]
                self.assertNotIn(plaintext, saved_passwords)
                self.assertNotIn(tokens[0], saved_tokens)
                self.assertEqual(
                    set(saved_tokens), {hashlib.sha256(token.encode()).hexdigest() for token in tokens}
                )
                self.assertNotIn(plaintext.encode(), paths["DB_PATH"].read_bytes())
                self.assertNotIn(tokens[0].encode(), paths["DB_PATH"].read_bytes())
                auth.logout(tokens[0])
                self.assertIsNone(auth.user_for_token(tokens[0]))
                self.assertIsNotNone(auth.user_for_token(tokens[1]))


class StorageTests(unittest.TestCase):
    def setUp(self) -> None:
        storage.init_db()
        self.admin = storage.ensure_admin("admin@example.com", app_module.auth.hash_password("AdminPass123!"))
        with storage.connect() as conn:
            conn.execute("DELETE FROM tasks")

    def test_crud_and_safe_media_cleanup(self) -> None:
        media = storage.UPLOAD_DIR / "owned.mp3"
        media.write_bytes(b"audio")
        created = storage.create_task({
            "id": "crud-1", "owner_id": self.admin["id"], "title": "owned.mp3", "source_type": "upload",
            "media_path": str(media), "status": "pending",
        })
        self.assertEqual(created["id"], "crud-1")
        self.assertEqual(storage.list_tasks()[0]["id"], "crud-1")
        updated = storage.update_task("crud-1", status="failed", error="expected")
        self.assertEqual(updated["status"], "failed")
        self.assertEqual(storage.get_task("crud-1")["error"], "expected")
        self.assertIsNotNone(storage.delete_task("crud-1"))
        self.assertFalse(media.exists())
        self.assertIsNone(storage.get_task("crud-1"))

    def test_delete_never_unlinks_outside_upload_root(self) -> None:
        outside = Path(_TEMP.name).parent / "video-transcriber-outside-sentinel"
        outside.write_bytes(b"keep")
        try:
            storage.create_task({
                "id": "outside", "owner_id": self.admin["id"], "title": "sentinel", "source_type": "upload",
                "media_path": str(outside), "status": "failed",
            })
            storage.delete_task("outside")
            self.assertEqual(outside.read_bytes(), b"keep")
        finally:
            outside.unlink(missing_ok=True)


class HTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        storage.init_db()
        admin = storage.ensure_admin("admin@example.com", app_module.auth.hash_password("AdminPass123!"))
        with storage.connect() as conn:
            conn.execute("DELETE FROM tasks")
        storage.create_task({
            "id": "interrupted", "owner_id": admin["id"], "title": "restart.mp3", "source_type": "url",
            "source": "https://example.test/restart.mp3", "status": "processing",
        })
        cls.url_patch = mock.patch.object(
            app_module, "validate_public_url", side_effect=lambda value: value.strip()
        )
        cls.url_patch.start()

        import uvicorn
        probe = socket.socket()
        probe.bind(("127.0.0.1", 0))
        cls.port = probe.getsockname()[1]
        probe.close()
        config = uvicorn.Config(app_module.app, host="127.0.0.1", port=cls.port, log_level="error")
        cls.server = uvicorn.Server(config)
        cls.thread = threading.Thread(target=cls.server.run, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.port}"
        deadline = time.time() + 10
        while time.time() < deadline:
            try:
                status, _ = request("GET", cls.base + "/api/health")
                if status == 200:
                    break
            except OSError:
                time.sleep(0.05)
        else:
            raise RuntimeError("Uvicorn did not start")
        status, payload = request(
            "POST", cls.base + "/api/login",
            json.dumps({"email": "admin@example.com", "password": "AdminPass123!"}).encode(),
            {"Content-Type": "application/json"},
        )
        if status != 200:
            raise RuntimeError(f"Admin login failed: {status} {payload}")
        cls.admin = payload["user"]

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server.should_exit = True
        cls.thread.join(timeout=10)
        cls.url_patch.stop()

    def test_01_startup_recovery_and_health(self) -> None:
        status, health = request("GET", self.base + "/api/health")
        self.assertEqual(status, 200)
        self.assertFalse(health["ok"])
        self.assertEqual(health["worker"]["active_workers"], 0)

        storage.record_worker_heartbeat("http-test-slot")
        status, health = request("GET", self.base + "/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["worker"]["ok"])
        self.assertEqual(health["worker"]["active_workers"], 1)
        self.assertEqual(
            health["ok"],
            health["transcription_dependencies_ready"] and all(health["storage"].values()),
        )

        status, item = request("GET", self.base + "/api/tasks/interrupted")
        self.assertEqual(status, 200)
        self.assertEqual(item["status"], "processing")
        self.assertEqual(item["queue_stage"], "processing")
        self.assertEqual(item["attempts"], 0)

    def test_02_upload_list_detail_retry_delete(self) -> None:
        status, item = request(
            "POST", self.base + "/api/tasks/upload", b"not-empty-test-media",
            {"Content-Type": "audio/mpeg", "X-Filename": "../../voice.mp3", "X-Language": "zh"},
        )
        self.assertEqual(status, 202)
        self.assertEqual(item["title"], "voice.mp3")
        task_id = item["id"]
        self.assertTrue(Path(item["media_path"]).is_file())

        status, items = request("GET", self.base + "/api/tasks")
        self.assertEqual(status, 200)
        self.assertIn(task_id, {row["id"] for row in items})
        status, detail = request("GET", self.base + f"/api/tasks/{task_id}")
        self.assertEqual((status, detail["id"]), (200, task_id))

        status, error = request("POST", self.base + f"/api/tasks/{task_id}/retry", b"")
        self.assertEqual(status, 409)
        self.assertIn("失败", error["detail"])
        storage.update_task(task_id, status="failed", error="test failure")
        status, retried = request("POST", self.base + f"/api/tasks/{task_id}/retry", b"")
        self.assertEqual(status, 202)
        self.assertEqual((retried["status"], retried["progress"], retried["error"]), ("pending", 0, None))

        media_path = Path(retried["media_path"])
        status, _ = request("DELETE", self.base + f"/api/tasks/{task_id}")
        self.assertEqual(status, 204)
        self.assertFalse(media_path.exists())
        self.assertEqual(request("GET", self.base + f"/api/tasks/{task_id}")[0], 404)

    def test_03_url_creation_and_not_found(self) -> None:
        body = json.dumps({"url": "https://www.bilibili.com/video/BV1DAgS6SEga", "language": "auto"}).encode()
        status, item = request(
            "POST", self.base + "/api/tasks/url", body, {"Content-Type": "application/json"}
        )
        self.assertEqual(status, 202)
        self.assertEqual(item["source_type"], "bilibili")

        douyin = json.dumps({"url": "https://v.douyin.com/test", "language": "auto"}).encode()
        status, error = request(
            "POST", self.base + "/api/tasks/url", douyin, {"Content-Type": "application/json"}
        )
        self.assertEqual(status, 400)
        self.assertIn("Chrome 扩展", error["detail"])

        youtube = json.dumps({"url": "https://www.youtube.com/watch?v=test", "language": "auto"}).encode()
        status, error = request(
            "POST", self.base + "/api/tasks/url", youtube, {"Content-Type": "application/json"}
        )
        self.assertEqual(status, 400)
        self.assertIn("Chrome 扩展", error["detail"])

        unsupported = json.dumps({"url": "https://example.test/media.mp4", "language": "auto"}).encode()
        status, error = request(
            "POST", self.base + "/api/tasks/url", unsupported, {"Content-Type": "application/json"}
        )
        self.assertEqual(status, 400)
        self.assertIn("YouTube", error["detail"])

        self.assertEqual(request("DELETE", self.base + "/api/tasks/missing")[0], 404)
        storage.update_task(item["id"], status="failed")
        self.assertEqual(request("POST", self.base + f"/api/tasks/{item['id']}/retry", b"")[0], 202)
        self.assertEqual(request("DELETE", self.base + f"/api/tasks/{item['id']}")[0], 204)

    def test_04_upload_rejections_and_demo_retry_rejection(self) -> None:
        status, _ = request(
            "POST", self.base + "/api/tasks/upload", b"x",
            {"Content-Type": "text/plain", "X-Filename": "bad.mp3"},
        )
        self.assertEqual(status, 400)
        status, _ = request(
            "POST", self.base + "/api/tasks/upload", b"",
            {"Content-Type": "audio/mpeg", "X-Filename": "empty.mp3"},
        )
        self.assertEqual(status, 400)
        status, demo = request("POST", self.base + "/api/tasks/demo", b"")
        self.assertEqual(status, 201)
        self.assertEqual(request("POST", self.base + f"/api/tasks/{demo['id']}/retry", b"")[0], 409)
        request("DELETE", self.base + f"/api/tasks/{demo['id']}")

    def test_05_detail_workspace_edit_media_and_exports(self) -> None:
        with urllib.request.urlopen(self.base + "/") as response:
            home = response.read().decode()
            self.assertEqual(response.status, 200)
            self.assertIn("/static/app/assets/workbench-", home)
        # 不存在的任务在中间件里就被弹回工作台(302),所以这里读到的是工作台,不是详情页。
        with urllib.request.urlopen(self.base + "/tasks/missing-detail") as response:
            missing_shell = response.read().decode()
            self.assertEqual(response.status, 200)
            self.assertIn("/static/app/assets/workbench-", missing_shell)
            self.assertNotIn("/static/app/assets/detail-", missing_shell)
        self.assertEqual(request("GET", self.base + "/api/tasks/missing-detail")[0], 404)

        storage.create_task({
            "id": "no-media-fixture", "owner_id": self.admin["id"], "title": "无媒体测试", "source_type": "url",
            "source": "https://example.test/no-media.mp3", "status": "success",
            "segments": [{"start": 0.0, "end": 1.0, "text": "仅验证无媒体边界。"}],
        })
        self.assertEqual(request("GET", self.base + "/api/tasks/no-media-fixture/media")[0], 404)

        media = storage.UPLOAD_DIR / "detail-fixture.mp3"
        media.write_bytes(b"ID3 browser-test fixture")
        storage.create_task({
            "id": "detail-fixture", "owner_id": self.admin["id"], "title": "详情交互测试夹具", "source_type": "upload",
            "media_path": str(media), "status": "success", "duration": 12.5,
            "segments": [
                {"start": 0.0, "end": 5.0, "text": "测试夹具原文，不代表模型输出。"},
                {"start": 5.0, "end": 12.5, "text": "第二段用于验证导出。"},
            ],
            "chapters": [{"start": 0.0, "title": "测试章节", "summary": "仅用于自动化验证"}],
            "summary_md": "# 测试摘要\n\n仅用于自动化验证。",
        })
        try:
            with urllib.request.urlopen(self.base + "/tasks/detail-fixture") as response:
                html = response.read().decode()
                self.assertEqual(response.status, 200)
                self.assertIn("/static/app/assets/detail-", html)
                # AI 不可用时的降级必须**如实说明**（回答来自转录检索），而且
                # 界面一个字都不许提是哪家 provider。旧详情页 static/detail.js
                # 已删除，这两条改钉新详情页的问答面板。
                ask = (
                    Path(__file__).resolve().parents[1]
                    / "frontend/src/chat/AskPanel.tsx"
                ).read_text(encoding="utf-8")
                self.assertIn('result.mode === "local"', ask)
                self.assertNotIn("result.provider", ask)

            detail_before = request("GET", self.base + "/api/tasks/detail-fixture")[1]
            status, updated = request(
                "PATCH", self.base + "/api/tasks/detail-fixture/segments/0",
                json.dumps({
                    "text": "已持久化的测试编辑。",
                    "expected_content_revision": detail_before["content_revision"],
                }).encode(),
                {"Content-Type": "application/json"},
            )
            self.assertEqual(status, 200)
            self.assertEqual(updated["segment"]["text"], "已持久化的测试编辑。")
            self.assertEqual(request("GET", self.base + "/api/tasks/detail-fixture")[1]["segments"][0]["text"], "已持久化的测试编辑。")
            current_revision = updated["content_revision"]
            self.assertEqual(request(
                "PATCH", self.base + "/api/tasks/detail-fixture/segments/99",
                json.dumps({"text": "x", "expected_content_revision": current_revision}).encode(),
                {"Content-Type": "application/json"},
            )[0], 404)
            self.assertEqual(request(
                "PATCH", self.base + "/api/tasks/detail-fixture/segments/0",
                json.dumps({"text": "   ", "expected_content_revision": current_revision}).encode(),
                {"Content-Type": "application/json"},
            )[0], 400)
            self.assertEqual(
                request(
                    "PATCH", self.base + "/api/tasks/detail-fixture/segments/0",
                    json.dumps({
                        "text": "x", "expected_content_revision": current_revision,
                        "status": "failed",
                    }).encode(),
                    {"Content-Type": "application/json"},
                )[0],
                422,
            )

            with urllib.request.urlopen(self.base + "/api/tasks/detail-fixture/media") as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(response.read(), b"ID3 browser-test fixture")
            range_request = urllib.request.Request(
                self.base + "/api/tasks/detail-fixture/media", headers={"Range": "bytes=0-2"}
            )
            with urllib.request.urlopen(range_request) as response:
                self.assertEqual(response.status, 206)
                self.assertEqual(response.headers.get("Accept-Ranges"), "bytes")
                self.assertEqual(response.headers.get("Content-Range"), "bytes 0-2/24")
                self.assertEqual(response.read(), b"ID3")
            for fmt, marker in (("txt", "已持久化"), ("srt", "-->"), ("vtt", "WEBVTT"), ("md", "完整转录")):
                with self.subTest(fmt=fmt), urllib.request.urlopen(self.base + f"/api/tasks/detail-fixture/export/{fmt}") as response:
                    self.assertEqual(response.status, 200)
                    self.assertIn(marker, response.read().decode())
        finally:
            storage.delete_task("detail-fixture")
            storage.delete_task("no-media-fixture")

    def test_06_user_approval_ownership_disable_and_password_reset(self) -> None:
        app_module._rate_attempts.clear()
        suffix = uuid.uuid4().hex[:8]
        email_a, email_b = f"a-{suffix}@example.com", f"b-{suffix}@example.com"
        password_a, password_b = "UserAPass123!", "UserBPass123!"
        client_a, client_b = new_client(), new_client()

        for client, email, password in ((client_a, email_a, password_a), (client_b, email_b, password_b)):
            status, registered = client_request(client, "POST", self.base + "/api/register", {
                "email": email, "password": password,
            })
            self.assertEqual(status, 201)
            self.assertTrue(registered["ok"])
            status, _ = client_request(client, "POST", self.base + "/api/login", {
                "email": email, "password": password,
            })
            self.assertEqual(status, 401)

        status, users = request("GET", self.base + "/api/admin/users")
        self.assertEqual(status, 200)
        by_email = {user["email"]: user for user in users}
        user_a, user_b = by_email[email_a], by_email[email_b]
        for user in (user_a, user_b):
            status, approved = request(
                "PATCH", self.base + f"/api/admin/users/{user['id']}/status",
                json.dumps({"status": "approved"}).encode(), {"Content-Type": "application/json"},
            )
            self.assertEqual(status, 200)
            self.assertEqual(approved["status"], "approved")

        app_module._rate_attempts.clear()
        for client, email, password in ((client_a, email_a, password_a), (client_b, email_b, password_b)):
            status, logged_in = client_request(client, "POST", self.base + "/api/login", {
                "email": email, "password": password,
            })
            self.assertEqual(status, 200)
            self.assertEqual(logged_in["user"]["email"], email)

        task_id = f"owner-{suffix}"
        storage.create_task({
            "id": task_id, "owner_id": user_a["id"], "title": "A 的隔离任务",
            "source_type": "url", "source": "https://example.com/a.mp3", "status": "success",
            "segments": [{"start": 0.0, "end": 1.0, "text": "不可被 B 读取或修改"}],
            "summary_md": "原始总结",
        })
        try:
            status, tasks_a = client_request(client_a, "GET", self.base + "/api/tasks")
            self.assertEqual(status, 200)
            self.assertIn(task_id, {item["id"] for item in tasks_a})
            status, tasks_b = client_request(client_b, "GET", self.base + "/api/tasks")
            self.assertEqual(status, 200)
            self.assertNotIn(task_id, {item["id"] for item in tasks_b})

            summary_signature = app_module._mindmap_source_signature("原始总结")
            probes = [
                ("GET", f"/api/tasks/{task_id}", None),
                ("GET", f"/api/tasks/{task_id}/media", None),
                ("GET", f"/api/tasks/{task_id}/export/txt", None),
                ("PATCH", f"/api/tasks/{task_id}/segments/0", {
                    "text": "B 修改", "expected_content_revision": 0,
                }),
                ("POST", f"/api/tasks/{task_id}/summary", None),
                ("PATCH", f"/api/tasks/{task_id}/summary", {
                    "summary_md": "B 总结", "expected_content_revision": 0,
                    "expected_summary_signature": summary_signature,
                }),
                ("PATCH", f"/api/tasks/{task_id}/mindmap", {
                    "nodes": {}, "positions": {}, "source_signature": summary_signature,
                    "expected_mindmap_revision": 0,
                }),
                ("POST", f"/api/tasks/{task_id}/questions", {"question": "内容是什么？"}),
                ("POST", f"/api/tasks/{task_id}/retry", None),
                ("DELETE", f"/api/tasks/{task_id}", None),
            ]
            for method, path, payload in probes:
                with self.subTest(method=method, path=path):
                    status, _ = client_request(client_b, method, self.base + path, payload)
                    self.assertEqual(status, 404)
            unchanged = storage.get_task(task_id, owner_id=user_a["id"])
            self.assertIsNotNone(unchanged)
            self.assertEqual(unchanged["segments"][0]["text"], "不可被 B 读取或修改")
            self.assertEqual(unchanged["summary_md"], "原始总结")
            self.assertEqual(unchanged["status"], "success")

            status, disabled = request(
                "PATCH", self.base + f"/api/admin/users/{user_b['id']}/status",
                json.dumps({"status": "disabled"}).encode(), {"Content-Type": "application/json"},
            )
            self.assertEqual(status, 200)
            self.assertEqual(disabled["status"], "disabled")
            self.assertEqual(client_request(client_b, "GET", self.base + "/api/tasks")[0], 401)

            status, reset = request("POST", self.base + f"/api/admin/users/{user_a['id']}/reset-password")
            self.assertEqual(status, 200)
            temporary = reset["temporary_password"]
            self.assertTrue(reset["must_change_password"])
            self.assertEqual(client_request(client_a, "GET", self.base + "/api/tasks")[0], 401)

            app_module._rate_attempts.clear()
            temp_client = new_client()
            status, temp_login = client_request(temp_client, "POST", self.base + "/api/login", {
                "email": email_a, "password": temporary,
            })
            self.assertEqual(status, 200)
            self.assertTrue(temp_login["user"]["must_change_password"])
            self.assertEqual(client_request(temp_client, "GET", self.base + "/api/tasks")[0], 403)
            status, changed = client_request(temp_client, "POST", self.base + "/api/change-password", {
                "current_password": temporary, "new_password": "UserANewPass123!",
            })
            self.assertEqual(status, 200)
            self.assertTrue(changed["ok"])
            self.assertEqual(client_request(temp_client, "GET", self.base + "/api/tasks")[0], 200)

            app_module._rate_attempts.clear()
            final_client = new_client()
            self.assertEqual(client_request(final_client, "POST", self.base + "/api/login", {
                "email": email_a, "password": "UserANewPass123!",
            })[0], 200)
            self.assertEqual(client_request(final_client, "GET", self.base + "/api/tasks")[0], 200)
        finally:
            storage.delete_task(task_id)


if __name__ == "__main__":
    unittest.main(verbosity=2)
