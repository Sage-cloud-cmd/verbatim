from __future__ import annotations

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def _read(name: str) -> str:
    return (ROOT / name).read_text(encoding="utf-8")


def test_local_launcher_has_reproducible_config_and_check_mode() -> None:
    launcher = _read("start_local.sh")
    assert ".env.local" in launcher
    assert "START_LOCAL_CONFIG" in launcher
    assert "--check" in launcher
    assert "VIDEO_TRANSCRIBER_HOST" in launcher
    assert "VIDEO_TRANSCRIBER_PORT" in launcher
    assert (ROOT / ".env.local.example").is_file()


def test_local_launcher_discovers_common_media_tool_paths() -> None:
    launcher = _read("start_local.sh")
    assert "VIDEO_TRANSCRIBER_TOOL_PATHS" in launcher
    assert "/opt/homebrew/bin" in launcher
    assert "/usr/local/bin" in launcher
    assert 'command -v "$tool"' in launcher


def test_local_launcher_rejects_port_conflicts_without_killing_owner() -> None:
    launcher = _read("start_local.sh")
    assert "端口已被占用" in launcher
    assert "socket" in launcher
    assert "lsof" not in launcher
    assert "kill -9" not in launcher


def test_local_launcher_owns_worker_lifecycle() -> None:
    launcher = _read("start_local.sh")
    assert ".venv/bin/python -m videotranscriber.jobs.transcription_worker &" in launcher
    assert "videotranscriber.web.application:app" in launcher
    assert "worker_pid=$!" in launcher
    assert 'kill "$worker_pid"' in launcher
    assert 'wait "$worker_pid"' in launcher
    assert "trap cleanup EXIT INT TERM" in launcher


def test_default_whisper_backend_is_declared() -> None:
    requirements = _read("requirements.txt")
    assert "faster-whisper" in requirements


def test_local_config_is_ignored_but_example_is_kept() -> None:
    ignored = _read(".gitignore").splitlines()
    assert ".env.local" in ignored
    assert ".env.local.example" not in ignored
