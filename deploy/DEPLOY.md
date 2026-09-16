# 部署手册:甲骨文 2核12G 服务器

目标:把 Video Transcriber 部署到你的甲骨文实例,发一条邀请链接朋友点开就能用。
预计耗时:30~60 分钟(多数时间在等依赖和模型下载)。

以下命令里的占位符,替换成你的实际值:
- `<服务器IP>`:甲骨文实例公网 IP
- `<用户名>`:SSH 登录用户(甲骨文 Ubuntu 镜像默认是 `ubuntu`)

---

## 第 1 步:SSH 登录并确认机器规格

```bash
ssh <用户名>@<服务器IP>
```

确认机器规格没拿错:`nproc`(应显示 2)、`free -h`(应约 12G)、`df -h /`(应约 150G)。

## 第 2 步:把项目拉到服务器

项目已经是 git 仓库,用 clone 而不是 scp。这样以后更新只要 `bash deploy/update.sh`,
不会有"手滑把服务器上的 `data/app.db` 覆盖掉"这类事故。

```bash
git clone <你的私有仓库地址> ~/video-transcriber
cd ~/video-transcriber
```

私有仓库需要凭据。两种方式选一种:

- **部署密钥(推荐)**:服务器上 `ssh-keygen -t ed25519 -C "video-transcriber-server"`,
  把 `~/.ssh/id_ed25519.pub` 的内容加到 GitHub 仓库 → Settings → Deploy keys
  (只勾读取权限,不要勾 write)。之后用 SSH 地址 clone。
- **个人访问令牌**:用 HTTPS 地址 clone,提示密码时粘贴一个只有该仓库读权限的
  fine-grained token。配合 `git config credential.helper store` 免得每次输入。

> `.env`、`data/` 都不在仓库里(见 `.gitignore`),clone 下来是空的；第 2.5 步会由你从模板创建并填好。

## 第 2.5 步:先设置站长账号（再运行 setup）

`setup.sh` 会拒绝使用样例邮箱或样例密码启动服务，避免首次启动时意外创建一个可猜到的站长账号。
判断的是域名：`example.com`/`example.net`/`example.org` 以及 `.example`/`.test`/`.invalid`/`.localhost`
结尾的地址都被 RFC 永久保留给文档举例、注册不到，填了必然是模板没改，一律拒绝。

```bash
cp deploy/env.example .env
nano .env
```

只改下面两项：

```dotenv
VIDEO_TRANSCRIBER_ADMIN_EMAIL=你的邮箱
VIDEO_TRANSCRIBER_ADMIN_PASSWORD=至少 10 个字符、且从未在别处使用过的强密码
```

> `.env` 不会进入 git，也不要把它的内容发给任何人。完成后继续第 3 步；到第 4 步才运行 `setup.sh`。

## 第 3 步:开放 80/443 端口(甲骨文两道门,都要开)

**门一:甲骨文控制台安全列表**(网页操作)
1. 控制台 → 你的实例 → 所在子网 → Security List → Ingress Rules → Add
2. Source CIDR `0.0.0.0/0`,协议 TCP,Destination Port `80`,保存
3. 再加一条:Source CIDR `0.0.0.0/0`,协议 TCP,Destination Port `443`,保存

> **不要开放 8765。** 工作台自己只监听 `127.0.0.1`,公网入口交给第 3.5 步的 Caddy。
> 直接暴露 8765 意味着登录密码和会话 cookie 以明文过网,任何在路径上的人都能读到。
> 如果你之前已经放行过 8765,现在把那条 Ingress 规则删掉。

**门二:实例内部防火墙**(甲骨文 Ubuntu 镜像自带 iptables 拦截规则,这是著名的坑)

```bash
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
sudo apt-get install -y iptables-persistent   # 首次安装时选 Yes 保存现有规则
sudo netfilter-persistent save
```

## 第 3.5 步:装 Caddy,接管 HTTPS

前提:你有一个域名,并且已经把它的 A 记录解析到这台实例的公网 IP。证书签发要靠这一步。

```bash
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' \
  | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' \
  | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo apt-get update && sudo apt-get install -y caddy
```

把仓库里的模板填上你自己的域名再装上去:

```bash
nano deploy/Caddyfile                      # 把 your-domain.example 换成你的域名
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Caddy 会自动申请并续期 Let's Encrypt 证书,同时补上 HSTS 等安全响应头。

## 第 4 步:一键初始化

```bash
bash deploy/setup.sh
```

脚本会装 ffmpeg、建虚拟环境、装依赖、预下载 small 模型、安装 Web/worker 服务和每日数据库备份。
它会读取第 2.5 步已设置好的 `.env`；如果站长邮箱或密码仍是样例值，脚本会停止，不会启动服务。

再确认这三项:

| 变量 | 值 | 为什么 |
|---|---|---|
| `VIDEO_TRANSCRIBER_ADMIN_EMAIL` | 你的邮箱(域名必须带点号) | 站长账号,登录后从侧栏进「站长后台」。`admin@localhost` 这类地址建得出账号却永远登不进去 |
| `VIDEO_TRANSCRIBER_ADMIN_PASSWORD` | 一个只有你知道的强密码 | 首次启动会据此创建站长账号 |
| `VIDEO_TRANSCRIBER_TRUSTED_PROXY` | `1` | 上了 Caddy 之后,登录限流必须按真实客户端 IP 计数,否则所有人共用一个桶 |

`VIDEO_TRANSCRIBER_COOKIE_SECURE` 保持不填即可:程序会读 Caddy 传来的 `X-Forwarded-Proto`,
在 HTTPS 下自动加 `Secure`。只有在排查问题时才手动覆盖它。

### 打不开自己的网站？先想到封禁

症状：浏览器转很久，然后 `ERR_TIMED_OUT` 或 `ERR_CONNECTION_REFUSED`，但服务其实好好的。
这几乎总是 fail2ban 把**你的出口 IP** 封了——尤其当你走代理/VPN，出口是一个和别人共用的节点。

```bash
bash deploy/unban.sh          # 只看：服务活着吗、现在封了谁
bash deploy/unban.sh --me     # 解封你当前的出口 IP
```

走的是 SSH，而两个 jail 只封 80/443，所以**被封的时候这条路仍然通**。

2026-09-16 曾经因此断过一次，根因是 `vt-auth` 把 `429` 当成认证失败：
nginx 一旦对某个 IP 触发限流，它后续每个请求都是 429，用户看到「请稍后重试」就继续点，
**每点一次就给自己记一笔认证失败**，30 次就被防火墙丢包。限流器自己的拒绝喂饱了封禁规则。
现在 `vt-auth` 只数真正的 401/413，并且应用层的每 IP 登录闸（8 次/300 秒）在算术上
保证了单个 IP 攒不满 `maxretry`——有测试钉着这个边际（`tests/test_fail2ban_filters.py`）。

### 站内滥用防护

限流、账号预算和浏览器防护头都由**应用自己**发,不依赖反代配置——换谁在前面都还在。
默认值不用配;被打的时候可以只改 `.env` 再重启 Web 就收紧,不必等发版。可用变量、
格式和推荐值见 `deploy/env.example` 的「站内滥用防护」一段,实现与阈值依据在
`videotranscriber/services/abuse.py`。

看效果不用 ssh:**站长后台 → 运行概览 → 站内防护**会显示每类事件最近一小时/一天的
次数,以及敲得最凶的几个来源。那是内存计数,重启归零;要逐条取证仍然看服务器上的
`/var/log/nginx/vt-guard.log`。

朋友怎么进来:**站长后台 → 注册与名额 → 邀请链接**,填个备注点「生成链接」,
把链接发给对方。对方点开、填邮箱密码,直接进工作台,不需要你再批准。
链接只显示一次,关掉就得重新生成;可设可用次数与有效期,发错了可以随时撤销。

没有邀请码的人仍可点「注册申请」排队等你在**账号管理**里批准(这条老路保留着)。
完全不想再收新人时,到**注册与名额**关掉公开注册——邀请链接不受这个开关影响,
但**名额上限对谁都生效**。

YouTube 不再在服务器上读取字幕或下载音频。用户需要在自己的 Chrome 安装项目 `extension` 目录，配置其工作台地址和导入令牌，再从 YouTube 播放页主动导入已有字幕；服务器只接收带时间戳文本并继续生成笔记。

## 第 5 步:跑速度基准,决定用哪个模型

从 Mac 传一段 1~3 分钟的真实中文音频上去:

```bash
# Mac 上执行
scp 你的测试音频.mp3 <用户名>@<服务器IP>:~/video-transcriber/
```

服务器上逐个模型跑(分开跑内存数字才准):

```bash
.venv/bin/python deploy/benchmark_whisper.py --file 你的测试音频.mp3 --model small
.venv/bin/python deploy/benchmark_whisper.py --file 你的测试音频.mp3 --model large-v3-turbo
```

**怎么选**(参考 Mac 实测:质量 turbo > small ≈ medium >> base,base 建议直接排除):
- turbo 的"转录耗时/音频时长"比值 ≤ 1.2 → 用 turbo(质量最好)
- turbo 太慢但 small 可接受 → 用 small(质量已够日常用)
- 按结果修改 `.env` 里的 `WHISPER_MODEL`

**要比准确率就得给参考文本。** 人工校对出这段音频真正说了什么,存成 `参考.txt`,
加 `--reference 参考.txt` 就会算字错率(已抵消"8% ↔ 百分之八"这类记号差异,
不会把格式偏好当成识别错误)。没有参考文本时只报速度和内存,文本靠肉眼看。

一段音频上差几个字说明不了问题,**至少准备 3~5 段不同场景的真实音频**
(讲座/访谈/带口音各一段)再比。别拿合成语音或网上的干净样本当依据:
公开榜单的排名换成你自己的口音和录音设备后经常反过来。

换引擎(而不只是换模型)也用同一个脚本,加 `--engine`;各引擎需要的依赖和模型
文件不同,缺了会直接打印该装什么、该下哪个文件到哪里。

## 第 6 步:确认三个 systemd 单元(常驻+开机自启+每日备份)

`bash deploy/setup.sh` 会按当前普通用户和项目绝对路径渲染、安装并启动两个生产服务；Web 只接收请求和持久化排队，worker 才执行下载与转录。两者共享项目根目录 `.env` 和数据目录。第三个单元是每日数据库备份定时器。

```bash
systemctl status video-transcriber video-transcriber-worker
systemctl is-enabled video-transcriber video-transcriber-worker
# 两个服务均应为 active (running) 且 enabled

systemctl list-timers video-transcriber-backup.timer
# 应看到下次触发时间(每天 04:05 前后)
ls -la data/backups/
# setup.sh 结尾已立刻跑过一次,这里应有一个 app-*.db.gz
```

修改 `.env` 后必须同时重启两者。`TRANSCRIBE_WORKERS` 是唯一转录并发槽数变量，只允许 `1..3`，按核数定：2 核保持 `1`，4 核可以用 `2`（配合 `WHISPER_CPU_THREADS=2`）。worker 的 systemd 单元里有 `CPUQuota=300%`，意思是「4 核里最多给 worker 3 个，留 1 个给 Web」——**换机器改核数时这个数要一起改**，否则要么浪费要么把页面响应饿死。

```bash
sudo systemctl restart video-transcriber-worker video-transcriber
```

## 第 7 步:验收清单

第 1 项在**服务器上**执行(8765 不对外开放,只监听 127.0.0.1);其余在**你自己的浏览器**逐项过:

1. `curl -s http://127.0.0.1:8765/api/health` → 返回 JSON，`transcription_dependencies_ready: true`、`worker.ok: true`、综合 `ok: true`（此接口无需密码；Web 正常但 worker 未启动时综合健康必须为 false）
2. `https://你的域名/` → 自动跳到登录页
3. 输错密码 → 提示"密码不正确";输对 → 进入首页
4. 上传一个短 MP3 → 状态走到"成功" → 转录文字带标点、时间戳可跳转
5. 详情页:编辑片段、编辑笔记、生成总结(切换模板)、四种导出
6. 粘贴一个有字幕的 YouTube 链接 → 先显示标题、时长和“已检测到字幕” → 确认后完成转录，服务器 `data/uploads` 不应留下该任务媒体
7. 手机开热点访问一遍(验证外网可达)

全过 = 部署完成,把地址和密码发给朋友。

---

## 上线前检查清单

对外发布地址之前,逐条确认。前四条不通过就先别发出去。

- [ ] `https://你的域名` 能打开,浏览器地址栏是锁标,证书有效期正常。
- [ ] 甲骨文安全列表里**没有** 8765 的 Ingress 规则;从外网 `curl http://<公网IP>:8765/api/health` 应当连不上。
- [ ] `.env` 里 `VIDEO_TRANSCRIBER_TRUSTED_PROXY=1`,且站长密码不是任何你在别处用过的密码。
- [ ] `curl -sI https://你的域名/login` 能看到 `content-security-policy`、`x-frame-options`、
      `strict-transport-security` 三个头;没有就说明请求没走到应用(或反代把头剥了)。
- [ ] 用无痕窗口访问 `https://你的域名/admin`:未登录会被弹回登录页;用普通账号登录后访问也会被弹回首页。
- [ ] 站长后台 → 运行概览:worker 是 `1 / 1`、磁盘可用远高于阈值、版本号与预期一致。
- [ ] 站长后台 → 注册与名额:名额设成你真正打算放进来的人数。邀请链接可以跳过公开注册开关,
      但跳不过名额上限——链接被转发出去也撑不爆服务器。
- [ ] `systemctl list-timers video-transcriber-backup.timer` 有下次触发时间,且 `data/backups/` 里已有一份 `app-*.db.gz`。
- [ ] 你已经照 README「备份与恢复」里的步骤,拿一份备份在本机演练过一次恢复。**没演练过的备份不算备份。**
- [ ] `journalctl -u video-transcriber -n 50` 没有反复重启或异常堆栈。
- [ ] 站长密码轮换方式你已经知道:改 `.env` 后重启,或在站长后台对自己「重置密码」。

## 运维速查

| 事项 | 命令/说明 |
|---|---|
| **更新代码** | `bash deploy/update.sh`(先备份再拉取;健康检查不过自动回滚) |
| **手动备份** | `bash deploy/backup_db.sh`(热备份,不停服) |
| **恢复数据库** | 见 README「备份与恢复」;必须先停服并清掉旧 `-wal`/`-shm` |
| 查备份计划 | `systemctl list-timers video-transcriber-backup.timer` |
| 查备份日志 | `journalctl -u video-transcriber-backup -n 30` |
| 看日志 | `journalctl -u video-transcriber -u video-transcriber-worker -f` |
| 重启服务 | `sudo systemctl restart video-transcriber-worker video-transcriber` |
| 改配置 | `nano .env` 后同时重启 Web 与 worker |
| 放朋友进来 | 站长后台 → 注册与名额 → 邀请链接 → 生成后发出去（只显示一次） |
| 审核新用户 | 站长后台 → 账号管理 → 批准/拒绝（没用邀请码的走这条） |
| 关闭注册 | 站长后台 → 注册与名额 → 关掉「允许新用户注册」 |
| 踢人下线 | 站长后台 → 账号管理 → 强制下线(或直接停用账号) |
| 释放名额 | 站长后台 → 账号管理 → 删除账号(会连同其数据一起清除) |
| 查谁动过什么 | 站长后台 → 操作记录(保留 90 天) |
| 改任务保留期 | 用户在工作台「数据与空间」选择 7/14 天;站长可在后台代为设置 |
| B 站字幕秒拉 | 服务器上**建议不配**(见下方"必须知道"第 4 条);不配所有人自动走音频+Whisper,照常可用 |
| YouTube 字幕 | 用户 Chrome 扩展读取当前播放页字幕，再导入工作台；不配置 Supadata，不下载媒体 |
| 磁盘占用 | 站长后台 → 运行概览看剩余空间;各账号占用在账号管理里逐行显示 |
| 手动触发清理 | 用户在「数据与空间」自行清理;站长可在后台代清理某个账号的过期数据 |

## 必须知道的四件事

1. **必须走 HTTPS**:第 3.5 步的 Caddy 是上线前提,不是可选项。直接暴露 8765 的明文 HTTP 会让
   登录密码和会话 cookie 在路径上的任何人面前裸奔。没有域名就先别对外发布。
2. **完整任务默认保存 7 天**:用户可改为 14 天。到期会删除该账号的媒体、导出物、转录、笔记、问答和任务记录；进行中的任务不会清理。同一视频在保留期内直接复用原任务，不重复消耗处理资源。
3. **甲骨文免费实例有"闲置回收"**:长期 CPU/内存/网络利用率过低可能被回收。
   转录本身是重负载,正常使用一般不至于;担心的话升级成 Pay As You Go(不产生费用也不会被回收),
   或挂个轻量定时任务保持心跳。
4. **B 站 Cookie 别配在服务器上**:贴 B 站链接的功能不配 Cookie 就能用(自动下载音频转录)。
   如果把你的 `BILIBILI_COOKIE` 配到服务器:等于登录凭据托管在服务器 + 所有朋友共用你的
   B 站账号身份 + 海外 IP 可能触发异地风控。要配请用小号;主号 Cookie 只配在自己电脑上。
   是否已启用可在 `/api/health` 的 `bilibili_subtitle_fast_lane` 字段查看。

## 常见问题

- **上传报"转录队列已满"**:同时进行中任务已达上限(默认 10),等几分钟。
- **上传报"磁盘空间不足"**:剩余空间低于 10G 水位,删旧任务或等自动清理。
- **首个任务特别慢**:模型在下载/首次加载,之后会快。
- **pip 装依赖慢/失败**:甲骨文是海外网络,访问 PyPI/HuggingFace 通常顺畅;若卡住重跑一次 setup.sh(幂等)。
- **朋友说打不开**:先查两道门(第 3 步)是否都开;`curl http://127.0.0.1:8765/api/health` 在服务器本机通、外网不通 = 门没开全。
- **YouTube 无法导入**:确认用户在 `youtube.com/watch` 页面、扩展令牌未吊销、工作台地址可达；没有可读字幕的视频会明确提示当前第一阶段不支持无字幕音频转录。
