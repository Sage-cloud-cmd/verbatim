#!/usr/bin/env python3
"""Connects Verbatim to the DeepTutor running next to it. Run once on the server as root; running
it again changes nothing that is already in place.

    sudo python3 /opt/verbatim/current/deploy/deeptutor/connect.py [--keep-site-password]

After it, Verbatim keeps a DeepTutor account for every person and signs them in with one-time
links (DeepTutor's own session handoff), so one account opens both. What it does:

1. DeepTutor: sign-in on; password sign-in only from this machine (`private_login_hosts`), so the
   public site cannot be signed in to with a password at all, only through Verbatim's links.
2. A DeepTutor admin account for Verbatim alone (`verbatim-service`, a random password nobody
   sees). On a DeepTutor nobody has registered on yet it becomes the first account; otherwise the
   script asks an existing admin to sign in once and makes it through them.
3. `/etc/verbatim/verbatim.env` gets the four `VERBATIM_DEEPTUTOR_*` lines; the API restarts.
4. nginx for the DeepTutor site: `/login` sends people to Verbatim, and the shared password in
   front of the whole site goes (`--keep-site-password` leaves it). The old file is kept beside it.

Nothing secret is printed. Settings it replaces are copied to `ROLLBACK` first.
"""

import getpass
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request

CONTAINER = os.environ.get("DEEPTUTOR_CONTAINER", "deeptutor")
LOCAL = os.environ.get("DEEPTUTOR_LOCAL", "http://127.0.0.1:3782")
PUBLIC = os.environ.get("DEEPTUTOR_PUBLIC", "https://deeptutor.0798520.xyz")
NGINX_SITE = os.environ.get("DEEPTUTOR_NGINX", "/etc/nginx/sites-available/deeptutor.0798520.xyz")
ENV_FILE = "/etc/verbatim/verbatim.env"
SERVICE_USER = "verbatim-service"
ROLLBACK = f"/opt/deeptutor/patches/rollback-connect-{time.strftime('%Y%m%d-%H%M%S')}"
MARK = "# verbatim-sso"


def fail(message):
    print(f"没有完成：{message}", file=sys.stderr)
    sys.exit(1)


def run(*command, **options):
    return subprocess.run(command, check=True, text=True, capture_output=True, **options)


def call(method, path, body=None, token=None):
    """One call to DeepTutor over loopback. Returns (status, json or None, Set-Cookie list)."""
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(LOCAL + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            text = response.read().decode()
            return response.status, (json.loads(text) if text else None), response.headers.get_all("Set-Cookie") or []
    except urllib.error.HTTPError as error:
        error.read()
        return error.code, None, []


def login(username, password):
    status, _, cookies = call("POST", "/api/auth/login", {"username": username, "password": password})
    if status != 200:
        return None
    for cookie in cookies:
        if cookie.startswith("dt_token="):
            return cookie.split(";", 1)[0].split("=", 1)[1]
    return None


def read_env():
    with open(ENV_FILE, encoding="utf-8") as file:
        lines = file.read().splitlines()
    values = {}
    for line in lines:
        match = re.match(r"^([A-Z_][A-Z0-9_]*)=(.*)$", line)
        if match:
            values[match.group(1)] = match.group(2).strip().strip("\"'")
    return lines, values


def write_env(updates):
    lines, _ = read_env()
    kept = [line for line in lines if not any(line.startswith(key + "=") for key in updates)]
    kept += [f"{key}={value}" for key, value in updates.items()]
    stat = os.stat(ENV_FILE)
    temp = ENV_FILE + ".tmp"
    with open(os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640), "w", encoding="utf-8") as file:
        file.write("\n".join(kept) + "\n")
    os.chown(temp, stat.st_uid, stat.st_gid)
    os.chmod(temp, stat.st_mode & 0o777)
    os.replace(temp, ENV_FILE)


def wait_for(what, check, seconds=180):
    deadline = time.time() + seconds
    while time.time() < deadline:
        if check():
            return
        time.sleep(3)
    fail(f"{what} 没有在 {seconds} 秒内恢复")


# --- 1. DeepTutor's own sign-in settings ---------------------------------------------------

PATCH_AUTH = r"""
import json, os
path = "/app/data/user/settings/auth.json"
settings = json.load(open(path))
before = json.dumps(settings, sort_keys=True)
settings["enabled"] = True
settings["cookie_secure"] = True
settings["token_expire_hours"] = max(int(settings.get("token_expire_hours") or 0), 720)
hosts = [str(h) for h in settings.get("private_login_hosts") or []]
if "127.0.0.1" not in hosts:
    hosts.append("127.0.0.1")
settings["private_login_hosts"] = hosts
if json.dumps(settings, sort_keys=True) == before:
    print("same")
else:
    temp = path + ".tmp"
    with open(temp, "w") as file:
        json.dump(settings, file, indent=2, ensure_ascii=False)
    os.chmod(temp, 0o600)
    os.replace(temp, path)
    print("changed")
"""


def deeptutor_healthy():
    try:
        state = run("docker", "inspect", CONTAINER, "--format", "{{.State.Health.Status}}").stdout.strip()
        return state == "healthy" and call("GET", "/api/auth/status")[0] == 200
    except subprocess.CalledProcessError:
        return False


def step_settings():
    os.makedirs(ROLLBACK, mode=0o700, exist_ok=True)
    run("docker", "cp", f"{CONTAINER}:/app/data/user/settings/auth.json", f"{ROLLBACK}/auth.json")
    result = run("docker", "exec", "-i", CONTAINER, "python", "-", input=PATCH_AUTH).stdout.strip()
    if result == "changed":
        print("1/4 DeepTutor：登录设置已更新，重启容器…")
        run("docker", "restart", CONTAINER)
        wait_for("DeepTutor", deeptutor_healthy)
    else:
        print("1/4 DeepTutor：登录设置已经是对的。")


# --- 2. Verbatim's own admin account in DeepTutor --------------------------------------------


def step_service_account():
    _, env = read_env()
    user = env.get("VERBATIM_DEEPTUTOR_ADMIN_USER", "")
    password = env.get("VERBATIM_DEEPTUTOR_ADMIN_PASSWORD", "")
    if user and password and login(user, password):
        print("2/4 Verbatim 在 DeepTutor 里的管理员账号已经可用。")
        return user, password

    password = secrets.token_urlsafe(32)
    status, answer, _ = call("GET", "/api/auth/is_first_user")
    if status != 200:
        fail("DeepTutor 没有回应")
    if answer.get("is_first_user"):
        status, made, _ = call("POST", "/api/auth/register", {"username": SERVICE_USER, "password": password})
        if status != 201 or not made.get("is_admin"):
            fail(f"在 DeepTutor 里创建 {SERVICE_USER} 失败（{status}）")
    else:
        print("DeepTutor 里已经有人注册过。请用其中一个管理员登录一次（只用于创建 Verbatim 的账号，不保存）：")
        admin = input("  管理员用户名：").strip()
        token = login(admin, getpass.getpass("  管理员密码："))
        if not token:
            fail("管理员用户名或密码不对")
        status, _, _ = call("POST", "/api/auth/users", {"username": SERVICE_USER, "password": password, "preset": "standard"}, token)
        if status == 409:
            fail(f"DeepTutor 里已经有 {SERVICE_USER}，但 {ENV_FILE} 里没有它的密码。先在 DeepTutor 的用户管理里删掉它再运行。")
        if status != 201:
            fail(f"创建 {SERVICE_USER} 失败（{status}）")
        status, _, _ = call("PUT", f"/api/auth/users/{SERVICE_USER}/role", {"role": "admin"}, token)
        if status != 200:
            fail(f"把 {SERVICE_USER} 设为管理员失败（{status}）")
    if not login(SERVICE_USER, password):
        fail(f"{SERVICE_USER} 建好了但登录不上")
    print(f"2/4 已在 DeepTutor 里建好 Verbatim 自己的管理员账号（{SERVICE_USER}）。")
    return SERVICE_USER, password


# --- 3. Verbatim's environment ----------------------------------------------------------------


def verbatim_healthy(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=5) as response:
            return response.status == 200
    except Exception:
        return False


def step_env(user, password):
    _, env = read_env()
    wanted = {
        "VERBATIM_DEEPTUTOR_URL": LOCAL,
        "VERBATIM_DEEPTUTOR_PUBLIC_ORIGIN": PUBLIC,
        "VERBATIM_DEEPTUTOR_ADMIN_USER": user,
        "VERBATIM_DEEPTUTOR_ADMIN_PASSWORD": password,
    }
    if all(env.get(key) == value for key, value in wanted.items()):
        print("3/4 Verbatim 的配置已经是对的。")
        return env
    shutil.copy2(ENV_FILE, f"{ROLLBACK}/verbatim.env")
    os.chmod(f"{ROLLBACK}/verbatim.env", 0o600)
    write_env(wanted)
    run("systemctl", "restart", "verbatim-api")
    port = env.get("VERBATIM_PORT", "5320")
    wait_for("Verbatim", lambda: verbatim_healthy(port), seconds=60)
    print("3/4 Verbatim 已连上 DeepTutor，API 已重启。")
    return env


# --- 4. nginx in front of DeepTutor -----------------------------------------------------------


def step_nginx(verbatim_origin, keep_password):
    with open(NGINX_SITE, encoding="utf-8") as file:
        original = file.read()
    text = original
    if MARK not in text:
        block = (
            f"    {MARK}: sign-in happens in Verbatim; DeepTutor's own page cannot sign anyone in from here.\n"
            f"    location = /login {{ return 302 {verbatim_origin}/sso/deeptutor?next=$arg_next; }}\n"
        )
        # Before the catch-all location of the HTTPS server (the one that proxies to DeepTutor).
        text, count = re.subn(r"(\n)(    location / \{\n        proxy_pass )", r"\1" + block.replace("\\", r"\\") + r"\2", text, count=1)
        if count != 1:
            fail(f"在 {NGINX_SITE} 里没找到转发到 DeepTutor 的 location / 块，nginx 没有改动")
    if not keep_password:
        text = re.sub(r"^[ \t]*auth_basic(_user_file)?[ \t][^\n]*\n", "", text, flags=re.M)
    if text == original:
        print("4/4 nginx 已经是对的。")
        return
    shutil.copy2(NGINX_SITE, f"{ROLLBACK}/nginx-site.conf")
    with open(NGINX_SITE, "w", encoding="utf-8") as file:
        file.write(text)
    try:
        run("nginx", "-t")
    except subprocess.CalledProcessError:
        shutil.copy2(f"{ROLLBACK}/nginx-site.conf", NGINX_SITE)
        fail("改完的 nginx 配置没有通过检查，已恢复原样")
    run("systemctl", "reload", "nginx")
    print("4/4 nginx：DeepTutor 的登录页会转到 Verbatim" + ("。" if keep_password else "；站点前面的公共密码已撤掉。"))


def main():
    if os.geteuid() != 0:
        fail("请用 sudo 运行")
    keep_password = "--keep-site-password" in sys.argv[1:]
    _, env = read_env()
    verbatim_origin = env.get("VERBATIM_PUBLIC_ORIGIN", "").rstrip("/")
    if not verbatim_origin.startswith("https://"):
        fail(f"{ENV_FILE} 里的 VERBATIM_PUBLIC_ORIGIN 不是 https 地址")
    step_settings()
    user, password = step_service_account()
    step_env(user, password)
    step_nginx(verbatim_origin, keep_password)
    print(f"\n好了。打开 {verbatim_origin} 登录后点「DeepTutor」，就会带着你的账号进去。")
    print(f"被替换的设置留在 {ROLLBACK}。")


if __name__ == "__main__":
    main()
