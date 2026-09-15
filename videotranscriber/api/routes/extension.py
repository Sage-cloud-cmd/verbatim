"""浏览器扩展下载入口的 HTTP 控制器。

扩展包**不由本站托管**：站长把打好的 ZIP 传到网盘，把分享链接填进站长后台，
这里只负责把那条链接下发给工作台的「浏览器扩展」弹窗。

为什么不自己托管：服务器在境外，国内下载慢；网盘那条路在国内快得多。代价是
版本要站长手动同步（网盘那份不会自己跟着代码走），所以后台留了版本字段，
弹窗会把它显示出来。

这条路由**刻意不进 `_AUTH_EXEMPT`**：要登录才看得到下载地址。分享链接常带
提取码，登录这道门让「拿到链接的人」至少是「有账号的人」。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from fastapi import APIRouter
from fastapi.responses import JSONResponse


@dataclass(frozen=True)
class ExtensionRouteDependencies:
    settings: Any


def build_extension_router(deps: ExtensionRouteDependencies) -> APIRouter:
    router = APIRouter(tags=["extension"])

    @router.get("/api/extension/package")
    def extension_package_info() -> JSONResponse:
        """下发下载地址；站长没配就回 `configured: false`，由页面说明情况。

        地址的合法性（只许 http(s)、必须带域名）在写入设置时就校验过，读取时
        还会再校验一次——它的去向是页面上的一个 href，宁可多挡一道。
        """
        settings = deps.settings.extension_download_settings()
        if settings is None:
            return JSONResponse({"configured": False}, headers={"Cache-Control": "no-cache"})
        return JSONResponse({"configured": True, **settings}, headers={"Cache-Control": "no-cache"})

    return router
