#!/usr/bin/env python3
"""种子数据：给隔离验证环境 (harness/data/) 建一套可复现的账号 + 任务。

用法（必须用主 checkout 的 venv，import 才能找到 fastapi/pydantic 等依赖）：

    /Users/adong/Documents/ToolsPackage/VideoTranscriber/.venv/bin/python \
        /private/tmp/.../scratchpad/harness/seed.py

幂等：每次运行先删掉本脚本此前建过的账号（级联删掉它们的任务/会话）和以
"probe-invite" 开头的邀请码，再重新建一遍——不整个清空 harness/data/ 目录。

这是刻意的选择，不是漏做：serve.sh 起的 uvicorn 用 WAL 模式打开
harness/data/app.db，如果这里改成 `shutil.rmtree(DATA_DIR)`，被删的是目录项，
服务进程手里那个已经打开的文件描述符不会失效——它会继续写一个已经从目录里
消失、谁也看不见的"幽灵" inode，新建出来的 app.db 反而是空的，服务和数据库
就此对不上。改成"只删/建本脚本认识的那些行"之后，两个进程（uvicorn 和这个
脚本）通过 SQLite WAL 正常并发读写同一份文件，seed.py 可以在**服务已经在跑**
的时候直接执行，不需要先停服务。

这个"可以热更新"的性质很重要，直接关系到"验证清理已过期"这件事能不能做：
`videotranscriber/web/application.py` 的 `startup()` 在每次启动时都会跑一次
`run_cleanup_once()`（之后每 `VIDEO_TRANSCRIBER_CLEANUP_INTERVAL_SECONDS`
默认 3600 秒再跑一次），会把「完成时间早于账号 retention_days（默认 7 天）」
的 success/failed 任务直接删掉。也就是说：
  - 如果你 `restart.sh` 重启了服务，再跑这个脚本，下一次重启会立刻把两条
    "9/10 天前完成" 的 success 任务自动清空——这本身正是产品的正常行为，
    但也意味着你没机会在浏览器里点开「清理已过期」看着它们消失。
  - 正确顺序：服务已经在跑（`restart.sh` 只需要做一次）→ 直接跑
    `seed.py`（不再 restart）→ 这时数据库里有这两条过期样本，浏览器打开
    存储清理面板点「清理已过期」才能看到它们真的被清掉。
  - 如果确实需要从空库重新开始，才需要先停服务、手工清空
    harness/data/、再 restart.sh 一次建出全新库，然后照上面的顺序跑
    seed.py。

建的内容：
  - 站长 owner@example.test（role=admin, status=approved）
  - 会员 7 个：已启用 x2、待审核 x2、已停用 x1、已拒绝 x1、must_change_password x1
  - 给 member-active-2（已启用会员之一）建 6 条任务：
      3 条 success（其中 2 条 completed_at 早于 7 天前 —— 默认 retention_days=7，
        用于验证"清理已过期"，见上面的顺序说明；1 条最近完成，用于对比）
      2 条 failed
      1 条 processing
    所有 success 任务都带 segments，供详情页直接渲染。
  - 2 个邀请码（有效期 7 天，各 1 次使用）
"""
from __future__ import annotations

import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

HARNESS_DIR = Path(__file__).resolve().parent
REPO = HARNESS_DIR / "repo"
DATA_DIR = HARNESS_DIR / "data"

# storage.py 在 import 时就读 VIDEO_TRANSCRIBER_DATA_DIR 计算 DATA_DIR，必须在 import 之前设置。
os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", str(DATA_DIR))
sys.path.insert(0, str(REPO))

PROBE_PASSWORD = "probe-pass-12345"  # 临时探针密码，仅用于本地隔离验证环境

OWNER_EMAIL = "owner@example.test"
MEMBER_EMAILS = [
    "member-active-1@example.test",
    "member-active-2@example.test",
    "member-pending-1@example.test",
    "member-pending-2@example.test",
    "member-disabled@example.test",
    "member-rejected@example.test",
    "member-mustchange@example.test",
]


def reset_known_rows(storage) -> None:
    """删掉本脚本此前建过的账号（级联删任务/会话）和 probe- 邀请码，不动数据目录本身。"""
    for email in [OWNER_EMAIL, *MEMBER_EMAILS]:
        user = storage.get_user_by_email(email)
        if user:
            storage.delete_user(user["id"])
    for invite in storage.list_invites():
        if str(invite.get("label", "")).startswith("probe-invite"):
            storage.revoke_invite(invite["id"])


def iso_days_ago(days: float) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()


def make_segments(sentences: list[str], *, seconds_per_sentence: float = 4.0) -> list[dict]:
    segments = []
    t = 0.0
    for text in sentences:
        segments.append({"start": round(t, 1), "end": round(t + seconds_per_sentence, 1), "text": text})
        t += seconds_per_sentence
    return segments


def main() -> None:
    from videotranscriber.infrastructure import storage
    from videotranscriber.services import authentication as auth

    storage.init_db()
    reset_known_rows(storage)

    def hashed(password: str = PROBE_PASSWORD) -> str:
        return auth.hash_password(password)

    # ---- 站长 --------------------------------------------------------
    owner = storage.ensure_admin(OWNER_EMAIL, hashed())

    # ---- 会员 ----------------------------------------------------------
    members: dict[str, dict] = {}

    def add_member(key: str, email: str, *, status: str, must_change: bool = False) -> None:
        user = storage.create_user(
            email, hashed(), role="user", status=status,
            must_change_password=must_change, bypass_gate=True,
        )
        members[key] = user

    add_member("active-1", "member-active-1@example.test", status="approved")
    add_member("active-2", "member-active-2@example.test", status="approved")
    add_member("pending-1", "member-pending-1@example.test", status="pending")
    add_member("pending-2", "member-pending-2@example.test", status="pending")
    add_member("disabled", "member-disabled@example.test", status="disabled")
    add_member("rejected", "member-rejected@example.test", status="rejected")
    add_member("mustchange", "member-mustchange@example.test", status="approved", must_change=True)

    # 已停用/已拒绝账号在 create_user 时会先经过 status="approved" 的 approved_at 判断，
    # 上面用 status= 直接建号即可命中 CHECK 约束里的四种状态，不需要额外走 update_user_status。

    # ---- 任务：全部挂在 member-active-2 名下 ---------------------------
    busy = members["active-2"]
    owner_id = busy["id"]

    def insert_task(task: dict) -> dict:
        return storage.create_task({"owner_id": owner_id, **task})

    success_sentences_1 = [
        "大家好，欢迎回到频道。",
        "今天我们聊一聊视频转录的基本流程。",
        "首先是音频提取，然后是语音识别。",
        "识别完成之后会生成带时间戳的分段文本。",
        "最后可以导出成字幕或者纯文本。",
    ]
    success_sentences_2 = [
        "这一期我们做一个产品评测。",
        "开箱、上手、以及三天使用后的感受。",
        "整体做工在同价位里算是中规中矩。",
        "续航表现比官方标称的要短一些。",
        "如果预算有限，这款也值得考虑。",
    ]
    success_sentences_3 = [
        "本期内容是一次技术分享回顾。",
        "我们讨论了系统设计中的几个取舍。",
        "重点是如何在一致性和可用性之间权衡。",
        "现场也回答了几个观众提出的问题。",
    ]

    # success #1：完成于 10 天前 —— 超过默认 7 天保存期限，应出现在"清理已过期"里。
    insert_task({
        "id": "seed-success-old-1",
        "title": "转录成功·过期示例一",
        "source_type": "upload",
        "source": "seed-upload-old-1.mp4",
        "status": "success",
        "progress": 100,
        "stage": "已完成",
        "duration": 24.0,
        "language": "zh",
        "segments": make_segments(success_sentences_1),
        "completed_at": iso_days_ago(10),
    })

    # success #2：完成于 9 天前 —— 同样超过 7 天，第二个可清理样本。
    insert_task({
        "id": "seed-success-old-2",
        "title": "转录成功·过期示例二",
        "source_type": "upload",
        "source": "seed-upload-old-2.mp4",
        "status": "success",
        "progress": 100,
        "stage": "已完成",
        "duration": 22.0,
        "language": "zh",
        "segments": make_segments(success_sentences_2),
        "completed_at": iso_days_ago(9),
    })

    # success #3：最近完成，未过期，作为对照。
    insert_task({
        "id": "seed-success-recent",
        "title": "转录成功·最近完成",
        "source_type": "upload",
        "source": "seed-upload-recent.mp4",
        "status": "success",
        "progress": 100,
        "stage": "已完成",
        "duration": 18.0,
        "language": "zh",
        "segments": make_segments(success_sentences_3),
        "completed_at": iso_days_ago(0.5),
    })

    # failed #1
    insert_task({
        "id": "seed-failed-1",
        "title": "转录失败·媒体损坏",
        "source_type": "upload",
        "source": "seed-upload-broken.mp4",
        "status": "failed",
        "progress": 0,
        "stage": "失败",
        "error": "音频轨道解析失败：不支持的编码格式",
        "duration": 0,
        "language": "zh",
        "completed_at": iso_days_ago(6),
    })

    # failed #2
    insert_task({
        "id": "seed-failed-2",
        "title": "转录失败·超时",
        "source_type": "upload",
        "source": "seed-upload-timeout.mp4",
        "status": "failed",
        "progress": 40,
        "stage": "失败",
        "error": "转录超时，请重试",
        "duration": 0,
        "language": "zh",
        "completed_at": iso_days_ago(1),
    })

    # processing：仍在进行中，没有 completed_at。
    insert_task({
        "id": "seed-processing-1",
        "title": "转录中·实时会议纪要",
        "source_type": "upload",
        "source": "seed-upload-inprogress.mp4",
        "status": "processing",
        "progress": 45,
        "stage": "语音识别中",
        "duration": 0,
        "language": "zh",
    })

    # ---- 邀请码 ----------------------------------------------------------
    invite_code_1, invite_view_1 = storage.create_invite(
        label="probe-invite-1", max_uses=1, ttl_days=7, created_by=owner["id"],
    )
    invite_code_2, invite_view_2 = storage.create_invite(
        label="probe-invite-2", max_uses=1, ttl_days=7, created_by=owner["id"],
    )

    # ---- 打印账号清单（不打印邀请码以外的令牌、不打印 Cookie）-----------
    print("=" * 60)
    print("种子数据已生成，密码统一为：", PROBE_PASSWORD)
    print("=" * 60)
    print(f"站长      {owner['email']:35s} role=admin   status=approved")
    rows = [
        ("已启用", members["active-1"]),
        ("已启用(有任务)", members["active-2"]),
        ("待审核", members["pending-1"]),
        ("待审核", members["pending-2"]),
        ("已停用", members["disabled"]),
        ("已拒绝", members["rejected"]),
        ("须改密", members["mustchange"]),
    ]
    for label, user in rows:
        print(f"{label:14s} {user['email']:35s} status={user['status']:9s} must_change={bool(user['must_change_password'])}")
    print("-" * 60)
    print(f"任务：member-active-2 名下 3 success / 2 failed / 1 processing")
    print(f"邀请码 1（{invite_view_1['label']}）: {invite_code_1}")
    print(f"邀请码 2（{invite_view_2['label']}）: {invite_code_2}")
    print("=" * 60)

    # 思维导图（T6）验证专用的三条任务，见 seed_mindmap.py 的说明。
    # 抢救这套环境时 seed_mindmap.py 没被一起带出来（原会话临时目录已清空）。
    # 缺它只影响思维导图相关的验证，基础账号与任务种子在上面已经写完，
    # 所以这里降级为提示，不让整个 seed 失败。要验证导图时按需重写这个模块。
    try:
        import seed_mindmap
    except ModuleNotFoundError:
        print("提示：缺少 seed_mindmap.py，已跳过思维导图专用任务的种子数据。")
    else:
        seed_mindmap.main()


if __name__ == "__main__":
    main()
