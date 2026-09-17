"""Temporary-database and fake-provider checks for shared credential protection."""
import io
import json
import traceback
import urllib.error

import pytest
from cryptography.fernet import Fernet
from videotranscriber.infrastructure import storage
from videotranscriber.services import content

KEY = "fixture-private-credential"

@pytest.fixture(autouse=True)
def isolated_shared(monkeypatch, tmp_path):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "shared.db")
    monkeypatch.setenv("VT_SECRET_KEY_FILE", str(tmp_path / "secret.key"))
    storage.init_db()


def test_shared_config_ciphertext_roundtrip_and_blank_preservation():
    storage.set_shared_ai_config(KEY, "https://example.com/v1", "model")
    raw = storage.get_setting("shared_ai")
    assert KEY not in raw
    assert "key" not in json.loads(raw)
    assert storage.get_shared_ai_config()["key"] == KEY
    storage.set_shared_ai_config("", "https://example.com/v2", "next")
    assert storage.get_shared_ai_config() == {"key": KEY, "base_url": "https://example.com/v2", "model": "next"}
    assert KEY not in storage.get_setting("shared_ai")


def test_legacy_plaintext_is_migrated_and_wrong_master_key_is_unavailable(tmp_path):
    storage.set_setting("shared_ai", json.dumps({"key": KEY, "base_url": "https://example.com", "model": "m"}))
    assert storage.get_shared_ai_config()["key"] == KEY
    assert KEY not in storage.get_setting("shared_ai")
    (tmp_path / "secret.key").write_bytes(Fernet.generate_key())
    assert storage.get_shared_ai_config() is None


class Response(io.BytesIO):
    headers = {"content-type": "text/event-stream"}


@pytest.mark.parametrize("channel", ["sse", "http", "url", "probe_sse", "probe_url"])
def test_provider_reflected_key_never_enters_errors_or_probe_detail(monkeypatch, channel):
    error = {"message": f"invalid {KEY}", "code": f"bad_{KEY}"}
    class Opener:
        def open(self, request, timeout):
            if channel in {"url", "probe_url"}:
                raise urllib.error.URLError(f"bad Authorization Bearer {KEY}")
            if channel == "http":
                raise urllib.error.HTTPError("https://example.com", 401, KEY, {}, io.BytesIO(json.dumps({"error": error}).encode()))
            return Response(f'data: {json.dumps({"error": error})}\n\n'.encode())
    monkeypatch.setattr(content.urllib.request, "build_opener", lambda *args: Opener())
    if channel.startswith("probe"):
        result = content._stream_probe("https://example.com", KEY, "m")
        assert result["ok"] is False
        assert KEY not in json.dumps(result)
    else:
        with pytest.raises(content.AIServiceError) as caught:
            if channel == "http":
                content.ai_connectivity_test({"key": KEY})
            else:
                content._api_request_uncounted("system", "user", {"key": KEY, "_stream": "true"})
        assert KEY not in "".join(traceback.format_exception(type(caught.value), caught.value, caught.value.__traceback__))
