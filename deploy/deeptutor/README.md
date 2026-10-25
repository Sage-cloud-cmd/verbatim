# DeepTutor MCP result patch

Verbatim 的原文、笔记仍以 MCP 可读文本返回。DeepTutor 1.6.12 原适配器丢弃 `isError`、`structuredContent` 和初始化说明；本补丁将失败映射为 `ToolResult.success=false`，保留完整结构化结果到 metadata，并把分页、版本、来源和截短标记附加到模型可见文本，避免重复复制原文与笔记。初始化说明作为工具使用提示，不覆盖用户和平台指令。

`MCPConnectionManager.call_tool` 继续返回字符串，新增 `call_tool_result` 供 adapter 使用；连接恢复、超时、进度与取消路径保留。普通异常只回传异常类型，不回传内部错误细节。

**使用指引附在每一个工具后面，这是有意的，不要改成只附一次。** 2026-10-10 做过一版只附在第一个工具上的写法（省掉重复的那几份），2026-10-11 用户明确否掉：不能为了省字数让 DeepTutor 里的模型在用别的工具时看不到规则。省字数的办法是把指引本身写短：Verbatim 现在的服务指引只留跨工具的规则（约 320 字），各工具自己的用法写在各自的说明里，所以每个工具都带着规则，总量也从约 12,000 token 降到约 5,500。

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
- 不要把单次等待调长：DeepTutor 1.6.14 的 HTTP 读超时是 60 秒，排队时没有进度可发，超过 60 秒的等待会被它掐断；而且从 2026-10-25 起，Verbatim 按 DeepTutor 一轮 8 次调用的预算算（减去加载工具、提交和最后回答，约还能等 5 次 × 25 秒），这一轮里转得完才叫模型接着等，否则先交出已识别的部分和预计时间，单次等待调长只会让一轮等得更久。`VERBATIM_MCP_WAIT_SECONDS` 保持 25。
- 一轮里模型能调用工具的次数由 DeepTutor 的 `capabilities.chat.max_rounds` 决定（1.6.14 默认 8）。长视频要多等几次时可以在 DeepTutor 设置里调到 16 左右；这是 DeepTutor 的设置，不归 Verbatim 管，改前先在设置页确认这一项存在。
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

# 登录限速：nginx 按来源地址限制 DeepTutor 的登录

DeepTutor 1.6.12 自己的登录（`/app/deeptutor/api/routers/auth.py` 的 `/login`、`/device-login`）没有任何试错上限。2026-10-10 起在它前面的 nginx 加了限速，不改 DeepTutor：

- 同一个来源地址提交登录，可以连着试 10 次；之后每 62.5 秒恢复 1 次，约 10 分钟恢复满。每个地址一天最多约 1,400 次。
- 超出的由 nginx 直接回 429，不转给 DeepTutor；登录页会把回应里的 `detail` 显示出来（「尝试次数太多，请稍等一两分钟再试。」）。
- 只限速，不封禁：不动防火墙；被挡住时继续点不会延长等待；已经登录着的（一次管 30 天）、看页面、对话都不受影响。
- 共用一个出口地址的人（同一个宿舍网络、同一个代理节点）共用这 10 次。很多个地址轮流试，这个办法挡不住，密码本身仍要够强。
- `add-friend.sh` 在容器里直接连后端，不经过 nginx，不受影响。

## 配置

只在 `/etc/nginx/sites-available/deeptutor.0798520.xyz` 里（这个文件不归 Verbatim 的发布脚本管，但每次发布都会对整套配置跑 `nginx -t`，它坏了发布会停在那一步）。文件开头，`server` 之外：

```nginx
map $uri $dt_login_path {
    default 0;
    "~*/api/auth/(device-)?login" 1;
}
map "$request_method:$dt_login_path" $dt_login_limit_key {
    default "";
    "POST:1" $binary_remote_addr;
}
limit_req_zone $dt_login_limit_key zone=dt_login:1m rate=1r/m;
```

443 的 `server` 里，`location /` 开头加三行，再加一个 `location`：

```nginx
    location / {
        limit_req zone=dt_login burst=9 nodelay;
        limit_req_status 429;
        error_page 429 = @dt_login_limited;
        # 原有的 proxy_pass 等不变
    }
    location @dt_login_limited {
        default_type application/json;
        add_header Retry-After 63 always;
        add_header Cache-Control "no-store" always;
        return 429 '{"detail":"尝试次数太多，请稍等一两分钟再试。"}';
    }
```

两点不要改回去：

- **不要换成精确匹配 `/api/auth/login`。** 浏览器发的是 `POST /api/auth/login`（nginx → 3782 上的 Next.js 前端 → 容器内 8001 的后端），但前端还会把 `/api/auth/login.rsc`、`/_next/data/<任意>/api/auth/login.json` 当成同一个接口转给后端，精确匹配会被这些写法绕过。现在按「POST，且解码后的路径不分大小写包含 `/api/auth/login` 或 `/api/auth/device-login`」来认；`$uri` 是 nginx 解码并化简过的路径，百分号编码、`./`、`../`、连续斜杠都已经处理掉。
- **不要让 fail2ban 去数这里的 429 或 `limiting requests`。** 旧 VT 在 2026-09-16 踩过：限速的拒绝喂给封禁规则，被限速的人继续重试就把自己升级成防火墙封禁。nginx 已经把请求挡下了，再封禁没有增量收益。

计数在 nginx 内存里：`reload` 不清零，`restart` 清零（会打断正在进行的上传和对话，一般等一两分钟即可）。

## 验证

只发不带账号密码的空请求；DeepTutor 对它回 422（缺用户名），回 422 就说明请求到了登录处理函数。在服务器上测，来源是 `127.0.0.1`，不占用任何人的次数：

```sh
for i in $(seq 1 12); do
  curl -s -o /dev/null -w '%{http_code} ' --resolve deeptutor.0798520.xyz:443:127.0.0.1 \
    -X POST -H 'Content-Type: application/json' -d '{}' https://deeptutor.0798520.xyz/api/auth/login
done; echo
```

期望十个 422，之后是 429。谁被限过：`sudo grep 'zone "dt_login"' /var/log/nginx/error.log`。

升级 DeepTutor 之后重查一遍哪些写法能到登录处理函数（直接问 3782，不经过 nginx，也不计数）：

```sh
for p in /api/auth/login /api/auth/device-login /api/auth/login.rsc /_next/data/x/api/auth/login.json; do
  curl -s -o /dev/null -w "%{http_code} ${p}\n" -X POST -H 'Host: deeptutor.0798520.xyz' \
    -H 'Content-Type: application/json' -d '{}' --request-target "${p}" http://127.0.0.1:3782/
done
```

回 422 的写法都必须包含 `/api/auth/login` 或 `/api/auth/device-login`；出现不包含的新写法，或者登录接口换了地址，就要改第一个 `map`。

## 撤回

原文件在 `/opt/deeptutor/backups/nginx-deeptutor-before-login-limit-20261010.conf`。复制回去并平滑重载，限速立刻消失，不打断连接：

```sh
sudo cp -p /opt/deeptutor/backups/nginx-deeptutor-before-login-limit-20261010.conf /etc/nginx/sites-available/deeptutor.0798520.xyz
sudo nginx -t && sudo systemctl reload nginx
```

# 升级 DeepTutor

2026-10-12 从 1.6.12 升到 1.6.14。版本号写死在服务器 `/opt/deeptutor/compose.yaml` 的 `image:` 里，只拉新镜像不会切过去。新版启动时会自己搬动旧数据（1.6.13 搬聊天附件，1.6.14 搬以前的看视频对话），所以切换前要备份整个数据卷，退回时也要连数据一起还原。

下面的 `<新>`、`<旧>` 换成版本号，`<日期>` 换成当天。

1. 下载镜像，不影响在跑的服务：`sudo docker pull ghcr.io/hkuds/deeptutor:<新>`
2. 在一个不接数据、不联网的临时容器里先试补丁和回归测试：

   ```sh
   sudo docker run --rm -i --network none --entrypoint /bin/sh \
     -e DT_PATCH_TAVILY_URL=https://tavily.ivanli.cc/api/tavily/search \
     -v /opt/deeptutor/patches:/opt/deeptutor-patches:ro ghcr.io/hkuds/deeptutor:<新> \
     -c '/bin/sh /opt/deeptutor-patches/apply-patches.sh /bin/true </dev/null; cd /app; timeout -s KILL 60 python - -v' \
     < /opt/deeptutor/patches/test_mcp_results.py
   ```

   三行 `[local-patch]` 都不带 WARNING、8 条测试全过才继续。测试要在 `/app` 里用 `python -` 读入，直接 `python 文件` 找不到 `deeptutor` 包。`timeout` 不能省：新版的 manager 多读了假连接上没有的字段时，前面几条报错，取消那一条会一直等下去（1.6.14 就多读了 `conn.config` 的 `tool_allowed` 和 `allow_private_network`，测试里的假连接已补上）。
3. 切换。停 → 备份 → 换版本号 → 启动，中断约一分钟；前面任何一步失败，最后一段把原版本重新启动：

   ```sh
   cd /opt/deeptutor && sudo docker stop deeptutor \
     && sudo tar -czf backups/deeptutor-data-before-<新>-<日期>.tgz -C /var/lib/docker/volumes/deeptutor-data/_data . \
     && sudo cp -p compose.yaml backups/compose-before-<新>-<日期>.yaml \
     && sudo sed -i "s|deeptutor:<旧>|deeptutor:<新>|" compose.yaml \
     && sudo docker compose up -d || sudo docker start deeptutor
   ```

4. 核对：`sudo docker ps` 里是新版本且 healthy；`sudo docker logs deeptutor 2>&1 | grep local-patch` 三行都在；上面「验证」里的两组回归测试；「登录限速 → 验证」的两段；在真实对话里各调一次 Verbatim 和岗位库。「学习空间 → MCP 服务」刚启动的头几秒会显示「已连接 0 个」，等一下再看。

退回（没有演练过）：

```sh
cd /opt/deeptutor && sudo docker stop deeptutor
sudo find /var/lib/docker/volumes/deeptutor-data/_data -mindepth 1 -delete
sudo tar -xzf backups/deeptutor-data-before-<新>-<日期>.tgz -C /var/lib/docker/volumes/deeptutor-data/_data
sudo cp -p backups/compose-before-<新>-<日期>.yaml compose.yaml
sudo docker compose up -d
```

1.6.14 这次的备份是 `deeptutor-data-before-1.6.14-20261012.tgz` 和 `compose-before-1.6.14-20261012.yaml`；旧镜像 `ghcr.io/hkuds/deeptutor:1.6.12`（3.19 GB）还留在服务器上，确认不退回后可以删。

## 对话里报「Error calling Codex: Codex request failed」

先看 `sudo docker logs deeptutor --since 60m`。日志停在 `codex_auth/oauth.py` 的 `TypeError: unhashable type: 'dict'`，就是 Codex 登录续不上了：OpenAI 拒绝续期时回的 `error` 是一个对象，DeepTutor 当成字符串去比，本该显示的「请重新登录 Codex」被吞成了笼统的失败。到 1.6.14 这段代码没变，升级不解决；管理员在 DeepTutor 的设置里重新登录 Codex 即可。日志里是 `server_is_overloaded` 之类的，是 OpenAI 那边的临时问题，重发就行。
