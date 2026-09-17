"""Shared AI/ASR URL validation; preserves the existing no-DNS Fake-IP rule."""
import urllib.parse

def host_points_internal(host: str) -> bool:
    """host 是否指向本机/内网/元数据。纯解析、不做 DNS(尊重 Clash Fake-IP 定案:域名一律放行,
    出站方向再用禁重定向 opener 兜底)。除规范 IP 字面量外,还用 inet_aton 规范化整数/十六进制/
    八进制/短式 IPv4(如 2130706433、127.1、0x7f.1),堵住绕过内网白名单打到 127/169.254 元数据。"""
    import socket
    import ipaddress
    host = host.strip().strip("[]").lower()
    if not host:
        return False
    try:
        return not ipaddress.ip_address(host).is_global
    except ValueError:
        pass
    try:
        return not ipaddress.ip_address(socket.inet_aton(host)).is_global
    except (OSError, ValueError):
        pass
    return host == "localhost" or host.endswith(".local")


def validate_base_url(value: str) -> str:
    value = value.strip().rstrip('/')
    if not value:
        return value
    try:
        parsed = urllib.parse.urlsplit(value)
        host = (parsed.hostname or '').lower()
        if (parsed.scheme not in {'http', 'https'} or not host or parsed.username or parsed.password
                or parsed.query or parsed.fragment or value.endswith(('?', '#'))):
            raise ValueError('接口地址无效')
        if host_points_internal(host):
            raise ValueError('接口地址不允许指向本机或内网')
    except ValueError:
        raise ValueError('接口地址无效或指向本机/内网') from None
    return value
