from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def test_home_accepts_complete_douyin_share_copy_and_starts_extension_bridge():
    html = (ROOT / "static" / "index.html").read_text(encoding="utf-8")
    script = (ROOT / "static" / "app.js").read_text(encoding="utf-8")

    assert 'id="url-input" type="text"' in html
    assert "整段抖音分享文案" in html
    assert "function extractPlatformURL(value)" in script
    assert "const requestedURL = extractPlatformURL(input.value);" in script
    assert "已识别 ${label} 链接" in script
    assert "createBrowserPlatformTask('douyin', requestedURL)" in script
    assert "VT_${platform.toUpperCase()}_START" in script
