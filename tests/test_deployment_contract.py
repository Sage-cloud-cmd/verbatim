from __future__ import annotations

import logging
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

from videotranscriber.infrastructure import storage
from videotranscriber.services import authentication as auth
from videotranscriber.web import application as app_module


ROOT = Path(__file__).resolve().parents[1]
DEPLOY = ROOT / "deploy"

#: setup.sh 认可的强密码长这样,用于「只想考邮箱那一条」的用例。
STRONG_PASSWORD = "a-long-unique-passphrase"

#: 扫描仓库时不必进入的目录(体积大、且不会放配置模板)。
#: `.claude` 装的是 git 自己就排除掉的工具目录(worktrees 里是整份旧检出)。
#: 不排掉它,这里扫到的就不再是「本仓库的配置模板」,而是历史快照里的副本——
#: 旧检出里 `.env.example` 的样例邮箱还是修复前的值,于是「两份模板样例值必须一致」
#: 这条会因为一个几周前的临时工作区而变红,而当前仓库其实完全合规。
SKIP_DIRS = {
    ".git", ".venv", "venv", "node_modules", "data", "dist", "archive",
    "artifacts", "__pycache__", ".pytest_cache", ".mypy_cache", ".claude",
}


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def _env_values(text: str) -> dict[str, str]:
    """按 KEY=VALUE 解析配置模板,规则与 setup.sh 里那段一致。"""
    values: dict[str, str] = {}
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def _env_templates() -> list[Path]:
    """仓库里所有配置模板(`*.example`)。

    这里用**扫描**而不是写死清单:以后再加一份模板,下面
    `test_installer_refuses_the_sample_admin_email_of_every_env_template`
    会自动把它算进来,不需要有人记得回来补测试。这次修的漏洞正是「两份模板、
    拦截只认得出其中一份」,所以这份清单绝不能是手写的。
    """
    found: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for name in filenames:
            if name.endswith(".example"):
                found.append(Path(dirpath) / name)
    return sorted(found)


def _guard_source() -> str:
    """抠出 setup.sh 里那段做安全校验的 python heredoc,以便**真的执行它**。

    只做字符串断言(`assert '...' in setup`)证明得了「代码长这样」,证明不了
    「它真的会拒绝」——把条件改成恒假,字符串断言照样全绿。所以这里把真家伙
    抽出来跑,断言的是退出码,不是源码文本。
    """
    setup = _read(DEPLOY / "setup.sh")
    match = re.search(r"\.venv/bin/python - \.env <<'PY'\n(.*?)\nPY\n", setup, re.S)
    assert match is not None, "deploy/setup.sh 里找不到 .env 安全校验块,拦截可能已被整段删除"
    return match.group(1)


def _run_guard(tmp_path: Path, env_text: str) -> subprocess.CompletedProcess[str]:
    """拿一份临时 .env 跑一遍安装脚本的拦截逻辑。

    只在 pytest 的临时目录里造文件,绝不碰仓库的 .env 或 data/。
    """
    guard = tmp_path / "guard.py"
    guard.write_text(_guard_source(), encoding="utf-8")
    env_file = tmp_path / "dotenv"
    env_file.write_text(env_text, encoding="utf-8")
    return subprocess.run(
        [sys.executable, str(guard), str(env_file)],
        capture_output=True, text=True,
    )


def _guard_verdict(tmp_path: Path, email: str, password: str = STRONG_PASSWORD) -> int:
    env_text = (
        f"VIDEO_TRANSCRIBER_ADMIN_EMAIL={email}\n"
        f"VIDEO_TRANSCRIBER_ADMIN_PASSWORD={password}\n"
    )
    return _run_guard(tmp_path, env_text).returncode


def test_both_units_protect_the_home_directory_not_just_the_system() -> None:
    """ProtectSystem=strict 不覆盖 /home —— 只写它等于没保护应用自己的代码。

    systemd.exec(5) 明确说 strict 不管 /home、/root、/run/user。本项目装在
    /home/<user>/video-transcriber 下，2026-09-13 的对抗审查在真实 worker 的挂载
    命名空间里实测：/etc 已只读，而项目代码目录仍可写——也就是解析陌生人上传媒体
    的那个进程能改自己的代码。两者必须同时在。
    """
    for unit in ("video-transcriber.service", "video-transcriber-worker.service"):
        text = _read(DEPLOY / unit)
        assert "ProtectSystem=strict" in text, f"{unit} 缺 ProtectSystem=strict"
        assert "ProtectHome=" in text, f"{unit} 只有 ProtectSystem 不够，/home 仍可写"


def test_every_deploy_script_parses() -> None:
    """部署脚本坏掉是静默的：整套 pytest 都不碰它们。

    2026-09-13 一次误操作在 ship.sh 里留下了 git 冲突标记，954 条测试照样全绿，
    直到手工 `bash -n` 才发现。这条用 bash 自己的解析器兜住这一类。
    """
    import subprocess
    broken = []
    for script in sorted(DEPLOY.glob("*.sh")):
        result = subprocess.run(["bash", "-n", str(script)], capture_output=True, text=True)
        if result.returncode != 0:
            broken.append(f"{script.name}: {result.stderr.strip().splitlines()[-1] if result.stderr.strip() else '解析失败'}")
    assert not broken, "部署脚本语法错误：\n" + "\n".join(broken)


def test_production_has_separate_web_and_worker_units_with_shared_env() -> None:
    web = _read(DEPLOY / "video-transcriber.service")
    worker = _read(DEPLOY / "video-transcriber-worker.service")
    assert "EnvironmentFile=@PROJECT_DIR@/.env" in web
    assert "EnvironmentFile=@PROJECT_DIR@/.env" in worker
    assert "uvicorn videotranscriber.web.application:app" in web
    assert "python -m videotranscriber.jobs.transcription_worker" in worker
    assert "video-transcriber-worker.service" in web
    assert "Restart=on-failure" in web
    assert "Restart=on-failure" in worker


def test_setup_installs_enables_and_starts_both_services() -> None:
    setup = _read(DEPLOY / "setup.sh")
    assert "video-transcriber-worker.service video-transcriber.service" in setup
    # enable 让它开机自启，restart 让**已经在跑的**服务真正换到新代码。
    # 原来只有 `enable --now`：它对 active 的服务什么都不做，于是重装单元后
    # 会出现「单元已指向新路径、进程仍在跑旧代码」，而旧入口文件此时已被
    # git 删除——服务表面正常，一重启就起不来。2026-09-13 踩过。
    assert 'sudo systemctl enable "${SERVICES[@]}"' in setup
    assert 'sudo systemctl restart "${SERVICES[@]}"' in setup
    assert "@APP_USER@" in _read(DEPLOY / "video-transcriber.service")
    assert "@PROJECT_DIR@" in _read(DEPLOY / "video-transcriber-worker.service")


def test_worker_count_variable_is_consistent_across_production_contract() -> None:
    files = [
        ROOT / "videotranscriber/jobs/transcription_worker.py",
        ROOT / "videotranscriber/web/application.py",
        ROOT / ".env.example",
        DEPLOY / "env.example",
        DEPLOY / "setup.sh",
        DEPLOY / "DEPLOY.md",
    ]
    combined = "\n".join(_read(path) for path in files)
    assert "TRANSCRIBE_WORKERS" in combined
    assert "MEDIA_WORKERS" not in combined


def test_operations_documentation_covers_both_services_and_health_gate() -> None:
    manual = _read(DEPLOY / "DEPLOY.md")
    assert "systemctl status video-transcriber video-transcriber-worker" in manual
    assert "journalctl -u video-transcriber -u video-transcriber-worker -f" in manual
    assert "worker.ok: true" in manual
    assert "综合 `ok: true`" in manual


def test_setup_still_refuses_to_start_with_the_sample_admin_account(tmp_path: Path) -> None:
    """安装脚本对「样例站长账号」的拦截必须一直在。

    应用启动侧现在允许一种降级:库里已经有可用站长账号时,`VIDEO_TRANSCRIBER_ADMIN_EMAIL`
    不合法只警告、不拦启动(否则一个正常服务中的老实例会因为一个它没用到的变量重启不
    起来)。那条降级的前提是「库里已经有人」,它管不到**首次部署**——首次部署带着
    `you@example.com` / `CHANGE_ME_...` 起来,会建出一个谁都猜得到的管理员账号。
    这一层拦截在 deploy/setup.sh,和启动侧的判断是两道独立的闸门,必须共存。
    """
    assert _guard_verdict(tmp_path, "you@example.com", "CHANGE_ME_TO_A_STRONG_UNIQUE_PASSWORD") == 2
    assert _guard_verdict(tmp_path, "you@example.com") == 2          # 只有邮箱是样例值也要拦
    assert _guard_verdict(tmp_path, "") == 2                          # 没填 = 会回退到默认账号
    assert _guard_verdict(tmp_path, "owner@real-domain.com", "short") == 2
    assert _guard_verdict(tmp_path, "owner@real-domain.com", "") == 2
    assert "raise SystemExit(2)" in _read(DEPLOY / "setup.sh")
    # 样例值必须仍然是样例值:env.example 里放真实可用的默认账号等于把闸门拆了。
    example = _read(DEPLOY / "env.example")
    assert "VIDEO_TRANSCRIBER_ADMIN_EMAIL=you@example.com" in example
    assert "VIDEO_TRANSCRIBER_ADMIN_PASSWORD=CHANGE_ME_TO_A_STRONG_UNIQUE_PASSWORD" in example


def test_setup_lets_a_properly_configured_admin_account_through(tmp_path: Path) -> None:
    """反向用例:真实邮箱 + 强密码必须放行。

    没有这一条,上面所有「必须拦住」的断言都可以靠「把条件改成恒真、见谁拦谁」通过,
    测试就退化成了摆设。这条把闸门钉死在「只拦样例值」而不是「谁都拦」。
    """
    assert _guard_verdict(tmp_path, "owner@real-domain.com") == 0
    assert _guard_verdict(tmp_path, "站长@真实域名.中国") == 0
    # example 只在保留域名整体出现时才算样例值,不能拿它去模糊匹配真实域名。
    assert _guard_verdict(tmp_path, "owner@example-company.com") == 0
    assert _guard_verdict(tmp_path, "owner@myexample.com") == 0
    assert _guard_verdict(tmp_path, "example.com@real-domain.com") == 0


def test_installer_refuses_the_sample_admin_email_of_every_env_template(tmp_path: Path) -> None:
    """仓库里**每一份**配置模板的样例站长邮箱都必须被拦住。

    这正是本次修的漏洞:曾经有两份模板(deploy/env.example 用 you@example.com、
    根目录 .env.example 用 admin@example.com),而拦截只写死认得出前者。从根模板
    复制配置的人忘了改邮箱,样例账号就直接上线了。

    这条断言遍历扫描到的所有模板,所以以后再加一份模板会自动纳入,不会重蹈覆辙。
    """
    templates = _env_templates()
    with_admin = {
        path: _env_values(_read(path))["VIDEO_TRANSCRIBER_ADMIN_EMAIL"]
        for path in templates
        if "VIDEO_TRANSCRIBER_ADMIN_EMAIL" in _env_values(_read(path))
    }
    # 扫不到模板 = 扫描逻辑坏了,这条测试会静默变成空跑,必须当成失败。
    assert len(with_admin) >= 2, f"配置模板扫描结果异常:{templates}"
    for path, email in with_admin.items():
        assert _guard_verdict(tmp_path, email) == 2, (
            f"{path.relative_to(ROOT)} 的样例站长邮箱 {email!r} 没有被 setup.sh 拦住"
        )


def test_env_templates_agree_on_one_single_sample_admin_email() -> None:
    """两份模板的样例邮箱必须是同一个值。

    值不统一,人就会以为「改的是这一份」而漏掉另一份;拦截也更容易只覆盖其中一个。
    """
    samples = {
        _env_values(_read(path))["VIDEO_TRANSCRIBER_ADMIN_EMAIL"]
        for path in _env_templates()
        if "VIDEO_TRANSCRIBER_ADMIN_EMAIL" in _env_values(_read(path))
    }
    assert samples == {"you@example.com"}, f"模板之间的样例站长邮箱不一致:{samples}"


@pytest.mark.parametrize(
    "email",
    [
        "you@example.com",        # deploy/env.example 的历史样例值
        "admin@example.com",      # 根 .env.example 的历史样例值(本次漏洞的源头)
        "admin@example.net",
        "admin@example.org",
        "admin@mail.example.com",  # 保留域名的子域同样注册不到
        "admin@EXAMPLE.COM",       # 大小写不该成为绕过手段
        "admin@example.com.",      # 末尾的根点号同理
        "admin@my-app.example",
        "admin@my-app.test",
        "admin@my-app.invalid",
        "admin@my-app.localhost",
    ],
)
def test_installer_refuses_every_reserved_documentation_domain(tmp_path: Path, email: str) -> None:
    """RFC 2606 / RFC 6761 保留域名下的邮箱一律拒绝。

    这些域名被永久留给文档和测试,注册局不会把它们发给任何人,所以「邮箱落在这些
    域名下」等价于「模板占位值没改」,拦掉不存在误伤真实用户的可能。按域名判断而不是
    枚举具体字符串,是为了让将来新增的样例值也落进同一张网。
    """
    assert _guard_verdict(tmp_path, email) == 2


def test_sample_account_gate_and_startup_email_check_cover_different_things(tmp_path: Path) -> None:
    """两道闸门的职责边界:一道管「是不是没改」,一道管「能不能登进去」。

    * deploy/setup.sh(本文件测的这道):只认**保留域名**。you@example.com 语法完全
      合法、建得出号也登得进去,正因为合法才危险——所有人都猜得到。它在首次部署前拦。
    * videotranscriber/domain/email.py 的 normalize_email(启动时):只认**语法**。
      admin@localhost 域名无点号,建得出账号却永远登不进去,由它拦。

    所以 admin@localhost 在 setup.sh 这一关是放行的——不是漏网,是不重复实现。
    """
    assert _guard_verdict(tmp_path, "admin@localhost") == 0

    from videotranscriber.domain.email import normalize_email

    with pytest.raises(ValueError):
        normalize_email("admin@localhost")
    # 反过来,样例邮箱在启动侧是合法的,证明它确实拦不住这一类,setup.sh 那道不可省。
    assert normalize_email("you@example.com") == "you@example.com"


def test_sample_account_gate_is_not_fooled_by_quoted_values(tmp_path: Path) -> None:
    """带引号的样例值同样要拦。

    systemd 读 EnvironmentFile 时会剥掉成对引号,服务真正拿到的是 you@example.com。
    校验若按原始字符串比对,一对引号就能让整道闸门失效。
    """
    assert _guard_verdict(tmp_path, '"you@example.com"') == 2
    assert _guard_verdict(tmp_path, "'admin@example.com'") == 2
    assert _run_guard(
        tmp_path,
        'VIDEO_TRANSCRIBER_ADMIN_EMAIL="owner@real-domain.com"\n'
        'VIDEO_TRANSCRIBER_ADMIN_PASSWORD="a-long-unique-passphrase"\n',
    ).returncode == 0


_EMAIL_LIKE = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")


def _reset_users() -> None:
    storage.init_db()
    with storage.connect() as conn:
        conn.execute("DELETE FROM sessions")
        conn.execute("DELETE FROM tasks")
        conn.execute("DELETE FROM users")


def test_admin_bootstrap_prompts_never_suggest_an_email_setup_sh_would_reject(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    """站长账号引导失败时,应用侧吐出的两条提示(降级警告 / 拒绝启动异常)里,
    但凡写死了一个具体的示例邮箱,这个邮箱都不能被本文件测的 deploy/setup.sh
    样例拦截规则拒绝。

    这正是本次修的事故:``web/application.py`` 的降级警告曾经写死
    ``...=you@example.com`` 建议用户填进 .env,而 ``example.com`` 恰好是
    setup.sh 的保留域名拦截规则要挡的对象。用户照着自己产品的提示配置,
    下一次部署会被自己的产品文档反过来拦停,且毫无线索——两条文案不是同一次
    改动写的,各自看都对,合在一起就是死锁。``domain/email.py`` 的
    ``INVALID_EMAIL_HINT`` 会被拒绝启动异常原样拼进去,同样在检查范围内。

    不重新讲一遍拦截规则(那会和 setup.sh 漂移),而是让 ``_bootstrap_admin``
    的两条分支真的跑一遍、产出真实文案,再让文案里出现的每一个邮箱过一遍
    setup.sh 的真实拦截逻辑(复用上面的 ``_guard_verdict``)。
    """
    bad_email = "admin@localhost"
    password = "deployment-contract-pass-123"

    # 分支一:库里已有可用站长 → 降级成警告,文案里可能带示例邮箱。
    _reset_users()
    storage.ensure_admin("owner@real-domain.com", auth.hash_password(password))
    with caplog.at_level(logging.WARNING, logger="videotranscriber.web"):
        app_module._bootstrap_admin(bad_email, password, from_env=True)
    warning_text = caplog.text
    assert warning_text.strip(), "降级警告没有产出任何日志,下面的扫描等于没跑"

    # 分支二:全新库、没有可用站长 → 拒绝启动;异常文本嵌入了
    # domain/email.py 的 INVALID_EMAIL_HINT,同样要扫。
    _reset_users()
    with pytest.raises(RuntimeError) as raised:
        app_module._bootstrap_admin(bad_email, password, from_env=True)
    failure_text = str(raised.value)

    for label, text in (("降级警告", warning_text), ("拒绝启动异常", failure_text)):
        for candidate in _EMAIL_LIKE.findall(text):
            assert _guard_verdict(tmp_path, candidate) == 0, (
                f"{label} 文案里的示例邮箱 {candidate!r} 会被 deploy/setup.sh 的样例拦截"
                "规则拒绝:用户照着这条提示配置后,下次部署会被自己的产品文档反过来拦停"
            )
