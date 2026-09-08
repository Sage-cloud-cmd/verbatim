#!/usr/bin/env python3
"""Mock OpenAI 兼容 AI 服务，仅用于隔离验证环境。127.0.0.1:8812。

只用标准库（http.server + threading），不装任何依赖，随便哪个 python3 都能跑：

    python3 /private/tmp/.../scratchpad/harness/mock_ai.py
    # 或指定端口/host： python3 mock_ai.py --port 8812 --host 127.0.0.1

按路径前缀切换行为，前缀之后跟标准的 OpenAI 路径（/v1/chat/completions、
/v1/models）：

    /ok/v1/chat/completions     200，返回一条正常的 mock 回复
    /e401/v1/chat/completions   401，{"error": {...}}（模拟 key 不对）
    /e404/v1/chat/completions   404，{"error": {...}}（模拟 base_url 拼错）
    /e429/v1/chat/completions   429，{"error": {...}}（模拟限流）
    /slow/v1/chat/completions   200，但先 sleep 40 秒再回（模拟站点慢/挂起，
                                 用来验证客户端的超时处理——服务端默认
                                 AI_TIMEOUT_SECONDS=30，40 秒必超时）

不带前缀直接访问 /v1/chat/completions、/v1/models 也可以，等价于 /ok/...，
方便用 curl 直接戳着玩。

【重要限制——已知限制，不是这个 mock 的 bug】
VideoTranscriber 后端（videotranscriber/web/application.py 的
`_host_points_internal`，以及 admin.py 里共享 AI 配置的同一道检查）会拒绝任何
指向本机 / 内网的 AI 接口地址（BYOK 的 x-ai-base-url 头和站长的共享 AI 配置都
过这道闸）。所以把这个 mock 的地址（http://127.0.0.1:8812/...）填进产品的
「AI 设置」或站长后台的「共享 AI」，会在填的那一步就被 400 拒绝，走不到真正
发请求这一步——这是故意的 SSRF 防护，这个 mock 服务改不了、也不该改。
这个 mock 目前只能：
  1. 被 curl / 测试脚本直接调用，验证 OpenAI 兼容格式本身对不对；
  2. 如果以后要验证"前端怎么展示 AI 报错/超时"，得改造成不经过
     `_host_points_internal` 判定为内网的地址（比如通过某个公网可达的
     反向代理转发到这台机器），这个改造本次没有做。
"""
from __future__ import annotations

import argparse
import json
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MOCK_MODEL = "mock-gpt"

MODE_PATTERN = re.compile(r"^/(ok|e401|e404|e429|slow)(?=/)")

ERROR_BODY = {
    "e401": {
        "status": 401,
        "error": {"message": "Incorrect API key provided (mock).", "type": "invalid_request_error", "code": "invalid_api_key"},
    },
    "e404": {
        "status": 404,
        "error": {"message": "Unknown request URL (mock). base_url 可能拼错了。", "type": "invalid_request_error", "code": None},
    },
    "e429": {
        "status": 429,
        "error": {"message": "Rate limit reached for requests (mock).", "type": "rate_limit_error", "code": "rate_limit_exceeded"},
    },
}

SLOW_SECONDS = 40


def _split_mode(path: str) -> tuple[str, str]:
    """返回 (mode, rest)。没有识别到前缀时 mode="ok"，rest 就是原始路径。"""
    m = MODE_PATTERN.match(path)
    if not m:
        return "ok", path
    mode = m.group(1)
    return mode, path[m.end():]


def _chat_completion_body(request_payload: dict) -> dict:
    model = request_payload.get("model") or MOCK_MODEL
    messages = request_payload.get("messages") or []
    last_user = ""
    for msg in reversed(messages):
        if msg.get("role") == "user":
            last_user = str(msg.get("content") or "")
            break
    reply = f"（mock_ai 固定回复）已收到 {len(messages)} 条消息，最后一条 user 内容前 40 字：{last_user[:40]!r}"
    now = int(time.time())
    prompt_tokens = sum(len(str(m.get("content") or "")) for m in messages) // 4 or 1
    completion_tokens = max(1, len(reply) // 4)
    return {
        "id": f"chatcmpl-mock-{now}",
        "object": "chat.completion",
        "created": now,
        "model": model,
        "choices": [
            {
                "index": 0,
                "message": {"role": "assistant", "content": reply},
                "finish_reason": "stop",
            }
        ],
        "usage": {
            "prompt_tokens": prompt_tokens,
            "completion_tokens": completion_tokens,
            "total_tokens": prompt_tokens + completion_tokens,
        },
    }


def _models_body() -> dict:
    now = int(time.time())
    return {
        "object": "list",
        "data": [
            {"id": MOCK_MODEL, "object": "model", "created": now, "owned_by": "mock_ai"},
            {"id": "mock-gpt-mini", "object": "model", "created": now, "owned_by": "mock_ai"},
        ],
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "mock_ai/1.0"

    def log_message(self, fmt: str, *args) -> None:  # noqa: A003 - stdlib signature
        # 默认会把每个请求打到 stderr；保留但加个前缀方便在 serve.log 风格的地方分辨。
        print(f"[mock_ai] {self.address_string()} - {fmt % args}")

    def _write_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _handle(self, method: str) -> None:
        mode, rest = _split_mode(self.path)

        if mode == "slow":
            time.sleep(SLOW_SECONDS)
            # sleep 完之后按 ok 处理，走到下面统一逻辑。
            mode = "ok"

        if mode in ERROR_BODY:
            spec = ERROR_BODY[mode]
            self._write_json(spec["status"], {"error": spec["error"]})
            return

        # mode == "ok"：按真实路径分发。
        path_only = rest.split("?", 1)[0]
        if path_only.endswith("/chat/completions") and method == "POST":
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            try:
                payload = json.loads(raw or b"{}")
            except json.JSONDecodeError:
                self._write_json(400, {"error": {"message": "invalid JSON body (mock)", "type": "invalid_request_error"}})
                return
            self._write_json(200, _chat_completion_body(payload))
            return
        if path_only.endswith("/models") and method == "GET":
            self._write_json(200, _models_body())
            return

        self._write_json(404, {"error": {"message": f"no mock route for {method} {self.path}", "type": "invalid_request_error"}})

    def do_GET(self) -> None:  # noqa: N802 - stdlib signature
        self._handle("GET")

    def do_POST(self) -> None:  # noqa: N802 - stdlib signature
        self._handle("POST")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8812)
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"mock_ai 监听 http://{args.host}:{args.port} （/ok /e401 /e404 /e429 /slow 前缀 + /v1/chat/completions 或 /v1/models）")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.shutdown()


if __name__ == "__main__":
    main()
