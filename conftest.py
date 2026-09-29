"""pytest 全局安全夹具:强制所有测试使用一次性临时数据目录,绝不触碰真实/生产数据。

【为什么必须有这个文件】
本项目多数测试模块顶部写的是:
    os.environ.setdefault("VIDEO_TRANSCRIBER_DATA_DIR", tempfile.mkdtemp(...))
setdefault 只在“变量尚未设置”时才赋值。可只要本地服务在跑、或在部署环境里,
VIDEO_TRANSCRIBER_DATA_DIR 早已被导出并指向真实数据目录,于是 setdefault 变成空操作——
测试便会在真实数据上执行各 fixture 里的 `DELETE FROM tasks`,把真实转录记录全部删除。
还有一部分测试模块根本不设这个变量,直接继承外部环境,同样危险。
(本项目确实已因此真实丢失过一次转录数据。)

pytest 会在收集/导入任何测试模块之前最先加载 conftest.py。放在项目根目录,即可覆盖
tests/ 下所有用例。这里无条件把数据目录改写为全新临时目录,
让后续一切读写都落到临时目录上,从根上堵死误删。
"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

import pytest

# 1) 无条件覆盖(不是 setdefault):不管外部设没设、指向哪,一律改成一次性临时目录。
_SAFE_TEST_DATA_DIR = tempfile.mkdtemp(prefix="vt-pytest-safe-")
os.environ["VIDEO_TRANSCRIBER_DATA_DIR"] = _SAFE_TEST_DATA_DIR

# 1b) 测试用会话 Cookie 不走 HTTPS-only,否则 TestClient(纯 http)拿不到登录态,鉴权后请求会 401。
#     无条件设为 "0",保证任一测试文件单独运行时也能登录,不再依赖其他文件的副作用或运行顺序。
os.environ["VIDEO_TRANSCRIBER_COOKIE_SECURE"] = "0"

# 2) 失败即中止(fail-closed):确认最终生效目录确实在系统临时目录下,否则拒绝跑测试。
#    宁可一个用例都不跑,也绝不在真实/生产目录上执行删除。
_current = Path(os.environ["VIDEO_TRANSCRIBER_DATA_DIR"]).resolve()
_tmp_root = Path(tempfile.gettempdir()).resolve()
if not str(_current).startswith(str(_tmp_root)):
    raise RuntimeError(
        "测试数据目录不在系统临时目录下,为防误删真实数据已中止:"
        f"{_current}(临时根:{_tmp_root})"
    )

# A custom runner may import storage before pytest. Its cached paths do not follow
# the environment override above: abort before any fixture can touch that DB.
_loaded_storage = sys.modules.get("videotranscriber.infrastructure.storage")
if _loaded_storage is not None:
    for _name, _expected in (("DATA_DIR", _current), ("DB_PATH", _current / "app.db"),
                             ("UPLOAD_DIR", _current / "uploads"), ("EXPORT_DIR", _current / "exports")):
        if Path(getattr(_loaded_storage, _name)).resolve() != _expected:
            raise RuntimeError("存储模块在测试隔离前已加载，为防误写真实数据已中止")

# 3) 0.8.0 共享 AI:无条件清掉宿主机可能导出的共享 key,测试绝不带着真实凭据跑、
#    也绝不因宿主环境差异连真实 AI 网络。需要共享态的用例自行 monkeypatch.setenv。
for _ai_var in ("AI_API_KEY", "AI_BASE_URL", "AI_MODEL"):
    os.environ.pop(_ai_var, None)

# Keep encryption tests away from the real master key.
os.environ["VT_SECRET_KEY_FILE"] = str(Path(_SAFE_TEST_DATA_DIR) / "test-secret.key")


# 4) 路由表:FastAPI 0.141 起 include_router 不再把子路由摊平进 app.routes,而是留一个
#    嵌套节点。按「路径 + 方法」找路由的测试统一用这个夹具,新旧 FastAPI 都能用;
#    将来接口再变,这里拿不到路由会让依赖它的测试直接失败,而不是悄悄少查。
@pytest.fixture()
def http_routes():
    """VT 应用里每一条 HTTP 路由(子路由已展开),都带 path / methods / endpoint。"""
    from fastapi import routing

    from videotranscriber.web import application

    routes = application.app.routes
    iter_route_contexts = getattr(routing, "iter_route_contexts", None)  # FastAPI >= 0.141
    if iter_route_contexts is not None:
        routes = list(iter_route_contexts(routes))
    return [route for route in routes if getattr(route, "methods", None)]
