# 当前任务：账号清理、批量删除与注册防刷

## 处理与边界

- 用户明确要求删除未批准账号。已在生产清理 role=user、status=pending 的账号；删除前断言这些账号没有任务，并验证 approved 账号数不变。SQLite 在线备份：`/home/ubuntu/video-transcriber/data/backups/before-pending-cleanup-20260915T150217Z.db`。审计动作 `user.bulk_delete`。
- 公网 `/api/register` 改为仅邀请码注册，在密码哈希前拒绝缺失/无效邀请码；真正核销仍与建号共享数据库事务，保留次数、有效期和总名额限制。管理员 API 拒绝重新开放无邀请码注册；后台同步展示邀请准入。内部账号创建仍供管理员引导与隔离测试使用。
- 批量删除入口：后台 → 账号管理 → 批量管理。支持状态/邮箱筛选、全选当前结果、确认清单。接口只接受 1–200 个明确账号及状态快照；禁止删除自己、管理员、状态已变化或存在排队/处理任务的账号。整个选择先校验、再同一事务删除任务/会话/账号；文件在提交后清理并返回失败计数。
- 保留 Nginx 全站/每 IP 请求与连接预算、注册共享额度、请求体/Range 防护，以及 Fail2ban 自动封禁。源代码在 `deploy/nginx-abuse-*.conf` 和 `deploy/fail2ban/`。生产 Nginx 引用 conf.d zone 与站点 snippet；Web 仅监听回环地址。Fail2ban 使用独立 nftables 表 `vt-f2b`，只处理 HTTP/HTTPS，服务器/回环地址在独立 host override 中豁免。

## 验证与发布

- 后端套件使用 conftest 强制临时数据库。已验证批量删除原子性、会话失效、文件删除、权限/状态/活动任务保护，以及邀请码预检、重用拒绝和并发核销。首次完整测试的本机 HTTP 监听被沙箱阻止，已提升执行权限重跑相关文件。
- 移除了一个依赖源码按钮数量的过时测试：取消公开注册开关使其固定数量断言失效；它不能验证实际动效行为。其他契约测试保留。
- 前端类型检查、构建、相关 JS 语法与账号状态测试完成。Chrome 使用临时数据库核对筛选、全选、管理员禁选、确认明细、取消及最终布局；真正删除由隔离后端测试验证，未用浏览器删除生产账号。尚未做手机视口验收。
- 发布需提交本次源码与 `static/app` 产物，同步至生产，再重启 Web 与 worker，验证健康、无邀请码注册拒绝及现有后台会话。无需安装依赖或迁移数据库。

## 运维回退线索

- 注册限额前配置：`/var/backups/vt-registration-20260915T145617Z/`。
- Fail2ban 新增文件清单：`/var/backups/vt-fail2ban-20260915T143638Z/created-files.json`。只撤回两条 VT jail，不清空整机防火墙；误封用对应 jail 的 `unbanip`。
- Nginx 原站点备份：`/var/backups/vt-nginx-20260915T135038Z/site.conf`；后续防护前备份：`/var/backups/vt-nginx-20260915T142815Z/`。恢复前先核对是否有后续改动，必须 nginx -t 成功后 reload。
- 用户此前的 ERR_TIMED_OUT 未复现；当时封禁集合为空、后台可重载，不能归因于已修复的防火墙问题。
