from __future__ import annotations

from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
DEPLOY = ROOT / "deploy"


def _read(path: Path) -> str:
    return path.read_text(encoding="utf-8")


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
    assert 'sudo systemctl enable --now "${SERVICES[@]}"' in setup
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
