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

# 等转录：不依赖上面的补丁

`transcribe_video` 和 `get_video_status` 自己等转录并报告进度（Verbatim 0.4.0 起），返回里的 `next` 告诉模型下一步。这些都在 Verbatim 这边，DeepTutor 升级不受影响；补丁失效时，工具说明和返回文字仍会把同样的指引带给模型。

- DeepTutor 每个 MCP 服务有自己的工具超时（`tool_timeout`，默认 30 秒，上限 600 秒；`add-friend.sh` 开通的是 120 秒），进度通知不会延长它。Verbatim 单次调用默认只等 25 秒（`/etc/verbatim/verbatim.env` 的 `VERBATIM_MCP_WAIT_SECONDS`），没转完就让模型接着调 `get_video_status`。
- 想让一次调用等得更久：先确认这台服务器上每个 DeepTutor 账号的 Verbatim 服务 `tool_timeout` 都不小于 120，再把 `VERBATIM_MCP_WAIT_SECONDS` 调到 100 并重启 `verbatim-api`。顺序反了会出现「MCP tool call timed out」。
- 进度靠事件流送达：nginx 的 `/mcp` 必须保持 `proxy_buffering off`（`deploy/nginx.conf` 已是）。

# 多用户：每位朋友一个 DeepTutor 账号，连自己的 Verbatim

2026-10-04 在生产环境打开了 DeepTutor 自带的登录（1.6.12）：`data/user/settings/auth.json` 的 `enabled: true`、`token_expire_hours: 720`、`cookie_secure: true`，`system.json` 的 `cors_origins` 填了站点地址，然后重启容器。开关只认这个文件（环境变量会被入口脚本清掉），改完必须重启。

- 第一个在 `/register` 注册的人成为管理员，接管原来单用户的全部数据（会话、知识库、`local-admin` 名下的 MCP）。之后 `/register` 关闭。
- 朋友必须是普通账号，不能设成管理员：所有管理员共用同一份数据和同一个 MCP 密钥。
- 朋友的 MCP 只能由他本人的会话配置（没有「替别人配」的接口），地址必须是公网域名；朋友不能自己填模型 Key，也不能自己改密码。
- 登录绑定的模型（Codex 账号）不能分给别人；要先在「设置 → 模型」里有一个用 API Key 的模型。

## 给一位朋友开通

```sh
sudo bash /opt/verbatim/current/deploy/deeptutor/add-friend.sh
```

它依次：建 Verbatim 账号（已有就不动）→ 生成这位朋友的 MCP 令牌（不显示，直接经管道交给 DeepTutor）→ 建 DeepTutor 账号并分配管理员可分配的模型 → 以这位朋友的身份把「MCP 服务 → Verbatim」配好并测通 → 打印一段可以直接发给对方的话。对同一个邮箱重跑是安全的：Verbatim 账号不变，DeepTutor 密码和令牌换新。管理员密码只在运行时输入，不保存。

容器内的步骤在 `add_friend.py`；`python3 deploy/deeptutor/test_add_friend.py` 用一个替身服务检查它（MCP 存在朋友名下、不打印任何密钥、重跑走重设密码、没有可分配模型时不建账号）。

## 回滚

备份：`/opt/deeptutor/backups/deeptutor-data-before-multiuser-20261004.tgz`（整个数据卷）；原来的两份设置在 `/opt/deeptutor/patches/rollback-multiuser-20261004/`。关掉登录：

```sh
sudo cp -p /opt/deeptutor/patches/rollback-multiuser-20261004/{auth.json,system.json} /var/lib/docker/volumes/deeptutor-data/_data/user/settings/
sudo docker restart deeptutor
```

关掉后回到单用户：管理员的数据还在，朋友各自的数据留在 `data/users/<id>/` 下，不再可见。
