# 异地备份与恢复

服务器是甲骨文免费机，可能不打招呼就被回收。本机备份和数据在同一块盘上，机器没了就一起没了；异地备份是唯一能把 Verbatim 找回来的东西。

## 备份了什么

`verbatim-backup.timer` 每天 04:00 UTC（北京时间 12:00）运行 `deploy/backup.ts`：

1. **本机**：`/var/lib/verbatim/backups/verbatim-<时间>.db`，保留最新 14 份。只防误操作，不防机器被回收。
2. **异地**（设置之后）：一个加密包 `verbatim/<年-月>/verbatim-<时间>.tar.gz.age`，上传到阿里云 OSS 新加坡的存储桶。包里有：
   - `verbatim.db`：数据库快照，账号、视频、转录、笔记、令牌、加密保存的服务商 Key 都在里面。
   - `secret.key`：解开服务商 Key 和登录状态的钥匙。没有它，恢复后每个人都要重新填 Key。
   - `covers/`：封面。

包用 age 加密给你的公钥，只有你离线保存的私钥能打开。服务器、阿里云和上传用的子账号都看不到内容。

**不备份音频**（`media/`、`sources/`）。音频只是缓存，文字和笔记都在数据库里。恢复后要听音频或重新转录：B 站、抖音和公开链接点「重新转录」，服务器会重新下载；本地上传和小鹅通的视频要重新上传或重新用扩展导入。

**也不在备份里**：`/etc/verbatim/verbatim.env`（发布时按模板重建；改过的设置要重新改）、异地备份自己的设置、DeepTutor。

状态看管理页「存储与备份」，或服务器上的 `/var/lib/verbatim/backups/status.json`。

## 一、阿里云控制台（一次性）

控制台的菜单名称可能和这里略有不同，以规则内容为准。

### 1. 存储桶

OSS 控制台 → Bucket 列表 → 创建 Bucket：

- 地域：**新加坡**（`ap-southeast-1`）
- 名称：例如 `verbatim-backup-<几个随机字符>`（全局唯一；小写字母、数字、连字符）
- 存储类型：标准存储
- 读写权限：**私有**
- 版本控制：**开启**（文件被同名覆盖时，旧版本也会留着）

然后在这个 Bucket 的「数据管理 → 生命周期」创建一条规则：

- 前缀：`verbatim/`
- 文件（当前版本）：最后修改 **180 天**后删除
- 历史版本：成为历史版本 **180 天**后删除
- 碎片（未完成的分片上传）：**7 天**后删除

### 2. 只能上传、不能删除的子账号

RAM 控制台 → 身份管理 → 用户 → 创建用户：

- 登录名称：`verbatim-backup`
- 访问方式：只勾「使用永久 AccessKey 访问」，**不要**开控制台登录
- 创建后会显示一次 AccessKey ID 和 AccessKey Secret：先存进密码管理器，第三步要用。

RAM 控制台 → 权限管理 → 权限策略 → 创建权限策略 → 脚本编辑，粘贴下面的内容（把 `<bucket>` 换成你的存储桶名），命名 `verbatim-backup-put-get`：

```json
{
  "Version": "1",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["oss:PutObject", "oss:GetObject"],
      "Resource": ["acs:oss:*:*:<bucket>/verbatim/*"]
    }
  ]
}
```

回到用户 `verbatim-backup` → 新增授权 → 只选这一条策略。

- `oss:PutObject`：上传，包括超过 256 MB 时的分片上传。
- `oss:GetObject`：也管 HeadObject，上传后核对大小用。
- 没有删除、没有列目录，碰不到别的存储桶和别的前缀。这把 Key 即使泄露，旧备份也删不掉；同名覆盖会被版本控制留住旧版本。
- 没给 `oss:AbortMultipartUpload`：分片上传中途失败留下的碎片，由上面的生命周期规则 7 天后清掉。

## 二、生成备份私钥（在自己的电脑上）

```sh
bun deploy/backup-key.ts ~/verbatim-backup-key.txt
```

- 私钥文件存进密码管理器（附件或安全笔记），或者打印出来。丢了它，所有备份都打不开。
- 不要放到服务器上，也不要发给别人。
- 记下屏幕上的公钥（`age1…`），下一步要填。存好私钥后可以把文件从电脑上删掉。

## 三、写入服务器设置并跑一次

前提：服务器已经是包含异地备份的版本（`bash deploy/ship.sh` 发布过）。

```sh
bash deploy/backup-setup.sh
```

依次输入存储桶名、地域（默认 `ap-southeast-1`）、地址（默认 `https://s3.oss-ap-southeast-1.aliyuncs.com`）、AccessKey ID 和 Secret（输入时不显示）、age 公钥。脚本会：

- 通过 ssh 的标准输入写入 `/etc/verbatim/backup.env`（root 所有，权限 0600）。Key 不出现在任何命令行里。只有 `verbatim-backup.service` 加载这个文件，API 和 worker 读不到。
- 立即运行一次备份，并显示结果。

换 Key、换存储桶：再运行一次脚本。关掉异地备份：`sudo rm /etc/verbatim/backup.env`（本机备份照旧）。

其他 S3 兼容存储也能用，地址不带存储桶名，程序会把存储桶名加到主机名前面（`https://<bucket>.<主机>`）：

- Cloudflare R2：`https://<account-id>.r2.cloudflarestorage.com`，地域 `auto`
- Backblaze B2：`https://s3.<region>.backblazeb2.com`，地域如 `us-west-004`
- AWS S3：`https://s3.<region>.amazonaws.com`

## 四、平时看状态

- 管理页 →「存储与备份」：
  - 正常：「异地备份正常 · 最近 … · 大小」。
  - 超过 36 小时没有新备份：红色「异地备份延迟」，通常是定时任务没在跑。
  - 最近一次失败：红色，附原因（不含地址和 Key）。
- 服务器上：
  - `systemctl list-timers verbatim-backup.timer`
  - `sudo journalctl -u verbatim-backup -n 50 --no-pager`
  - 手动跑一次：`sudo systemctl start verbatim-backup.service`

## 五、恢复演练

设置好后马上做一次，以后每季度做一次。

1. 用主账号登录 OSS 控制台 → 存储桶 → 文件管理 → `verbatim/<年-月>/`，下载最新的 `.tar.gz.age`。子账号不能列目录，下载要用主账号。
2. 从密码管理器取出私钥，存成文件，例如 `~/verbatim-backup-key.txt`。
3. 运行：

   ```sh
   bun deploy/backup-open.ts ~/Downloads/verbatim-<时间>.tar.gz.age ~/verbatim-backup-key.txt
   ```

   它会在临时目录里解密、解包，检查数据库完整性，打印用户、视频、转录、笔记的数量，检查 `secret.key` 是否有效，统计封面，然后删掉解出的文件。最后一行是「这份备份可以用来恢复」就算通过。
4. 删掉下载的备份和私钥文件。

## 六、整机恢复到新服务器

新服务器要求：Ubuntu、arm64（`remote.sh` 安装的是 aarch64 版 Bun），装好 nginx，`ubuntu` 用户能免密 sudo，域名 `verbatim.0798520.xyz` 已经指向它。下面的 `<新IP>` 换成新服务器地址。

1. 在自己电脑上解出备份，保留文件：

   ```sh
   bun deploy/backup-open.ts <备份.tar.gz.age> ~/verbatim-backup-key.txt --keep ~/verbatim-restore
   ```

2. 安装程序（第一次运行会建用户、目录、systemd 服务和 nginx 站点，并启动一个空的 Verbatim）：

   ```sh
   VERBATIM_SSH=ubuntu@<新IP> bash deploy/ship.sh
   ```

3. 停服务，换上备份里的数据：

   ```sh
   ssh ubuntu@<新IP> 'sudo systemctl stop verbatim-api verbatim-worker verbatim-backup.timer'
   scp -r ~/verbatim-restore ubuntu@<新IP>:/tmp/verbatim-restore
   ssh ubuntu@<新IP> 'sudo bash -euc "
     cd /var/lib/verbatim
     rm -f verbatim.db verbatim.db-wal verbatim.db-shm
     install -o verbatim -g verbatim -m 0640 /tmp/verbatim-restore/verbatim.db verbatim.db
     install -o verbatim -g verbatim -m 0600 /tmp/verbatim-restore/secret.key secret.key
     rm -rf covers
     if [ -d /tmp/verbatim-restore/covers ]; then cp -r /tmp/verbatim-restore/covers covers; fi
     mkdir -p covers && chown -R verbatim:verbatim covers
     rm -rf /tmp/verbatim-restore"'
   ```

4. 启动并确认：

   ```sh
   ssh ubuntu@<新IP> 'sudo systemctl start verbatim-api verbatim-worker verbatim-backup.timer && sleep 3 && curl -fsS http://127.0.0.1:5320/api/health'
   ```

5. 开 HTTPS：在新服务器上 `sudo certbot --nginx -d verbatim.0798520.xyz --dry-run`，通过后去掉 `--dry-run` 再运行一次。
6. 验证：
   - 用原来的账号密码登录，打开几个视频，转录和笔记都在。
   - 设置页的服务商 Key 显示已保存，点「测试」能通过（证明 `secret.key` 对上了）。
   - DeepTutor 用原来的 MCP 令牌能调用。
   - 音频没有了：需要的视频点「重新转录」。
7. 重新设置异地备份（设置留在旧服务器上，不在备份里）：

   ```sh
   VERBATIM_SSH=ubuntu@<新IP> bash deploy/backup-setup.sh
   ```

8. 删掉电脑上的 `~/verbatim-restore`（里面有 `secret.key` 明文）和私钥文件。

## 验证情况

已验证（2026-10-02，只在本机，用假存储桶）：

- `backup.ts` 的完整流程：快照、打包、age 加密、上传到假存储桶、核对大小、写状态文件；用测试里生成的私钥解密、解包，数据库能打开，`secret.key` 和封面一致（`deploy/offsite.test.ts`）。
- 上传失败、大小不一致、超时、设置不完整时：运行判失败，状态保留上次成功，原因里没有 Key 和地址，临时文件删干净。
- `backup-key.ts`：生成私钥文件（0600），不覆盖已有文件。
- `backup-open.ts`：对一份本机生成的备份做演练，`--keep` 保留文件，换一把私钥会报「解不开」。
- `backup-setup.sh`：用假的 `ssh` 走完一遍：输入校验、写入的设置内容、Key 不出现在 ssh 命令行、成功和失败两种结果的显示。
- Bun 的 S3 客户端发出的请求（对着本机假服务器看）：`virtualHostedStyle` 时主机名就是给的地址，不会自己加存储桶名；不用 aws-chunked 编码（OSS 不支持），带 `Content-Length` 和 `x-amz-content-sha256: UNSIGNED-PAYLOAD`。

未验证：

- **真实 OSS**：地址、地域、签名、虚拟主机式访问、子账号策略是否够用、版本控制和生命周期规则。第一次在服务器上运行 `backup-setup.sh` 就是第一次真实验证。
- 超过 256 MB 时的分片上传（目前的数据量用不到）。
- `backup-setup.sh` 对真服务器（sudo、`install /dev/stdin`、systemd 加载 `backup.env`）。
- 修改后的 `verbatim-backup.service` 在服务器上的运行。
- 整机恢复的全过程。
