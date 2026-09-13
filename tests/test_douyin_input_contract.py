"""粘贴一整段抖音分享文案时，工作台必须看得懂，并说清楚下一步。

这条原先钉的是旧工作台（static/index.html + app.js，已删除），那时候粘贴分享
文案会由页面直接起扩展桥。新工作台**不再**从输入框起桥：服务端不抓抖音，
所以输入框的职责收窄成两件事——

  1. 从一整段带前后缀的分享文案里把链接挖出来（用户不会先手工清理再粘）；
  2. 当场判定「这条不能直接提交」，并给出可执行的下一步（装扩展、在视频页提交），
     而不是让人点了提交等一个 400。
"""
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
FRONT = ROOT / "frontend" / "src"


def test_home_reads_a_complete_douyin_share_blob_and_names_the_next_step():
    platform = (FRONT / "workbench" / "platform.ts").read_text(encoding="utf-8")
    composer = (FRONT / "workbench" / "Composer.tsx").read_text(encoding="utf-8")

    # 1) 从分享文案里挖链接。
    assert "export function extractUrl" in platform
    assert r"""/https?:\/\/[^\s"'<>）)】]+/i.exec(raw)""" in platform
    assert r'["douyin", /(^|\.)douyin\.com|(^|\.)iesdouyin\.com/i]' in platform

    # 2) 当场判定并给理由，不把它送去服务端换一个 400 回来。
    assert "抖音不能从服务端抓取，请安装 Chrome 扩展后在视频页提交" in platform
    assert "submittable: false" in platform
    assert "detect(" in composer
