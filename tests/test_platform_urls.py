from __future__ import annotations

import pytest

from videotranscriber.integrations.platform_urls import PlatformURLError, classify_platform_url, extract_platform_url, platform_source_key


DOUYIN_SHARE_TEXT = (
    "2.33 :8pm 04/20 EHI:/ L@W.md 分享两个私藏的神级prompt # AI # 数字生命卡兹克 "
    "# prompt分享 # vibecoding # ai教程  https://v.douyin.com/YCCJc_wqrDU/ "
    "复制此链接，打开Dou音搜索，直接观看视频！"
)


@pytest.mark.parametrize(("url", "expected"), [
    ("https://www.youtube.com/watch?v=abc", "youtube"),
    ("https://m.youtube.com/watch?v=abc", "youtube"),
    ("https://youtu.be/abc", "youtube"),
    ("https://www.bilibili.com/video/BV1TEST", "bilibili"),
    ("https://b23.tv/abc", "bilibili"),
    ("https://www.douyin.com/video/123", "douyin"),
    ("https://v.douyin.com/abc/", "douyin"),
    ("https://appezrn4igg1968.h5.xet.pomoho.com/p/course/video/v_698c6dd8e4b0694c5b8868be", "xiaoe"),
])
def test_classify_supported_platform_urls(url, expected):
    source_type, normalized = classify_platform_url(f"  {url}  ")
    assert source_type == expected
    assert normalized == url


@pytest.mark.parametrize("url", [
    "https://example.com/video",
    "https://youtube.com.evil.example/watch?v=abc",
    "https://evil-youtube.com/watch?v=abc",
    "https://appezrn4igg1968.h5.xet.pomoho.com.evil.example/p/course/video/v_698c6dd8e4b0694c5b8868be",
    "https://h5.xet.pomoho.com/p/course/video/v_698c6dd8e4b0694c5b8868be",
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


def test_extracts_douyin_url_from_complete_share_text():
    assert extract_platform_url(DOUYIN_SHARE_TEXT) == "https://v.douyin.com/YCCJc_wqrDU/"


@pytest.mark.parametrize(("text", "expected"), [
    ("看看这个：https://v.douyin.com/abc/！", "https://v.douyin.com/abc/"),
    ("无关 https://example.com/a 后面才是 https://b23.tv/xyz。", "https://b23.tv/xyz"),
    ("https://www.douyin.com/video/123?from=share", "https://www.douyin.com/video/123?from=share"),
])
def test_extract_platform_url_cleans_share_punctuation_and_skips_other_hosts(text, expected):
    assert extract_platform_url(text) == expected


@pytest.mark.parametrize("text", [
    "只有普通文字",
    "https://example.com/video",
    "https://user:pass@v.douyin.com/abc/",
    "https://v.douyin.com:8443/abc/",
])
def test_extract_platform_url_rejects_text_without_safe_supported_link(text):
    with pytest.raises(PlatformURLError):
        extract_platform_url(text)


@pytest.mark.parametrize(("left", "right", "expected"), [
    (
        "https://www.youtube.com/watch?v=iOiHcbwt0Ns&t=20",
        "https://youtu.be/iOiHcbwt0Ns?si=tracking",
        "youtube:iOiHcbwt0Ns",
    ),
    (
        "https://www.youtube.com/shorts/iOiHcbwt0Ns",
        "https://www.youtube.com/embed/iOiHcbwt0Ns?autoplay=1",
        "youtube:iOiHcbwt0Ns",
    ),
    (
        "https://www.bilibili.com/video/BV1DAgS6SEga/?spm_id_from=333&p=2",
        "https://m.bilibili.com/video/bv1dags6sega?p=2&vd_source=tracking",
        "bilibili:bv1dags6sega:p2",
    ),
    (
        "https://www.douyin.com/video/7671245307723762979?previous_page=app_code_link",
        "https://m.douyin.com/video/7671245307723762979",
        "douyin:7671245307723762979",
    ),
    (
        "https://appezrn4igg1968.h5.xet.pomoho.com/p/course/video/v_698c6dd8e4b0694c5b8868be?product_id=course_one",
        "https://appezrn4igg1968.h5.xet.pomoho.com/p/course/video/v_698c6dd8e4b0694c5b8868be?product_id=course_two",
        "xiaoe:appezrn4igg1968.h5.xet.pomoho.com:v_698c6dd8e4b0694c5b8868be",
    ),
])
def test_source_key_ignores_host_and_tracking_variants(left, right, expected):
    assert platform_source_key(left) == expected
    assert platform_source_key(right) == expected


def test_source_key_keeps_bilibili_parts_separate_and_does_not_guess_short_links():
    assert platform_source_key("https://www.bilibili.com/video/BV1DAgS6SEga?p=1") != platform_source_key(
        "https://www.bilibili.com/video/BV1DAgS6SEga?p=2"
    )
    assert platform_source_key("https://b23.tv/AbCdE12") == ""
    assert platform_source_key("https://v.douyin.com/AbCdE12/") == ""
