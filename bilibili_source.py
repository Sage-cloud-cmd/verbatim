"""Bilibili 链接转录源:官方 API 直连,分层通路。

通路 A(需 BILIBILI_COOKIE,可选):player/v2 拉 CC/AI 字幕,秒出带时间戳文字。
通路 B(无需登录,兜底):playurl 拿 DASH 音频流,下载后走 Whisper。

安全边界:
- 域名白名单(bilibili.com 系 + b23.tv 短链),短链跳转目标必须仍在白名单内;
- Cookie 只从环境变量读,不落库、不写日志;
- 下载固定 headers、流式写入、大小/时长双上限;失败清理临时文件。
"""
from __future__ import annotations

import json
import os
import re
import urllib.parse
import urllib.request
from pathlib import Path

from media_limits import (
    MAX_MEDIA_DURATION_SECONDS, MediaLimitError, ensure_disk_capacity,
    validate_media_duration, validate_media_size,
)
from typing import Any

from storage import UPLOAD_DIR

USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"
API_BASE = "https://api.bilibili.com"
BILI_HOSTS = {"www.bilibili.com", "bilibili.com", "m.bilibili.com"}
SHORT_HOSTS = {"b23.tv", "www.b23.tv"}
MAX_DURATION_SECONDS = MAX_MEDIA_DURATION_SECONDS

_BV_RE = re.compile(r"/video/(BV[0-9A-Za-z]{10})", re.IGNORECASE)
_AV_RE = re.compile(r"/video/av(\d+)", re.IGNORECASE)

_buvid_cache: str | None = None


class BiliError(Exception):
    """Safe, user-facing bilibili source error."""


def _cookie() -> str:
    return os.getenv("BILIBILI_COOKIE", "").strip()


def is_bilibili_url(value: str) -> bool:
    try:
        host = (urllib.parse.urlsplit(value.strip()).hostname or "").lower()
    except ValueError:
        return False
    return host in BILI_HOSTS or host in SHORT_HOSTS


def validate_bilibili_url(value: str) -> str:
    """B 站链接入口校验:域名白名单即安全边界,不做 DNS 探测。

    (代理 Fake-IP 环境下 DNS 解析结果是保留段假 IP,基于 IP 的公网检查必然误判;
    而本通路后续所有请求都只对固定白名单域名发起,SSRF 面不存在。)
    """
    url = value.strip()
    try:
        parsed = urllib.parse.urlsplit(url)
    except ValueError as exc:
        raise BiliError("URL 格式无效") from exc
    if parsed.scheme not in {"http", "https"} or parsed.username or parsed.password:
        raise BiliError("仅支持不含凭据的 http/https 链接")
    if not is_bilibili_url(url):
        raise BiliError("不是受支持的 B 站链接")
    return url


def _request(url: str, *, cookie: str = "", range_header: str = "", timeout: float = 20.0):
    headers = {"User-Agent": USER_AGENT, "Referer": "https://www.bilibili.com/"}
    if cookie:
        headers["Cookie"] = cookie
    if range_header:
        headers["Range"] = range_header
    return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=timeout)


def _api(path_or_url: str, *, with_cookie: bool = True) -> dict[str, Any]:
    url = path_or_url if path_or_url.startswith("http") else f"{API_BASE}{path_or_url}"
    cookie_parts = [_guest_buvid()]
    if with_cookie and _cookie():
        cookie_parts.append(_cookie())
    try:
        with _request(url, cookie="; ".join(p for p in cookie_parts if p)) as response:
            payload = json.load(response)
    except (OSError, ValueError, json.JSONDecodeError) as exc:
        raise BiliError("B 站接口访问失败，请稍后重试") from exc
    return payload


def _guest_buvid() -> str:
    """游客指纹 cookie;无需登录,进程内缓存。失败不致命(部分接口裸奔也通)。"""
    global _buvid_cache
    if _buvid_cache is None:
        try:
            with _request(f"{API_BASE}/x/frontend/finger/spi") as response:
                data = json.load(response).get("data") or {}
            _buvid_cache = f"buvid3={data.get('b_3', '')}; buvid4={data.get('b_4', '')}" if data.get("b_3") else ""
        except (OSError, ValueError, json.JSONDecodeError):
            _buvid_cache = ""
    return _buvid_cache


def _expand_short_link(url: str) -> str:
    """b23.tv 短链跟随跳转;目标必须仍是 B 站域名。"""
    try:
        with _request(url, timeout=15) as response:
            final = response.geturl()
    except OSError as exc:
        raise BiliError("短链解析失败，请确认链接有效") from exc
    host = (urllib.parse.urlsplit(final).hostname or "").lower()
    if host not in BILI_HOSTS:
        raise BiliError("短链指向了 B 站以外的地址，已拒绝")
    return final


def parse_video_url(value: str) -> tuple[str, int]:
    """返回 (bvid 或 'av<aid>' 标识, 分P序号从1起)。"""
    url = value.strip()
    host = (urllib.parse.urlsplit(url).hostname or "").lower()
    if host in SHORT_HOSTS:
        url = _expand_short_link(url)
    parsed = urllib.parse.urlsplit(url)
    match = _BV_RE.search(parsed.path)
    ident = match.group(1) if match else None
    if not ident:
        av = _AV_RE.search(parsed.path)
        ident = f"av{av.group(1)}" if av else None
    if not ident:
        raise BiliError("无法从链接中识别视频号（支持 /video/BVxxx 或 /video/avxxx）")
    page = 1
    try:
        page = max(1, int((urllib.parse.parse_qs(parsed.query).get("p") or ["1"])[0]))
    except ValueError:
        page = 1
    return ident, page


def fetch_view(ident: str) -> dict[str, Any]:
    query = f"bvid={ident}" if ident.upper().startswith("BV") else f"aid={ident[2:]}"
    payload = _api(f"/x/web-interface/view?{query}")
    if payload.get("code") != 0:
        raise BiliError(f"B 站视频信息获取失败：{payload.get('message', '未知错误')}")
    return payload["data"]


def pick_page(view: dict[str, Any], page: int) -> dict[str, Any]:
    pages = view.get("pages") or []
    if not pages:
        return {"cid": view.get("cid"), "part": view.get("title"), "duration": view.get("duration", 0)}
    index = min(max(page, 1), len(pages)) - 1
    return pages[index]


def fetch_subtitle_segments(aid: int, cid: int) -> list[dict[str, Any]] | None:
    """通路 A:拉 CC/AI 字幕。拿不到(未配 cookie/无字幕)返回 None,绝不伪造。"""
    payload = _api(f"/x/player/v2?aid={aid}&cid={cid}")
    if payload.get("code") != 0:
        return None
    subtitles = ((payload.get("data") or {}).get("subtitle") or {}).get("subtitles") or []
    if not subtitles:
        return None
    # 偏好:人工中文 > AI 中文 > 其它第一条
    def rank(item: dict[str, Any]) -> int:
        lan = str(item.get("lan", ""))
        if lan.startswith("zh") and not lan.startswith("ai"):
            return 0
        if lan.startswith("ai-zh") or lan == "ai":
            return 1
        return 2

    chosen = sorted(subtitles, key=rank)[0]
    sub_url = chosen.get("subtitle_url") or ""
    if not sub_url:
        return None
    if sub_url.startswith("//"):
        sub_url = "https:" + sub_url
    try:
        with _request(sub_url, cookie=_guest_buvid()) as response:
            body = (json.load(response) or {}).get("body") or []
    except (OSError, ValueError, json.JSONDecodeError):
        return None
    segments = []
    for line in body:
        text = str(line.get("content", "")).strip()
        if not text:
            continue
        try:
            start = max(0.0, float(line.get("from", 0)))
            end = max(start, float(line.get("to", start)))
        except (TypeError, ValueError):
            continue
        segments.append({"start": round(start, 3), "end": round(end, 3), "text": text})
    return segments or None


def _audio_readable(path: Path) -> bool:
    """快速验证下载产物是可解析媒体(防镜像/代理返回 200+垃圾正文)。无 ffprobe 时放行交给下游。"""
    import shutil as _shutil
    import subprocess as _subprocess

    ffprobe = _shutil.which("ffprobe")
    if not ffprobe:
        return True
    try:
        result = _subprocess.run(
            [ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "json", str(path)],
            capture_output=True, text=True, timeout=30, check=True,
        )
        float(json.loads(result.stdout)["format"]["duration"])
        return True
    except Exception:
        return False


def download_audio(aid: int, cid: int, task_id: str, max_bytes: int) -> Path:
    """通路 B:DASH 最低码率音频流,流式下载(转录用,音质要求低)。"""
    payload = _api(f"/x/player/playurl?avid={aid}&cid={cid}&fnval=16")
    if payload.get("code") != 0:
        raise BiliError(f"B 站音频流获取失败：{payload.get('message', '未知错误')}")
    audios = ((payload.get("data") or {}).get("dash") or {}).get("audio") or []
    if not audios:
        raise BiliError("该视频没有可用音频流（可能是充电专属或地区限制）")
    stream = sorted(audios, key=lambda item: item.get("bandwidth", 0))[0]
    urls = [stream.get("baseUrl") or ""] + list(stream.get("backupUrl") or [])
    destination = UPLOAD_DIR / f"{task_id}.m4a"
    partial = destination.with_name(destination.name + ".part")
    last_error: Exception | None = None
    for stream_url in [u for u in urls if u]:
        total = 0
        try:
            ensure_disk_capacity(UPLOAD_DIR)
            with _request(stream_url, cookie=_guest_buvid(), timeout=30) as response, partial.open("xb") as output:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_bytes:
                        raise BiliError("音频超过大小限制")
                    validate_media_size(total)
                    ensure_disk_capacity(UPLOAD_DIR, len(chunk))
                    output.write(chunk)
            if total == 0:
                raise BiliError("音频内容为空")
            partial.replace(destination)
            if not _audio_readable(destination):
                # 镜像/代理偶发 200 返回垃圾内容(风控页等):当坏源处理,换下一个地址重下
                destination.unlink(missing_ok=True)
                last_error = OSError("downloaded stream failed ffprobe validation")
                continue
            return destination
        except MediaLimitError as exc:
            raise BiliError(str(exc)) from exc
        except BiliError:
            raise
        except OSError as exc:
            last_error = exc
            continue
        finally:
            partial.unlink(missing_ok=True)
    raise BiliError("音频下载失败，请稍后重试") from last_error


def download_video(aid: int, cid: int, task_id: str, max_bytes: int) -> Path:
    """通路 B(带画面):下载 DASH 视频(≤480p,优先 H.264 avc1 保证浏览器通吃)+ 音频,
    用 ffmpeg 无损合成 mp4;供本地 <video> 播放器带画面播放 + 时间戳精确联动。"""
    import shutil
    import subprocess

    if not shutil.which("ffmpeg"):
        raise BiliError("服务器缺少 ffmpeg，无法合成视频")
    payload = _api(f"/x/player/playurl?avid={aid}&cid={cid}&fnval=16")
    if payload.get("code") != 0:
        raise BiliError(f"B 站视频流获取失败：{payload.get('message', '未知错误')}")
    dash = ((payload.get("data") or {}).get("dash")) or {}
    videos = dash.get("video") or []
    audios = dash.get("audio") or []
    if not videos or not audios:
        raise BiliError("该视频没有可用的音视频流（可能是充电专属或地区限制）")
    capped = [v for v in videos if int(v.get("id", 0)) <= 32] or videos  # ≤480p 控体积
    avc = [v for v in capped if "avc1" in str(v.get("codecs", "")).lower()]  # 优先 H.264 通吃
    vstream = sorted(avc or capped, key=lambda v: (int(v.get("id", 0)), v.get("bandwidth", 0)))[-1]
    astream = sorted(audios, key=lambda item: item.get("bandwidth", 0))[0]
    v_tmp = UPLOAD_DIR / f"{task_id}.v.m4s"
    a_tmp = UPLOAD_DIR / f"{task_id}.a.m4s"
    destination = UPLOAD_DIR / f"{task_id}.mp4"
    total = [0]

    def _fetch(stream: dict[str, Any], target: Path) -> None:
        urls = [stream.get("baseUrl") or ""] + list(stream.get("backupUrl") or [])
        last_error: Exception | None = None
        for stream_url in [u for u in urls if u]:
            partial = target.with_name(target.name + ".part")
            try:
                ensure_disk_capacity(UPLOAD_DIR)
                with _request(stream_url, cookie=_guest_buvid(), timeout=40) as response, partial.open("xb") as output:
                    while True:
                        chunk = response.read(1024 * 1024)
                        if not chunk:
                            break
                        total[0] += len(chunk)
                        if total[0] > max_bytes:
                            raise BiliError("视频超过大小限制")
                        validate_media_size(total[0])
                        ensure_disk_capacity(UPLOAD_DIR, len(chunk))
                        output.write(chunk)
                partial.replace(target)
                return
            except MediaLimitError as exc:
                partial.unlink(missing_ok=True)
                raise BiliError(str(exc)) from exc
            except BiliError:
                partial.unlink(missing_ok=True)
                raise
            except OSError as exc:
                last_error = exc
                partial.unlink(missing_ok=True)
                continue
        raise BiliError("视频流下载失败，请稍后重试") from last_error

    try:
        _fetch(vstream, v_tmp)
        _fetch(astream, a_tmp)
        if total[0] == 0:
            raise BiliError("视频内容为空")
        result = subprocess.run(
            ["ffmpeg", "-y", "-i", str(v_tmp), "-i", str(a_tmp), "-c", "copy",
             "-movflags", "+faststart", str(destination)],
            capture_output=True, timeout=180,
        )
        if result.returncode != 0 or not destination.is_file() or destination.stat().st_size == 0:
            raise BiliError("视频合成失败")
        return destination
    finally:
        v_tmp.unlink(missing_ok=True)
        a_tmp.unlink(missing_ok=True)


def resolve(url: str) -> dict[str, Any]:
    """解析链接 → 标题/aid/cid/时长;超时长直接拒。"""
    ident, page = parse_video_url(url)
    view = fetch_view(ident)
    part = pick_page(view, page)
    duration = int(part.get("duration") or view.get("duration") or 0)
    try:
        validate_media_duration(float(duration))
    except MediaLimitError as exc:
        raise BiliError(str(exc)) from exc
    title = view.get("title") or "B 站视频"
    if len(view.get("pages") or []) > 1 and part.get("part"):
        title = f"{title} · {part['part']}"
    return {
        "aid": int(view["aid"]),
        "cid": int(part["cid"]),
        "title": title[:180],
        "duration": duration,
    }
