"""一次性引导:把你自己的账号提成【已审核的管理员】,好让你能登录、并能审批小圈子里的朋友。

用法(在本项目目录下):
    .venv/bin/python -m scripts.bootstrap_admin

只翻转 role/status 两个标志,不读取、不修改你的密码。你之后用【注册时填的邮箱和密码】登录即可。
"""
from __future__ import annotations

from videotranscriber.infrastructure import storage
from videotranscriber.infrastructure.storage import connect, now_iso

# 你注册用的邮箱;若你实际用的是别的邮箱,改这里即可。
REAL_EMAIL = "zerowangruidong@gmail.com"


def main() -> None:
    storage.init_db()
    user = storage.get_user_by_email(REAL_EMAIL)
    if not user:
        print(f"❌ 没找到账号 {REAL_EMAIL}。请先在登录页点「申请账号」提交一次,再运行本脚本。")
        return
    with connect() as conn:
        conn.execute(
            "UPDATE users SET role='admin', status='approved', approved_at=?, approved_by=? WHERE id=?",
            (now_iso(), user["id"], user["id"]),
        )
    after = storage.get_user_by_email(REAL_EMAIL)
    print(f"✅ 完成:{after['email']} 现在是  角色={after['role']}  状态={after['status']}")
    print("现在打开 http://127.0.0.1:8765 ,用你【注册时填的邮箱和密码】登录即可。")


if __name__ == "__main__":
    main()
