"""Prepare the pinned, punctuated SenseVoice model; never run during transcription.

SenseVoice-Small by FunAudioLLM; distributed through k2-fsa/sherpa-onnx.
Only the int8 model, tokens, and Silero VAD are retained locally.
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
import tarfile
import tempfile
from urllib.request import urlopen


MODEL_RELEASE = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17"
RELEASE_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models"


def download(url: str, destination: Path) -> None:
    with urlopen(url, timeout=120) as response, destination.open("wb") as output:
        shutil.copyfileobj(response, output)
    if not destination.stat().st_size:
        raise RuntimeError(f"下载文件为空: {destination.name}")


def prepare(directory: Path) -> None:
    directory = directory.expanduser().resolve()
    directory.mkdir(parents=True, exist_ok=True)
    required = ("model.int8.onnx", "tokens.txt", "silero_vad.onnx")
    missing = [name for name in required if not (directory / name).is_file()
               or not (directory / name).stat().st_size]
    # 同一文件系统内临时写入后原子替换，下载中断不会留下半个模型。
    with tempfile.TemporaryDirectory(prefix=".sensevoice-", dir=directory) as temporary:
        staging = Path(temporary)
        model_files = [name for name in missing if name != "silero_vad.onnx"]
        if model_files:
            archive_path = staging / "model.tar.bz2"
            download(f"{RELEASE_URL}/{MODEL_RELEASE}.tar.bz2", archive_path)
            with tarfile.open(archive_path, "r:bz2") as archive:
                for name in model_files:
                    member = archive.getmember(f"{MODEL_RELEASE}/{name}")
                    if not member.isfile() or member.size <= 0:
                        raise RuntimeError(f"模型包缺少有效文件: {name}")
                    # 不解压路径、链接或其他成员，只复制指定文件的字节。
                    with archive.extractfile(member) as source, (staging / name).open("wb") as output:
                        shutil.copyfileobj(source, output)
        if "silero_vad.onnx" in missing:
            download(f"{RELEASE_URL}/silero_vad.onnx", staging / "silero_vad.onnx")
        for name in missing:
            (staging / name).replace(directory / name)
    print(f"SenseVoice-Small ({MODEL_RELEASE}) 三个文件已就绪: {directory}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path,
                        default=os.getenv("SENSEVOICE_DIR") or "data/models/sensevoice")
    prepare(parser.parse_args().directory)
