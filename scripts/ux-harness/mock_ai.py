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

隔离浏览器验收使用 http://lvh.me:8812/v1（公共 DNS 指向本机）。当前后端只
检查主机名字面量，127.0.0.1 会被拒；不修改防护逻辑，也不要使用真实密钥。
/dNNNN/v1/chat/completions 可指定延迟毫秒（最多 60000），用于同步/后台生成
和取消等待的真实链路验证；笔记与问答返回各自可被产品解析的固定内容。
"""
from __future__ import annotations

import argparse
import json
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MOCK_MODEL = "mock-gpt"

MODE_PATTERN = re.compile(r"^/(ok|json|drop|e401|e404|e429|slow|d[0-9]+)(?=/)")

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
    system = str(messages[0].get("content") or "") if messages else ""
    stamps = re.findall(r"\[(\d{1,2}:\d{2}(?::\d{2})?)\]", last_user)
    stamps = list(dict.fromkeys(stamps)) or ["00:00", "00:05", "00:10"]
    selected = [stamps[0], stamps[len(stamps) // 2], stamps[-1]]
    if "学习老师" in system:
        reply = json.dumps({"answer": f"根据转录，先明确目标，再用证据检验方案，最后记录取舍。[{selected[0]}]", "followups": ["这些证据支持什么结论？"]}, ensure_ascii=False)
    elif "视频内容分析员" in system or "笔记" in system or "总结" in system:
        reply = "# 验证笔记\n\n## 内容总结\n这份隔离验证笔记将材料整理为问题、证据和行动三个层次。先确认讨论的目标与适用范围，接着比较不同方案的成本和收益，最后给出可以检验的行动。阅读时应把结论与原始证据对应起来，避免把一次观察误当成普遍规律。\n\n## 关键观点\n"
        for i, stamp in enumerate(selected):
            reply += f"\n### 观点 {i + 1}\n- 先区分事实和推断，再回到原始材料检查依据。明确目标后才能判断方法是否合适，记录边界有助于在后续实践中修正结论。[{stamp}]\n"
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

        if re.fullmatch(r"d[0-9]+", mode):
            time.sleep(min(int(mode[1:]), 60000) / 1000)
            mode = "ok"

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
            result = _chat_completion_body(payload)
            if payload.get("stream") and mode != "json":
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                reply = result["choices"][0]["message"]["content"]
                try:
                    for index in range(0, len(reply), 3):
                        if mode == "drop" and index > len(reply) // 2:
                            return
                        delta = {"choices": [{"delta": {"content": reply[index:index+3]}}]}
                        self.wfile.write(("data: " + json.dumps(delta, ensure_ascii=False) + "\n\n").encode())
                        self.wfile.flush()
                        time.sleep(0.06)
                    self.wfile.write(b"data: [DONE]\n\n")
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    pass
            else:
                self._write_json(200, result)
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
