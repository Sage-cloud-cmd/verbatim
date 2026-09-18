"""Exercise the real AI probe and model service with a fake opener, never a provider."""
import io
import json
import traceback
import urllib.error
import pytest
from videotranscriber.services import content, user_models
from videotranscriber.domain.asr_errors import CloudASRError
from videotranscriber.integrations import openai_asr

KEY = "FixturePrivateCredential"
PAYLOAD = {"provider": "openai_compatible", "base_url": "https://example.com/v1", "model": "test-model", "key": KEY}

@pytest.fixture(autouse=True)
def no_saved_configs(monkeypatch):
    monkeypatch.setattr(user_models.repository, "list_user_model_configs", lambda user_id: [])

@pytest.mark.parametrize("status,code,kind", [
    (401, None, "credential"), (402, None, "billing"),
    (429, None, "transient"), (429, "insufficient_quota", "billing"),
    (500, None, "transient"), (400, KEY, "invalid"),
])
def test_real_ai_probe_preserves_safe_classification(monkeypatch, status, code, kind):
    budgets = []
    original_read = openai_asr.read_limited
    def limited(response, *, max_bytes, deadline):
        budgets.append(max_bytes)
        return original_read(response, max_bytes=max_bytes, deadline=deadline)
    class Opener:
        def open(self, request, timeout):
            body = io.BytesIO(json.dumps({"error": {"code": code, "message": f"reflected {KEY}"}}).encode())
            raise urllib.error.HTTPError("https://example.com", status, KEY, {}, body)
    monkeypatch.setattr(openai_asr.urllib.request, "build_opener", lambda *args: Opener())
    monkeypatch.setattr(openai_asr, "read_limited", limited)
    with pytest.raises(CloudASRError) as caught:
        user_models.test_config("fixture-user", "ai", PAYLOAD, content.ai_connectivity_test)
    assert caught.value.kind == kind
    assert caught.value.code == (code if code and code != KEY else str(status))
    assert budgets == [16 * 1024]
    assert caught.value.__cause__ is None
    assert KEY not in "".join(traceback.format_exception(type(caught.value), caught.value, caught.value.__traceback__))

@pytest.mark.parametrize("broken,kind", [("network", "transient"), ("response", "invalid")])
def test_probe_network_and_response_categories(monkeypatch, broken, kind):
    class Opener:
        def open(self, request, timeout):
            if broken == "network":
                raise urllib.error.URLError(KEY)
            return io.BytesIO(b'{"unexpected":true}')
    monkeypatch.setattr(openai_asr.urllib.request, "build_opener", lambda *args: Opener())
    with pytest.raises(CloudASRError) as caught:
        user_models.test_config("fixture-user", "ai", PAYLOAD, content.ai_connectivity_test)
    assert caught.value.kind == kind
    assert KEY not in str(caught.value)


def test_ai_calls_revalidate_endpoint_before_sending_a_key(monkeypatch):
    import pytest
    from videotranscriber.services import content
    opened = []
    monkeypatch.setattr(content.urllib.request.OpenerDirector, 'open', lambda *args, **kwargs: opened.append(args))
    with pytest.raises(content.AIServiceError):
        content._api_request_uncounted('s', 'u', {'key': 'k', 'base_url': 'http://169.254.169.254/v1', 'model': 'm'})
    with pytest.raises(content.AIServiceError) as caught:
        content.ai_connectivity_test({'key': 'k', 'base_url': 'http://127.0.0.1/v1', 'model': 'm'})
    assert caught.value.kind == 'invalid' and opened == []


def test_ai_response_read_is_size_and_time_bounded(monkeypatch):
    import io
    import pytest
    from videotranscriber.infrastructure import http_limits
    from videotranscriber.services import content

    class Response(io.BytesIO):
        headers = {'content-type': 'application/json'}

    monkeypatch.setattr(content.urllib.request.OpenerDirector, 'open',
                        lambda self, req, timeout: Response(b'{"choices":[{"message":{"content":"ok"}}]}'))
    budgets = []

    def limited(response, *, max_bytes, deadline):
        budgets.append(max_bytes)
        raise http_limits.ResponseTooLarge('too large')

    monkeypatch.setattr(content, 'read_limited', limited)
    with pytest.raises(content.AIServiceError):
        content._api_request_uncounted('s', 'u', {'key': 'k', 'base_url': 'https://api.example.com/v1', 'model': 'm'})
    assert budgets == [content._MAX_AI_RESPONSE_BYTES]
