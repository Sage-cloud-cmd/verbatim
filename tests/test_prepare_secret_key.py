import stat
from pathlib import Path
import importlib.util

import pytest
from cryptography.fernet import Fernet

spec=importlib.util.spec_from_file_location('prepare_key',Path(__file__).resolve().parents[1]/'scripts/prepare_secret_key.py')
prepare_key=importlib.util.module_from_spec(spec)
spec.loader.exec_module(prepare_key)


def test_key_created_private_and_never_overwritten(tmp_path):
    target=tmp_path/'config'/'secret.key'
    assert prepare_key.prepare(target) is True
    first=target.read_bytes()
    Fernet(first)
    assert stat.S_IMODE(target.stat().st_mode)==0o600
    assert stat.S_IMODE(target.parent.stat().st_mode)==0o700
    assert prepare_key.prepare(target) is False
    assert target.read_bytes()==first


def test_config_path_honors_service_home_and_environmentfile(tmp_path,monkeypatch):
    monkeypatch.setenv('HOME',str(tmp_path/'service-home'))
    monkeypatch.delenv('VT_SECRET_KEY_FILE',raising=False)
    assert prepare_key.configured_path()==tmp_path/'service-home/.config/video-transcriber/secret.key'
    monkeypatch.setenv('VT_SECRET_KEY_FILE',str(tmp_path/'override/key'))
    assert prepare_key.configured_path()==tmp_path/'override/key'
    env=tmp_path/'test-config'
    env.write_text('UNRELATED=do-not-execute\nVT_SECRET_KEY_FILE="~/own/key"\n')
    assert prepare_key.configured_path(env)==tmp_path/'service-home/own/key'


def test_existing_symlink_not_replaced(tmp_path):
    actual=tmp_path/'actual'
    actual.write_bytes(b'unchanged')
    link=tmp_path/'link'
    link.symlink_to(actual)
    with pytest.raises(ValueError): prepare_key.prepare(link)
    assert actual.read_bytes()==b'unchanged' and link.is_symlink()
