# Runs INSIDE the DeepTutor container, fed by add-friend.sh:
#   printf '%s' "$JSON" | docker exec -i deeptutor python -c "$(cat add_friend.py)"
# stdin is one JSON object: admin_user, admin_password, friend_user, friend_password,
# mcp_url, mcp_token. It makes (or resets) the friend's ordinary DeepTutor account, lends it the
# admin's assignable LLM models, then signs in as the friend and points their own 「MCP 服务」 at
# their Verbatim library. DeepTutor has no "configure another user's MCP" API: a server belongs to
# whoever is signed in. Nothing secret is printed; stdout ends with one JSON summary line.
import json
import os
import sys
import urllib.error
import urllib.request

# The backend inside the container; test_add_friend.py points it at a stand-in.
API = os.environ.get("DT_API", "http://127.0.0.1:8001")
SERVER_NAME = "Verbatim"


class Failed(Exception):
    pass


def call(method, path, body=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(API + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            text = response.read().decode()
            return response.status, (json.loads(text) if text else None), response.headers
    except urllib.error.HTTPError as error:
        text = error.read().decode()
        try:
            detail = json.loads(text).get("detail")
        except Exception:
            detail = None
        # Only DeepTutor's own short reason; never the request, which may hold a password.
        return error.code, {"detail": detail if isinstance(detail, str) else None}, error.headers


def login(username, password, who):
    status, _, headers = call("POST", "/api/auth/login", {"username": username, "password": password})
    if status != 200:
        raise Failed(f"{who}登录失败（{status}）：用户名或密码不对")
    for cookie in headers.get_all("Set-Cookie") or []:
        if cookie.startswith("dt_token="):
            return cookie.split(";", 1)[0].split("=", 1)[1]
    raise Failed(f"{who}登录后没有拿到会话")


def main():
    job = json.load(sys.stdin)
    admin = login(job["admin_user"], job["admin_password"], "管理员")

    status, resources, _ = call("GET", "/api/multi-user/admin/resources", token=admin)
    if status != 200:
        raise Failed(f"这个账号不是管理员（{status}）")
    llm = [
        {"profile_id": profile["profile_id"], "model_ids": [m["model_id"] for m in profile["models"]]}
        for profile in (resources.get("models") or {}).get("llm") or []
        if profile.get("profile_id") and profile.get("models")
    ]
    if not llm:
        raise Failed(
            "DeepTutor 里没有可以分给朋友的模型：登录绑定的模型（如 Codex 账号）只能本人用。"
            "先在 DeepTutor 的「设置 → 模型」里加一个用 API Key 的模型，再重跑。"
        )

    friend = job["friend_user"]
    status, created, _ = call(
        "POST",
        "/api/auth/users",
        {"username": friend, "password": job["friend_password"], "preset": "standard"},
        token=admin,
    )
    if status == 201:
        user_id, is_new = created["user_id"], True
    elif status == 409:
        # Run again for someone who already has an account: a new password, same data.
        _, listing, _ = call("GET", "/api/auth/users", token=admin)
        users = listing.get("users") if isinstance(listing, dict) else listing
        match = next((u for u in users or [] if u.get("username") == friend), None)
        if not match or match.get("role") == "admin":
            raise Failed("这个用户名是管理员账号，不能当作朋友来配置")
        user_id, is_new = match["id"], False
        status, reply, _ = call(
            "POST",
            f"/api/multi-user/learners/{user_id}/credentials/reset",
            {"new_password": job["friend_password"]},
            token=admin,
        )
        if status != 200:
            raise Failed(f"重设密码失败（{status}）：{reply.get('detail')}")
    else:
        raise Failed(f"创建 DeepTutor 账号失败（{status}）：{created.get('detail')}")

    _, current, _ = call("GET", f"/api/multi-user/users/{user_id}/grants", token=admin)
    grant = (current or {}).get("grant") or {}
    grant["models"] = {"llm": llm}
    status, reply, _ = call("PUT", f"/api/multi-user/users/{user_id}/grants", {"grant": grant}, token=admin)
    if status != 200:
        raise Failed(f"分配模型失败（{status}）：{reply.get('detail')}")

    session = login(friend, job["friend_password"], "朋友的账号")
    server = {
        "config": {
            "type": "streamableHttp",
            "url": job["mcp_url"],
            "headers": {"Authorization": "Bearer " + job["mcp_token"]},
            "tool_timeout": 120,
        },
        "secrets": {},
    }
    status, probe, _ = call("POST", f"/api/space/mcp/servers/{SERVER_NAME}/test", server, token=session)
    tools = len((probe or {}).get("tools") or []) if status == 200 and (probe or {}).get("ok") else 0
    if tools == 0:
        raise Failed(f"DeepTutor 连不上这位朋友的 Verbatim（{status}）：{(probe or {}).get('detail') or (probe or {}).get('error')}")
    status, reply, _ = call("PUT", f"/api/space/mcp/servers/{SERVER_NAME}", server, token=session)
    if status not in (200, 201):
        raise Failed(f"保存 MCP 配置失败（{status}）：{reply.get('detail')}")

    print(json.dumps({"ok": True, "new_account": is_new, "models": sum(len(p["model_ids"]) for p in llm), "tools": tools}))


try:
    main()
except Failed as failure:
    print(json.dumps({"ok": False, "reason": str(failure)}, ensure_ascii=False))
    sys.exit(1)
