"""Custom pytest runners must not retain storage paths loaded before isolation."""
import subprocess
import sys
from pathlib import Path


def test_preloaded_storage_aborts_before_fixtures(tmp_path):
    script = '''
import runpy, sys, types
from pathlib import Path
storage = types.ModuleType('videotranscriber.infrastructure.storage')
for name in ('DATA_DIR', 'DB_PATH', 'UPLOAD_DIR', 'EXPORT_DIR'):
    setattr(storage, name, Path(sys.argv[2]) / name)
sys.modules[storage.__name__] = storage
runpy.run_path(sys.argv[1])
'''
    result = subprocess.run([sys.executable, '-c', script,
                             str(Path(__file__).resolve().parents[1] / 'conftest.py'), str(tmp_path)],
                            capture_output=True, text=True)
    assert result.returncode != 0
    assert '存储模块在测试隔离前已加载' in result.stderr
    assert not list(tmp_path.iterdir())
