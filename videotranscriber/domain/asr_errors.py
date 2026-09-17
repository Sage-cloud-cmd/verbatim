"""Safe cloud ASR failure metadata, without provider messages or request details."""
import re

_PROVIDERS = {"dashscope", "openai_compatible"}
_KINDS = {"billing", "credential", "transient", "invalid"}
_CODE = re.compile(r"[A-Za-z][A-Za-z0-9._]{0,63}", re.ASCII)


def safe_code(code, status=None) -> str:
    if isinstance(code, str) and _CODE.fullmatch(code):
        return code
    if isinstance(status, int) and not isinstance(status, bool) and 100 <= status <= 599:
        return str(status)
    return "InvalidResponse"


class CloudASRError(Exception):
    def __init__(self, provider: str, kind: str = "invalid", code="InvalidResponse"):
        self.provider = provider if provider in _PROVIDERS else "unknown"
        self.kind = kind if kind in _KINDS else "invalid"
        status = int(code) if isinstance(code, str) and re.fullmatch(r"[1-5][0-9]{2}", code) else code
        self.code = safe_code(code, status)
        super().__init__(f"HTTP {self.code}" if self.code.isdigit() else self.code)


def classify_error(provider: str, status=None, code=None) -> CloudASRError:
    code = safe_code(code, status)
    if (provider == "dashscope" and code in {"Arrearage", "AllocationQuota.FreeTierOnly"}) or (
        provider == "openai_compatible" and (status == 402 or (status == 429 and code == "insufficient_quota"))
    ):
        kind = "billing"
    elif status in {401, 403} or (provider == "dashscope" and code == "InvalidApiKey"):
        kind = "credential"
    elif status is None or status == 429 or 500 <= status <= 599:
        kind = "transient"
    else:
        kind = "invalid"
    if status is None and code == "InvalidResponse":
        code = "NetworkError"
    return CloudASRError(provider, kind, code)
