# Checks add_friend.py against a stand-in for DeepTutor's API (no container, no network):
#   python3 deploy/deeptutor/test_add_friend.py
# Covers what would go wrong silently: the friend's MCP is saved as the friend (not the admin),
# nothing secret is printed, a second run resets the password instead of failing, and an
# OAuth-only model list stops before any account is made.
import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))


def stand_in(llm_profiles):
    state = {"users": {"owner": {"id": "u-owner", "password": "owner-pass", "role": "admin"}},
             "sessions": {}, "grants": {}, "mcp": {}, "resets": 0}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def reply(self, status, body=None, cookie=None):
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            if cookie:
                self.send_header("Set-Cookie", f"dt_token={cookie}; HttpOnly; Path=/")
            self.end_headers()
            self.wfile.write(json.dumps(body if body is not None else {}).encode())

        def who(self):
            return state["sessions"].get(self.headers.get("Authorization", "").removeprefix("Bearer "))

        def handle_any(self):
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length)) if length else None
            path, user = self.path, self.who()
            admin = user is not None and state["users"][user]["role"] == "admin"
            if path == "/api/auth/login":
                account = state["users"].get(body["username"])
                if not account or account["password"] != body["password"]:
                    return self.reply(401, {"detail": "bad credentials"})
                token = f"jwt-{body['username']}-{len(state['sessions'])}"
                state["sessions"][token] = body["username"]
                return self.reply(200, {"ok": True}, cookie=token)
            if path == "/api/multi-user/admin/resources":
                return self.reply(200, {"models": {"llm": llm_profiles}}) if admin else self.reply(403)
            if path == "/api/auth/users" and self.command == "POST":
                if not admin:
                    return self.reply(403)
                if body["username"] in state["users"]:
                    return self.reply(409, {"detail": "Username already taken"})
                uid = f"u-{len(state['users'])}"
                state["users"][body["username"]] = {"id": uid, "password": body["password"], "role": "user"}
                return self.reply(201, {"ok": True, "user_id": uid})
            if path == "/api/auth/users":
                return self.reply(200, [{"id": v["id"], "username": k, "role": v["role"]} for k, v in state["users"].items()])
            if path.startswith("/api/multi-user/learners/") and path.endswith("/credentials/reset"):
                uid = path.split("/")[4]
                for account in state["users"].values():
                    if account["id"] == uid:
                        account["password"] = body["new_password"]
                state["resets"] += 1
                return self.reply(200, {"ok": True})
            if path.startswith("/api/multi-user/users/") and path.endswith("/grants"):
                uid = path.split("/")[4]
                if self.command == "PUT":
                    state["grants"][uid] = body["grant"]
                return self.reply(200, {"grant": state["grants"].get(uid, {"models": {"llm": []}, "skills": ["kept"]})})
            if path.endswith("/test"):
                return self.reply(200, {"ok": True, "tools": [{"name": "list_videos"}], "error": ""})
            if path.startswith("/api/space/mcp/servers/"):
                state["mcp"][user] = body
                return self.reply(200, {"ok": True})
            return self.reply(404, {"detail": "not found"})

        do_GET = do_POST = do_PUT = handle_any

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, state


def run(server, job):
    env = dict(os.environ, DT_API=f"http://127.0.0.1:{server.server_port}")
    done = subprocess.run([sys.executable, os.path.join(HERE, "add_friend.py")], input=json.dumps(job),
                          capture_output=True, text=True, env=env)
    return done.returncode, done.stdout + done.stderr


JOB = {"admin_user": "owner", "admin_password": "owner-pass", "friend_user": "amy@example.com",
       "friend_password": "first-password", "mcp_url": "https://verbatim.example/mcp", "mcp_token": "vb_mcp_SECRET"}
PROFILES = [{"profile_id": "p1", "name": "API", "models": [{"model_id": "m1"}, {"model_id": "m2"}]}]

server, state = stand_in(PROFILES)
code, out = run(server, JOB)
assert code == 0, out
assert json.loads(out.strip().splitlines()[-1]) == {"ok": True, "new_account": True, "models": 2, "tools": 1}
assert "vb_mcp_SECRET" not in out and "first-password" not in out and "owner-pass" not in out
assert list(state["mcp"]) == ["amy@example.com"], "the MCP server must be saved as the friend"
saved = state["mcp"]["amy@example.com"]["config"]
assert saved["headers"] == {"Authorization": "Bearer vb_mcp_SECRET"} and saved["url"] == JOB["mcp_url"]
grant = state["grants"]["u-1"]
assert grant["models"] == {"llm": [{"profile_id": "p1", "model_ids": ["m1", "m2"]}]} and grant["skills"] == ["kept"]

code, out = run(server, dict(JOB, friend_password="second-password", mcp_token="vb_mcp_NEW"))
assert code == 0 and json.loads(out.strip().splitlines()[-1])["new_account"] is False, out
assert state["resets"] == 1 and state["users"]["amy@example.com"]["password"] == "second-password"
assert state["mcp"]["amy@example.com"]["config"]["headers"]["Authorization"] == "Bearer vb_mcp_NEW"

code, out = run(server, dict(JOB, friend_user="owner"))
assert code == 1 and "管理员" in out and state["users"]["owner"]["password"] == "owner-pass", out

code, out = run(server, dict(JOB, admin_password="wrong"))
assert code == 1 and "登录失败" in out and "wrong" not in out, out
server.shutdown()

server, state = stand_in([])
code, out = run(server, JOB)
assert code == 1 and "没有可以分给朋友的模型" in out and "amy@example.com" not in state["users"], out
server.shutdown()
print("add_friend ok")
