# 步骤 4 实施报告：首页原生静态 UI 与真实 API 交互

## 实施范围

严格限定在计划步骤 4：首页。未修改计划文件，未实现详情工作台，也未递归委托。

## 变更文件

- `static/index.html`
  - 重建语义化首页：固定侧栏、首屏介绍、三种导入入口、最近文件区域、空状态及 Toast 区域。
  - 使用 5 个 ARIA Tab（3 个导入 Tab、2 个文件筛选 Tab）和 3 个 Tabpanel。
  - 覆盖本地文件、公开链接、浏览器录音三种真实入口。
- `static/styles.css`
  - 对照首页截图实现白色工作台、232px 固定侧栏、蓝色主操作、居中导入卡和文件区。
  - 1280px 桌面视口下导入卡宽 792px；`xl` 以下侧栏转为抽屉。
  - 提供 768px/520px 响应式断点、暗色模式、焦点可见状态和 reduced-motion 降级。
- `static/app.js`
  - 原生 JavaScript，无前端框架。
  - 真实接入任务列表、URL 创建、原始字节上传、重试、删除和演示任务 API。
  - 文件选择/拖放采用 XHR 以显示真实上传进度；URL 请求显示后端错误。
  - MediaRecorder 获得授权后录音，停止时将真实 Blob 作为任务上传；不模拟录音或转录结果。
  - 对 pending/processing 任务自动轮询；任务卡只渲染 API 返回字段。
  - 实现 Tab 切换、文件筛选、移动侧栏、Toast、内联校验和空状态。

## 真实性与边界

- `/api/health` 实测数据库及 data/uploads/exports 可写。
- 当前机器缺少 ffmpeg、ffprobe 和 Whisper，因此 UI 不声称已具备转录能力，也不生成占位转录。
- 私网 URL `http://127.0.0.1/x.mp4` 由真实后端返回 HTTP 400：`URL 指向本机、私网或保留地址`；前端显示该错误。
- 详情链接仅在任务状态为 success 时出现，指向既有 `/tasks/{id}` 路径；步骤 4 未实现详情页面。

## 自测结果

### 自动测试

```text
.venv/bin/python -m pytest -q
20 passed, 2 warnings in 0.37s
```

两条 warning 均为既有 FastAPI `on_event` 弃用提示，与本次静态首页实现无关。

### 静态契约

- HTMLParser：通过。
- JS 所需 27 个 DOM ID：全部存在。
- ARIA：5 个 `role="tab"`、3 个 `role="tabpanel"`。
- 首页、CSS、JS、`GET /api/tasks`：均实测 HTTP 200。

### 浏览器实测

桌面 Chrome，视口 1280×621：

- 侧栏：232×621。
- 导入卡：792px 宽，居中位于主内容区。
- 文档 `scrollWidth` 1265，小于视口 1280，无横向溢出。
- 初始任务列表来自真实 API，返回 0 个任务时显示真实空状态。
- 上传、链接、录制 Tab 可切换；空链接显示内联错误；私网链接显示后端拒绝 Toast。

无头 Chrome 移动断点实测：

- Chrome 在该环境的最小 layout viewport 为 500×701，成功触发 `(max-width: 768px)`。
- 侧栏移出画布（x = -280），菜单按钮显示。
- 导入卡缩为内容区宽度，页面无横向溢出。

## 备注

项目目录本身不是 Git 仓库，因此无法执行 commit/status 型 Git 收尾；未创建或修改计划文件。

---

# 阶段 1 实施报告：用户、审核、会话与任务所有权

## 实施范围

严格按计划第 78-97 行实施：多用户账号、管理员审核与密码重置、会话安全、任务 `owner_id` 隔离、统一接口权限检查、迁移兼容与对应测试。未实施阶段 2 及之后功能。

## 主要改动

- `storage.py`
  - 新增并迁移 `users`、`sessions`，规范化邮箱唯一，保存角色、审核状态及强制改密状态。
  - 新库任务表使用 `owner_id TEXT NOT NULL REFERENCES users(id)`。
  - 旧库先增加 `owner_id`，管理员 bootstrap 幂等回填历史 NULL owner，再由 INSERT/UPDATE 触发器禁止产生新 NULL。
  - owner 索引在加列后创建，旧 schema 可安全、重复执行迁移。
  - `create_task` 在应用层同步拒绝缺失 owner。
- `auth.py` / `app.py`
  - 密码使用 PBKDF2-SHA256 加盐哈希；session 仅保存随机 token 的 SHA-256 哈希。
  - Cookie 使用 HttpOnly、SameSite=Lax，并在 TLS 环境启用 Secure。
  - 注册用户默认为 pending；pending、rejected、disabled 不能进入任务 API。
  - 管理员可审批、拒绝、禁用和重置临时密码；临时密码登录后必须改密。
  - 登录、注册具备基础速率限制与统一错误响应。
  - 列表、详情、媒体 Range、导出、编辑、总结、问答、重试、删除统一执行 owner 校验；越权返回一致的不可见响应。
  - 禁用用户和退出登录均使旧 session 失效。
- `static/login.html`、`static/index.html`、`static/app.js`
  - 接入登录、注册、强制改密、退出及当前用户状态。
- `test_backend.py`
  - 增加 A/B/admin 全链路权限隔离、审核/禁用/重置密码、旧库迁移、秘密不明文、会话撤销及 20 账号边界测试。

## 迁移兼容性

- 迁移可对旧 tasks schema 重复运行，不会因 owner 索引早于加列而启动失败。
- 旧任务统一归属 bootstrap 管理员；管理员已存在时仍会幂等回填。
- 新数据库由列级 `NOT NULL` 强制 owner；旧 SQLite 表由数据库触发器提供等效的后续写入约束。
- 数据库迁移前仍建议备份 `data/app.db`；历史任务归属管理员是已确定的兼容策略，不做自动用户推断。

## 验收证据

```text
Ran 12 tests in 0.729s
OK
compileall_ok= True
```

自动化覆盖：

- A 的任务不出现在 B 的列表。
- B 对 A 的详情、媒体 Range、导出、编辑、总结、问答、重试、删除均无法访问，且数据及文件不变。
- pending/disabled 不可查看或创建任务，approved 可以。
- 管理员审批、禁用、临时密码重置及首次强制改密通过。
- 数据库无明文密码、无明文 session token；退出及禁用后旧 session 无效。
- 20 个 approved 账号可分别建立有效会话；第 21 个注册被账号上限拒绝。
- 真实旧 schema 可重复迁移、历史 owner 被回填，且 raw SQL 再写 NULL owner 会触发 `IntegrityError`。

## 剩余风险

- 当前测试为本机系统 Python 环境；尚未在目标 ARM Ubuntu 服务器执行部署级烟测和并发/CPU 性能测试，这属于后续部署阶段。
- 项目 `.venv` 已失效；应在目标 ARM 环境按锁定依赖重建虚拟环境。
- 目录及上三级均无 `.git`，因此无法生成 Git diff 或提交记录；本次以文件清单、自动测试和编译结果闭环。


---

# 阶段 3 实施报告：YouTube、Bilibili、抖音与本地上传统一接入

## 实施范围

严格限定为 YouTube、Bilibili、抖音三类公开视频链接及既有本地上传。四类入口统一复用现有 SQLite 耐久队列、任务 owner 隔离、worker 租约/重试/排队状态和 CPU Whisper 流程；未新增其他网站支持，未加入 cookies、代理、账号、解密或绕过平台访问控制的能力。

## 主要改动文件

- 新增 `platform_urls.py`：严格按协议、主机、凭据和端口分类 YouTube、Bilibili、抖音 URL，拒绝其他网站和不安全 URL。
- 新增 `platform_downloader.py`：以受控 yt-dlp Python API 处理 YouTube/抖音；执行元数据时长、落盘字节、磁盘余量、任务临时目录、原子发布和失败清理。
- 修改 `app.py`：URL API 仅创建 `youtube`、`bilibili`、`douyin`，保留当前用户 `owner_id`、`pending` 和原 URL；健康检查分别诊断 yt-dlp、ffmpeg、ffprobe、Whisper。
- 修改 `media_pipeline.py`：YouTube/抖音下载后复用现有 ffprobe/Whisper；Bilibili 保留字幕优先、音频回退；本地上传分支保持不变。
- 修改 `requirements.txt`：声明可复现 yt-dlp 依赖。
- 修改 `README.md`、`start_local.sh`、`deploy/video-transcriber.service`：限定产品支持范围，增加依赖预检，并披露平台及 ARM/CPU 风险。
- 修改 `static/index.html`、`static/app.js`：删除“主流网站/任意公开直链”等越界表述，仅展示三平台公开链接及本地上传。
- 新增 `tests/test_platform_urls.py`、`tests/test_platform_downloader.py`。
- 修改 `tests/test_auth_and_limits.py`、`tests/test_backend_pipeline.py`：覆盖三平台 API、owner、鉴权、本地上传、四入口 worker 分派、平台失败状态；将依赖任意公网 URL 的旧夹具替换为受支持平台夹具。

项目目录不含 `.git` 元数据，无法生成可信 Git diff 或提交记录；以上清单由计划影响面、实际文件和聚焦测试交叉核对。

## 行为与安全证据

- URL 分类正例覆盖 YouTube 正式域名/短链、Bilibili 正式域名/短链、抖音正式域名/短链。
- 反例覆盖其他网站、伪后缀域名、URL 凭据、自定义端口、FTP、file URL、非法及空 URL。
- API 测试证明三平台任务保存对应 `source_type`、当前用户 `owner_id`、`pending` 状态和原始 URL；未认证请求被拒绝。
- yt-dlp 网络行为全部使用 mock/fixture；验证未配置 cookies、代理或绕过参数，并覆盖元数据超时长、下载超大小、磁盘不足、安全错误映射、原子发布和失败清理。
- worker 分派覆盖 `upload`、`youtube`、`bilibili`、`douyin`；成功及失败后 owner 不变，平台失败进入安全 `failed` 状态。
- 队列测试继续验证全局排队位置、owner 结果隔离、领取状态和既有耐久队列语义。
- 本地上传回归验证鉴权、owner、`pending`、文件内容一致、成功发布及无 `.part` 残留。

## 可复现验证

### 阶段 3 聚焦回归

```bash
.venv/bin/python -m pytest -q \
  tests/test_platform_urls.py \
  tests/test_platform_downloader.py \
  tests/test_auth_and_limits.py \
  tests/test_backend_pipeline.py \
  tests/test_durable_worker.py
```

结果：`55 passed, 4 warnings in 1.85s`，0 failed。测试名称清单归档于 `../plan_stage3_platform_links/step7_test_names.txt`。

### 全量回归

```bash
.venv/bin/python -m pytest -q
```

结果：`94 passed, 4 warnings in 3.96s`，0 failed。4 条 warning 均为既有 FastAPI `on_event` 弃用提示，不是生产缺陷、测试夹具失败或缺失依赖。

### Python 编译

```bash
files=$(find . -path './.venv' -prune -o -path './data' -prune -o -name '*.py' -type f -print)
.venv/bin/python -m py_compile $files
```

结果：`compiled_python_files=33`，exit 0。

## 兼容性与迁移

- 未修改 SQLite tasks schema，不需要新增数据库迁移。
- `source_type` 仅新增 `youtube`、`douyin`，并继续使用既有 `bilibili`、`upload`；队列表、owner 权限、租约、重试和清理结构不变。
- 既有历史任务和本地上传任务无需转换；原有内部通用下载安全测试保留，但公开 URL API 已收紧为三平台白名单。
- 部署环境必须按更新后的 `requirements.txt` 重建或更新虚拟环境，并安装可执行的 ffmpeg/ffprobe。

## 目标 ARM Ubuntu 服务器仍需实测的风险

- 尚未在目标 2 核、12GB ARM Ubuntu 主机用真实公开视频执行端到端下载、探测与 CPU Whisper 性能测试。
- YouTube/抖音提取规则会随平台变化；yt-dlp 版本兼容性需在部署时验证，并按常规维护升级，不能承诺永久稳定。
- 出口 IP、地区、平台限流、登录/年龄/人机验证、私有或下架内容可能导致公开提取失败；系统只应明确报错，不绕过平台限制。
- 需分别使用一个 YouTube、Bilibili、抖音公开样本及一个本地上传样本，记录下载成功率、端到端耗时、峰值 RSS、CPU、临时磁盘和失败清理。
- 2 核 ARM 的主要瓶颈预计仍为 CPU Whisper；生产默认应保持保守 worker 数，并根据目标机实测决定是否高于 1，而不是仅依据系统允许的最大 3 worker。
- 4GB/4小时是管理员可调默认值而非不可放宽硬封顶；目标机需结合磁盘、内存和处理时长验证实际配置。
