# DeepTutor MCP result patch

Verbatim 的原文、笔记仍以 MCP 可读文本返回。DeepTutor 1.6.12 原适配器丢弃 `isError`、`structuredContent` 和初始化说明；本补丁将失败映射为 `ToolResult.success=false`，保留完整结构化结果到 metadata，并把分页、版本、来源和截短标记附加到模型可见文本，避免重复复制原文与笔记。初始化说明作为工具使用提示，不覆盖用户和平台指令。

`MCPConnectionManager.call_tool` 继续返回字符串，新增 `call_tool_result` 供 adapter 使用；连接恢复、超时、进度与取消路径保留。普通异常只回传异常类型，不回传内部错误细节。

## 安装

将 `mcp-results.py`、`test_mcp_results.py` 复制到服务器 `/opt/deeptutor/patches/`。在已有 `apply-patches.sh` 的 Responses 补丁之后、`exec "$@"` 之前添加：

```sh
python /opt/deeptutor-patches/mcp-results.py
```

该目录已通过容器卷挂载。脚本启动时检查已知源码位置，全部匹配后一次写入；重复运行不改文件。上游变更导致匹配失败时打印 WARNING 并保留原文件，不应用一半补丁。升级镜像后检查容器日志里的 `[local-patch]`。

## 验证

```sh
sudo docker exec -i deeptutor python - < /opt/deeptutor/patches/test_mcp_results.py
```

候选文件验证可给容器设置 `DT_MCP_MANAGER_PATH=/tmp/manager-candidate.py`，不修改运行中的源码。测试只用内存会话，不读取 MCP 配置、令牌、生产视频或服务商 Key。

## 回滚

安装前保留原始 manager 源码和 apply-patches.sh。移除启动脚本中的本补丁调用，将原始 manager 复制回 `/app/deeptutor/services/mcp/manager.py`，然后重启容器；保留原有 Tavily 和 Responses 补丁。也可以重建容器恢复镜像原文件。

2026-10-03 生产环境的备份在 `/opt/deeptutor/patches/rollback-learning-mcp-20261003/`，恢复本轮 DeepTutor 补丁的命令：

```sh
sudo cp /opt/deeptutor/patches/rollback-learning-mcp-20261003/apply-patches.sh /opt/deeptutor/patches/apply-patches.sh
sudo docker cp /opt/deeptutor/patches/rollback-learning-mcp-20261003/manager.original.py deeptutor:/app/deeptutor/services/mcp/manager.py
sudo docker restart deeptutor
```

Verbatim 对应完整 release 为 `/opt/verbatim/releases/e6f4313-mcp-learning-20261003`；旧的 `/opt/verbatim/releases/e6f4313-mcp-cursor-20261003` 已保留，回退时原子切换 `/opt/verbatim/current` 到旧 release，再重启 `verbatim-api` 和 `verbatim-worker`。源码分支尚未合并，常规发布前必须纳入本轮修改。

# 一个账号进两边：Verbatim 替每个人管好 DeepTutor 账号

朋友只有 Verbatim 这一个账号。服务器连上 DeepTutor 后（`VERBATIM_DEEPTUTOR_*` 四个变量），Verbatim 为每个人在 DeepTutor 里建一个只有它自己知道密码的账号，把管理员能借出的模型借给他，并以他本人的身份把「MCP 服务 → Verbatim」配成他自己的视频库。人点「DeepTutor」时，Verbatim 用这个账号登录 DeepTutor、要一个一次性登录链接（DeepTutor 自带的 session handoff），浏览器打开就进去了。代码在 `apps/api/src/deeptutor/`。

## 接上（服务器上运行一次）

```sh
sudo python3 /opt/verbatim/current/deploy/deeptutor/connect.py
```

它依次：打开 DeepTutor 的登录并把密码登录限制在本机（`auth.json` 的 `private_login_hosts`，公网页面因此只能靠 Verbatim 的一次性链接进入）→ 在 DeepTutor 里建一个只给 Verbatim 用的管理员 `verbatim-service`（随机密码，不显示）→ 把四个变量写进 `/etc/verbatim/verbatim.env` 并重启 API → 改 DeepTutor 的 nginx：`/login` 转到 Verbatim 的 `/sso/deeptutor`，撤掉站点前面的公共密码（`--keep-site-password` 保留）。重复运行不改已经到位的东西；被替换的设置存在 `/opt/deeptutor/patches/rollback-connect-<时间>/`。

DeepTutor 的几条规矩决定了做法：

- 开关只认 `data/user/settings/auth.json`（环境变量会被入口脚本清掉），改完必须重启容器。
- 所有管理员共用同一份数据和同一个 MCP 配置，所以只有 Verbatim 的管理员（站长本人）在 DeepTutor 里是管理员，朋友都是普通账号。
- 没有「替别人配 MCP」的接口：MCP 归当前登录的人，所以 Verbatim 以朋友本人的身份去配；地址必须是公网域名。
- 朋友不能自己填模型 Key，用的是管理员借出的模型；登录绑定的模型（Codex 账号）借不出去，要先在「设置 → 模型」里有一个用 API Key 的模型，否则朋友能进但不能对话（Verbatim 管理页会提示）。
- 朋友不能自己改 DeepTutor 密码——他们本来也不知道这个密码。

## 回滚

2026-10-04 打开登录前的整卷备份在 `/opt/deeptutor/backups/deeptutor-data-before-multiuser-20261004.tgz`，当时的两份设置在 `/opt/deeptutor/patches/rollback-multiuser-20261004/`。退回单用户：

```sh
sudo cp -p /opt/deeptutor/patches/rollback-multiuser-20261004/{auth.json,system.json} /var/lib/docker/volumes/deeptutor-data/_data/user/settings/
sudo docker restart deeptutor
```

再把 `rollback-connect-<时间>/nginx-site.conf` 放回 `/etc/nginx/sites-available/deeptutor.0798520.xyz` 并 `sudo nginx -t && sudo systemctl reload nginx`，从 `/etc/verbatim/verbatim.env` 删掉四个 `VERBATIM_DEEPTUTOR_*` 行并重启 `verbatim-api`。退回后管理员的数据还在，朋友各自的数据留在 `data/users/<id>/` 下，不再可见。
