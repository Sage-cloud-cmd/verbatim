"""账号邮箱的**唯一**规范化与校验规则。

【为什么要把这条规则单独拎出来】
规范化原本只长在 ``services/authentication.py`` 里:登录 (`authenticate`) 和注册
(`register`) 都会先过一遍 `normalize_email`。但建号的底层入口
``infrastructure/storage.py`` 的 ``create_user`` / ``ensure_admin`` 拿到什么就存什么,
一次都不校验。两条路上的规则一旦不同,就会建出**永远登不进去的账号**:

    ensure_admin("admin@localhost", ...)   → 建号成功,users 表里真的有这一行
    authenticate("admin@localhost", ...)   → normalize_email 因「域名无点号」抛
                                             ValueError → 返回 None → 登录失败

账号在、密码对,登录却始终失败,而且页面上没有任何线索。同一个坑还有大小写:
`Owner@Example.com` 存进去、登录时被 lower() 成 `owner@example.com`,同样对不上。

【为什么放在 domain 而不是在 storage 里再写一份】
`services/authentication.py` 已经 import 了 `infrastructure/storage.py`,storage 反过来
import services 会成环。再抄一份校验则必然二次漂移——今天补上点号,明天两边又不一样。
所以规则下沉到不依赖任何框架、任何数据库的 domain 层,登录、注册、站长引导共用同一份。

本模块不依赖 FastAPI、不依赖 sqlite,只认一个字符串。
"""

from __future__ import annotations

# 报错要能直接指导操作:说清楚哪一条不满足,并给一个照着改就对的例子。
# 只说「邮箱格式不正确」的话,用户会反复重试 admin@localhost 而不知道问题在域名。
# 例子只给占位符,不给一个具体的、语法合法的邮箱字符串:这条提示会被 web/application.py
# 的站长引导失败信息原样拼进去,一旦举例用了 deploy/setup.sh 判定为「样例账号」的保留域名
# (example.com/.test/.invalid/.localhost 等),用户照着抄进 .env,下次部署就会被那道闸门拦下。
INVALID_EMAIL_HINT = (
    "邮箱不合法:域名部分必须包含点号,格式类似「姓名@公司域名.顶级域」;"
    "admin@localhost、admin@server 这类地址不能用于登录。"
)

#: 数据库列不限长,但 RFC 5321 的地址上限是 254;超长的一律当输入错误挡掉。
MAX_EMAIL_LENGTH = 254


def normalize_email(email: str) -> str:
    """把邮箱化成入库/查库用的规范形式,不合法就抛 ``ValueError``。

    规范化只做两件事:去首尾空白、转小写。校验只有三条——有 ``@``、本地部分与域名
    都非空、域名里有点号。**不要在这里加新规则**而不同步考虑存量账号:这个函数同时
    决定「能不能建号」和「能不能登录」,收紧它会让已经存在的账号突然登不进去。
    """
    value = (email or "").strip().lower()
    if not value or "@" not in value or len(value) > MAX_EMAIL_LENGTH:
        raise ValueError(INVALID_EMAIL_HINT)
    local, domain = value.rsplit("@", 1)
    if not local or not domain or "." not in domain:
        raise ValueError(INVALID_EMAIL_HINT)
    return value


def is_reachable_email(email: str) -> bool:
    """这个**已经存进数据库**的邮箱,登录时还能被匹配上吗?

    判据不是「像不像邮箱」,而是「规范化之后是否还等于自己」:登录路径查库用的是
    规范形式,凡是与规范形式不一致的存量行(不合法、带大写、带空白)都永远查不到。
    只用于只读体检,不改任何数据。
    """
    try:
        return normalize_email(email) == email
    except ValueError:
        return False
