"""A2 导图夹具。仅写 /tmp 隔离 harness；不读取真实 data 或环境配置。

独立运行：主仓库 .venv/bin/python 本文件 --harness /tmp/vt-a2-0908
也可在隔离 seed.py 已设置 VIDEO_TRANSCRIBER_DATA_DIR 后调用 main()。
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys


def main(harness: str | None = None) -> None:
    raw = harness or str(Path(os.environ.get('VIDEO_TRANSCRIBER_DATA_DIR', '/invalid')).parent)
    root = Path(raw).resolve()
    if not root.is_relative_to(Path('/tmp').resolve()) or not (root / 'repo/videotranscriber').is_dir():
        raise ValueError('seed_mindmap 只允许已有 /tmp 隔离 harness')
    data = root / 'data'
    os.environ['VIDEO_TRANSCRIBER_DATA_DIR'] = str(data)
    sys.path.insert(0, str(root / 'repo'))
    from videotranscriber.infrastructure import storage
    if Path(storage.DATA_DIR).resolve() != data.resolve():
        raise ValueError('storage 已加载其他数据目录，拒绝写入')
    owner = storage.get_user_by_email('member-active-2@example.test')
    if not owner:
        raise ValueError('请先运行隔离 seed.py 创建合成账号')
    media = root / 'a2-mindmap.mp4'
    media.parent.mkdir(parents=True, exist_ok=True)
    if not media.exists():
        subprocess.run(['ffmpeg', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
                        'color=c=gray:s=320x180:r=1', '-t', '720', '-c:v', 'libx264',
                        '-pix_fmt', 'yuv420p', str(media)], check=True)
    # Production upload names start with a dash-free task id; the orphan sweep
    # splits at '-' to identify temporary fragments. Match that contract here.
    for task_id, trunks, branches in [('seedmmrich', 4, 3), ('seedmmbig', 12, 8), ('seedmmempty', 0, 0)]:
        if storage.get_task(task_id):
            storage.delete_task(task_id)
        task_media = data / 'uploads' / f'{task_id}.mp4'
        task_media.parent.mkdir(exist_ok=True)
        shutil.copy2(media, task_media)
        notes = '# 系统学习导图\n\n' if trunks else ''
        for t in range(trunks):
            notes += f'## 主题 {t + 1}\n围绕目标、证据与约束理解系统。[{t:02d}:00]\n'
            for b in range(branches):
                notes += f'### 分支 {t + 1}-{b + 1}\n- 对比方法与适用条件，记录可以验证的结论。[{t:02d}:{(b + 1)*5:02d}]\n'
        segments = [{'start': i * 1.2, 'end': (i + 1)*1.2,
                     'text': f'第{i + 1}段，先确认目标，再分析约束与证据，比较方案并验证结论。'} for i in range(600)]
        storage.create_task({'id': task_id, 'owner_id': owner['id'], 'title': task_id,
                             'source_type': 'upload', 'source': 'a2-mindmap.mp4', 'media_path': str(task_media),
                             'status': 'success', 'progress': 100, 'stage': '已完成', 'duration': 720,
                             'language': 'zh', 'completed_at': storage.now_iso(), 'segments': segments,
                             'summary_md': notes, 'chapters': [{'title': '内容概览', 'start': 0, 'end': 720, 'summary': '目标与证据'}]})
    print('A2 mindmap: rich / big / empty ready (isolated)')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--harness', required=True)
    main(parser.parse_args().harness)
