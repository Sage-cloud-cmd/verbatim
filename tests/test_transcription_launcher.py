"""Exercise launcher ASR defaults without models, credentials, or live services."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
from types import SimpleNamespace as NS

import pytest

from videotranscriber.services import transcription as pipeline


@pytest.mark.parametrize('language', ['en', 'auto'])
@pytest.mark.parametrize('hint', [None, '', 'MCP, OAuth, TypeScript.'])
def test_launcher_does_not_impose_mandarin_and_preserves_custom_hints(tmp_path, monkeypatch, language, hint):
    launcher = tmp_path / 'start_local.sh'
    shutil.copyfile(Path(__file__).resolve().parents[1] / 'start_local.sh', launcher)
    binary_dir = tmp_path / '.venv' / 'bin'
    binary_dir.mkdir(parents=True)
    python = binary_dir / 'python'
    python.write_text(
        f'#!{sys.executable}\n'
        'import json, os\n'
        'print(json.dumps({key: os.environ[key] for key in '
        '["WHISPER_INITIAL_PROMPT", "WHISPER_WORD_TIMESTAMPS"]}))\n',
    )
    python.chmod(0o755)
    for name in ['ffmpeg', 'ffprobe']:
        tool = binary_dir / name
        tool.write_text('#!/bin/sh\nexit 0\n')
        tool.chmod(0o755)
    env = {
        'PATH': os.defpath, 'VIDEO_TRANSCRIBER_TOOL_PATHS': str(binary_dir),
        'START_LOCAL_CONFIG': str(tmp_path / 'absent-config'),
    }
    if hint is not None:
        env['WHISPER_INITIAL_PROMPT'] = hint
    result = subprocess.run(['bash', str(launcher), '--check'], env=env,
                            capture_output=True, text=True, check=True)
    config = json.loads(result.stdout.splitlines()[0])
    for key, value in config.items():
        monkeypatch.setenv(key, value)
    seen = {}
    def transcribe(*args, **kwargs):
        seen.update(kwargs)
        return iter([]), NS(language='en')
    monkeypatch.setattr(pipeline, '_load_whisper_model', lambda: ('faster-whisper', NS(transcribe=transcribe)))
    pipeline._transcribe_whisper(Path('fake.wav'), language)
    assert seen['hotwords'] == (hint or None)
    assert seen['condition_on_previous_text'] is False
    assert 'initial_prompt' not in seen
    assert seen['language'] == ('en' if language == 'en' else None)
    # Removing the language hint must not remove the launcher's word alignment.
    assert seen['word_timestamps'] is True
