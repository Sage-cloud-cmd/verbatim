#!/usr/bin/env python3
"""补齐D批测试媒体和三种转录；基础账号仍由harness/seed.py准备。

用法：主仓库虚拟环境python d-seed.py --harness /tmp/vt-d-0908-review
只允许临时harness，不访问仓库真实data；不启动worker。
"""
import argparse
import importlib.util
import os
from pathlib import Path
import subprocess
import sys
import time

parser = argparse.ArgumentParser()
parser.add_argument("--harness", required=True)
args = parser.parse_args()
harness = Path(args.harness).resolve()
if not harness.is_relative_to(Path('/tmp').resolve()) or harness == Path('/tmp').resolve():
    parser.error('harness必须位于/tmp的独立子目录')
if not (harness / 'repo/videotranscriber').is_dir():
    parser.error('缺少隔离repo副本，请先按交接文档准备')
data = harness / 'data'
os.environ['VIDEO_TRANSCRIBER_DATA_DIR'] = str(data)
sys.path.insert(0, str(harness / 'repo'))
# 删除旧种子会清理其媒体文件；新一轮使用独立路径，避免旧任务回收删掉新媒体。
media = data / 'uploads' / f'd-video-{time.time_ns()}.mp4'
media.parent.mkdir(parents=True, exist_ok=True)
if not media.is_file():
    subprocess.run([
        'ffmpeg', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
        '-i', 'testsrc=size=320x180:rate=10', '-t', '720', '-c:v', 'libx264',
        '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', str(media),
    ], check=True)
# 复用原有600句/24句seed；它在probes内时的默认路径不正确，明确注入harness目录。
spec = importlib.util.spec_from_file_location('d_seed_j2', Path(__file__).with_name('seed_j2.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
module.MEDIA = media
module.main()

from videotranscriber.infrastructure import storage
user = storage.get_user_by_email('member-active-2@example.test')
if storage.get_task('j2-fold'):
    storage.delete_task('j2-fold')
storage.create_task({
    'id': 'j2-fold', 'owner_id': user['id'], 'title': '超长段自动展开验证',
    'source_type': 'upload', 'source': 'j2-video.mp4', 'media_path': str(media),
    'status': 'success', 'progress': 100, 'stage': '已完成', 'duration': 720,
    'language': 'zh', 'completed_at': storage.now_iso(),
    'segments': [
        {'start': i * 1.2, 'end': (i + 1) * 1.2, 'text': f'这是第{i + 1}句短内容。'}
        for i in range(120)
    ],
})
print('j2-fold：120句短句，覆盖超过20句的折叠段')
