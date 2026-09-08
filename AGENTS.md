# VideoTranscriber 仓库协作规则

## 当前阶段

- 产品正在重新规划。旧项目介绍、交接、视觉规范和历史方案文档已由用户主动删除。
- 当前代码只代表现有实现，不代表最终产品定位、视觉方向或未来路线。
- 不得从旧对话、记忆、截图或已删除文档中恢复并强加过去的产品与视觉定案。
- 产品、视觉和路线以用户当前明确要求为准。正式集成前先确认方向。
- 除非用户明确要求，不要新建项目介绍、规划、交接或视觉规范文档。

## 协作方式

- 使用中文，结论先行；明确区分已验证、推断和未验证。
- 用户可以只描述“哪里不舒服”。将感受翻译成布局、层级、比例、密度和交互问题，不要求用户先掌握设计术语。
- 视觉重构按“确定方向 → 效果图 → 独立最小原型 → 真实浏览器验证 → 用户确认后正式集成”推进。
- 未经用户确认，不把效果图、独立原型或历史参考图当成正式视觉定案。

## 视觉来源优先级

- 用户明确指定的目标图是视觉决策的最高依据。现有代码、生产截图和旧原型默认只用于核对真实功能与内容，不得反过来覆盖目标图的页面类型、构图、层级、密度、字体比例、留白、材质或视觉符号。
- 用户说“方向对了，内容错了”时，必须冻结目标图的视觉系统，只替换错误的产品对象、文案和状态；不得把首页改成详情页、把营销页改成工作台，或用现有页面结构重新解释目标图。
- 不得把一张图的“气质”与另一张图的结构混合后称为延续原方向。若视觉参考与当前功能结构冲突，先输出内容映射和冲突点，得到用户确认后再生成视觉稿。
- 未经用户明确确认，不得把当前生产页面、真实详情页或任何历史候选稿称为视觉 North Star。
- `design.md`、`static/brand-spec.md`、`static/videotranscriber-detail-redesign-plan.md`、`redesign_plan_checkpoint.md` 只可作为待审计材料；除非用户在当前任务中点名，否则不得作为现行视觉规则或生成依据。

## 当前运行结构

- Web 入口是 `videotranscriber/web/application.py`，转录执行进程是 `videotranscriber/jobs/transcription_worker.py`。两者是独立进程；后端相关修改后要同时重启。
- 本地入口默认是 `http://127.0.0.1:8765`，统一通过 `bash start_local.sh` 启动。
- Web 版本读取 `videotranscriber/web/application.py` 顶部的 `VERSION`；扩展版本读取 `extension/manifest.json`，不要在文档中写死快照值。
- `TRANSCRIBE_WORKERS` 只允许 `1..3`，默认值以当前代码和启动脚本为准。
- `QUEUE_LIMIT`、每用户活动任务限制、排队位次和 worker 领取顺序必须保持一致；修改队列逻辑时同时检查 Web 应用、`videotranscriber/infrastructure/storage.py`、转录 worker 和相关测试。
- 前端源码在 `frontend/`，`static/app/` 是 Vite 构建产物且必须入库（服务器上没有 Node，不会在部署时构建）；正式路径是 `/`、`/tasks/{id}`、`/login`、`/admin`，`/next/*` 只是 302 兼容跳转。

## 目录与文件放置规则

- 项目根目录只保留仓库级说明、配置和启动入口，例如 `AGENTS.md`、`CLAUDE.md`、`requirements.txt`、`pytest.ini`、`conftest.py`、`start_local.sh`；不要再把 Python 业务模块或测试文件放到根目录。
- `videotranscriber/api/routes/` 放 HTTP 路由和请求适配，职责类似 Java 的 Controller；这里只做参数、权限、状态码和调用编排，不直接写 SQL 或第三方平台实现。
- `videotranscriber/api/schemas.py` 放 Pydantic 请求/响应模型；纯业务对象和不依赖框架的规则放 `videotranscriber/domain/`。
- `videotranscriber/services/` 放用例与业务流程，职责类似 Service；不要依赖 FastAPI 的 `Request`、`Response` 或路由装饰器。
- `videotranscriber/repositories/` 按功能放数据访问边界；数据库连接、表结构、文件路径和运行环境实现放 `videotranscriber/infrastructure/`。
- `videotranscriber/integrations/` 放 B 站、抖音、小鹅通和其他外部平台适配；后台执行进程和任务消费入口放 `videotranscriber/jobs/`。
- `videotranscriber/web/` 只负责应用组装、中间件、生命周期和静态页面服务；新功能不要继续堆进 `web/application.py`，应先放入对应层，再由入口组装。
- 页面源码放 `frontend/`，构建产物放 `static/app/`，Chrome 扩展放 `extension/`，测试放 `tests/`，维护工具放 `scripts/`，部署资料放 `deploy/`；运行数据与生成物分别留在 `data/`、`artifacts/`、`dist/`、`archive/`，不要与源码混放。
- 测试文件应按被测职责命名并放在 `tests/`；一个功能跨越多层时拆分实现，不要为了少建文件把路由、业务逻辑和数据访问写在同一个模块。
- 移动或新增入口文件时，同步更新 import、启动脚本、部署配置、相关测试以及本节；最后确认 `AGENTS.md` 与 `CLAUDE.md` 内容一致。

## 数据与安全边界

- 不读取、展示或输出 `.env`、`.env.local`、API Key、Cookie、导入令牌、签名媒体地址或 DRM 密钥。
- 不对真实 `data/` 目录运行测试，不删除或覆盖用户数据库、媒体、转录和导出文件。
- `conftest.py` 必须继续把测试数据目录强制改写为临时目录并 fail-closed 校验；不得弱化为 `setdefault`。
- 当前实现不在服务端抓取 YouTube 媒体；抖音和小鹅通的临时媒体信息不得写入数据库、日志或文档。若用户重新规划这些路线，必须先单独做隐私与安全评审。
- Chrome 扩展当前不申请 `cookies`、`tabCapture`、`offscreen`。增加高权限前必须取得用户明确同意并说明风险。
- 当前 SSRF 防护有 Clash Fake-IP 兼容要求。修改 URL 校验前先阅读 `videotranscriber/services/transcription.py` 的现行实现和相关安全测试，不要只凭通用模板重写。

## 修改纪律

- 开始前检查当前文件、运行状态和测试，不依赖旧待办或旧版本数字。
- 工作区可能包含用户修改，也可能不是 Git 仓库；不要假定可以回滚，不覆盖无关改动。
- 使用最小范围修改。安装依赖、批量改写、删除数据、修改部署或扩大外部权限前先说明方案。
- `deploy/DEPLOY.md` 和 `extension/README.md` 只是保留下来的运行资料，不是产品、视觉或路线的权威来源；使用前应核对代码现状。

## 测试范围（防止测试过头）

- 只为「改错了会静默出问题」的东西写测试：契约、边界、状态机、数据与安全约束、修好的缺陷。
- 不为可逆小改动写测试：改文案、调间距/时长/字号、换图标、加注释、纯样式微调、重命名局部变量。
- 断言行为，不断言源码字面量。不要写「某个字符串出现在某个源文件里」这类测试；实现换个写法就红，改坏了反而不红。
- 一条新断言值不值得留下，用突变检查判断：把实现改坏，测试必须红；改不红就删掉这条断言，不要留着凑数。
- 测试通过之后，没有新改动、没有新失败、没有新疑点，就不准再扩大范围或重跑套件。收工。

## 验证

```bash
bash start_local.sh --check
.venv/bin/python -m pytest -q
node --test extension/tests/*.test.js
curl -fsS http://127.0.0.1:8765/api/health
```

- 修改 JavaScript 后，对相关文件执行 `node --check`。
- 修改后端后重启 Web 与 worker，再检查 `/api/health`。
- 修改扩展后需要在 `chrome://extensions` 重新加载，磁盘版本变化不等于浏览器已经生效。
- 涉及页面、播放器、响应式或动效时，必须在真实浏览器验证主要流程，并分别列出已验证与未验证事项。
- 不在文档中固定测试数量、运行时间、部署状态或待办清单；这些信息容易过期，应以当前执行结果为准。

## 两份代理说明

`AGENTS.md` 与 `CLAUDE.md` 应保持相同内容。更新规则时同步修改，避免不同代理读取到互相冲突的项目状态。
