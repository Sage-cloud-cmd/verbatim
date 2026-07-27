from __future__ import annotations

import pytest

from platform_urls import PlatformURLError, classify_platform_url


@pytest.mark.parametrize(("url", "expected"), [
    ("https://www.youtube.com/watch?v=abc", "youtube"),
    ("https://m.youtube.com/watch?v=abc", "youtube"),
    ("https://youtu.be/abc", "youtube"),
    ("https://www.bilibili.com/video/BV1TEST", "bilibili"),
    ("https://b23.tv/abc", "bilibili"),
    ("https://www.douyin.com/video/123", "douyin"),
    ("https://v.douyin.com/abc/", "douyin"),
])
def test_classify_supported_platform_urls(url, expected):
    source_type, normalized = classify_platform_url(f"  {url}  ")
    assert source_type == expected
    assert normalized == url


@pytest.mark.parametrize("url", [
    "https://example.com/video",
    "https://youtube.com.evil.example/watch?v=abc",
    "https://evil-youtube.com/watch?v=abc",
    "https://user:pass@youtube.com/watch?v=abc",
    "https://youtube.com:8443/watch?v=abc",
    "ftp://youtube.com/watch?v=abc",
    "file:///tmp/video.mp4",
    "not-a-url",
    "",
])
def test_classify_rejects_non_platform_or_unsafe_urls(url):
    with pytest.raises(PlatformURLError):
        classify_platform_url(url)
