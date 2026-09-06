import { useState, type ReactNode } from "react";
import { AnimatePresence, m } from "motion/react";

import {
  Button,
  ConfirmAction,
  Dialog,
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  Field,
  Skeleton,
  SkeletonText,
  Spinner,
  StatusBadge,
  Tooltip,
  useToast,
  type TaskStatus,
} from "../components";
import { fadeUp, staggerList } from "../design/motion";
import { useTheme, type ThemePreference } from "../design/theme";
import { useAsyncAction } from "../hooks/useAsyncAction";
import styles from "./KitchenSink.module.css";

/**
 * 组件预览页（Kitchen Sink）——仅开发可见，不进生产构建。
 *
 * 用途：把所有组件的所有状态摆在一页上，供人工与浏览器自动化逐条验证。
 * 这里刻意不做业务页面，也不代表任何页面的最终布局。
 */

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function KitchenSink() {
  return (
    <div className={styles.page}>
      <TopBar />
      <header className={styles.hero}>
        <h1 className={styles.display}>设计系统底座</h1>
        <p className={styles.lede}>
          新粗野：2px 墨线描边、零模糊的硬投影、平涂的配给色、按下会真的压下去。
          这一页只陈列基础件的全部状态，不是任何产品页面的视觉稿。
        </p>
      </header>

      <TokensSection />
      <TypographySection />
      <ButtonSection />
      <AsyncSection />
      <FeedbackSection />
      <OverlaySection />
      <FormSection />
      <StatusSection />
      <LoadingSection />
      <MotionSection />
    </div>
  );
}

function TopBar() {
  const { preference, resolved, setPreference } = useTheme();
  const options: Array<{ value: ThemePreference; label: string }> = [
    { value: "light", label: "亮" },
    { value: "dark", label: "暗" },
    { value: "system", label: "跟随系统" },
  ];
  return (
    <div className={styles.topbar}>
      <div>
        <div className={styles.brand}>Kitchen Sink</div>
        <div className={styles.brandNote} data-testid="resolved-theme">
          当前生效外观：{resolved === "dark" ? "暗色" : "亮色"}
        </div>
      </div>
      <div className={styles.themeSwitch} role="group" aria-label="外观">
        {options.map((option) => (
          <button
            key={option.value}
            type="button"
            className={styles.themeOption}
            aria-pressed={preference === option.value}
            data-testid={`theme-${option.value}`}
            onClick={() => setPreference(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Section({
  title,
  note,
  children,
  id,
}: {
  title: string;
  note: string;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section className={styles.section} {...(id === undefined ? {} : { id })}>
      <h2 className={styles.sectionTitle}>{title}</h2>
      <p className={styles.sectionNote}>{note}</p>
      {children}
    </section>
  );
}

const SURFACE_TOKENS = [
  "--surface-canvas",
  "--surface-canvas-alt",
  "--surface-raised",
  "--surface-sunken",
  "--surface-overlay",
  "--surface-disabled",
];
const BRAND_TOKENS = [
  "--brand-accent",
  "--brand-accent-hover",
  "--brand-accent-active",
  "--brand-soft",
  "--brand-primary",
  "--brand-danger",
];
const STATE_TOKENS = [
  "--state-pending",
  "--state-pending-bg",
  "--state-processing",
  "--state-processing-bg",
  "--state-success",
  "--state-success-bg",
  "--state-failed",
  "--state-failed-bg",
];
const SPACES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const RADII = ["--radius-chip", "--radius-control", "--radius-card", "--radius-panel"];
const SHADOWS = [
  "--shadow-control",
  "--shadow-control-hover",
  "--shadow-control-pressed",
  "--shadow-card",
];

function Swatches({ tokens }: { tokens: string[] }) {
  return (
    <div className={styles.grid}>
      {tokens.map((token) => (
        <div className={styles.swatch} key={token}>
          <div className={styles.chip} style={{ background: `var(${token})` }} />
          <span className={`${styles.swatchName} mono`} data-token={token}>
            {token}
          </span>
        </div>
      ))}
    </div>
  );
}

function TokensSection() {
  return (
    <Section
      title="Token"
      note="所有色值、间距、圆角、投影的唯一来源。任何组件都不许写死色值；状态色集中在 tokens.css 的醒目区块里，两个主题的填充同值。"
    >
      <div className={styles.subhead}>表面</div>
      <Swatches tokens={SURFACE_TOKENS} />
      <div className={styles.subhead}>品牌</div>
      <Swatches tokens={BRAND_TOKENS} />
      <div className={styles.subhead}>状态（填充两个主题同值）</div>
      <Swatches tokens={STATE_TOKENS} />

      <div className={styles.subhead}>间距阶梯（4px 基）</div>
      <div className={styles.stack}>
        {SPACES.map((step) => (
          <div className={styles.row} key={step}>
            <span className={`${styles.typeMeta} mono`}>--space-{step}</span>
            <span className={styles.spaceBar} style={{ width: `var(--space-${step})` }} />
          </div>
        ))}
      </div>

      <div className={styles.subhead}>圆角</div>
      <div className={styles.grid}>
        {RADII.map((token) => (
          <div className={styles.swatch} key={token}>
            <div
              className={styles.chip}
              style={{ borderRadius: `var(${token})`, background: "var(--brand-soft)" }}
            />
            <span className={`${styles.swatchName} mono`}>{token}</span>
          </div>
        ))}
      </div>

      <div className={styles.subhead}>投影（硬投影，零模糊：6 / 4 / 1px）</div>
      <div className={styles.grid}>
        {SHADOWS.map((token) => (
          <div className={styles.swatch} key={token} style={{ background: "var(--surface-canvas)" }}>
            <div className={styles.shadowBox} style={{ boxShadow: `var(${token})` }} />
            <span className={`${styles.swatchName} mono`}>{token}</span>
          </div>
        ))}
      </div>
    </Section>
  );
}

const TYPE_STEPS: Array<{ name: string; sample: string }> = [
  { name: "display", sample: "把长视频变成能读的文字" },
  { name: "title", sample: "最近的任务" },
  { name: "subject", sample: "第 3 次会议纪要.mp4" },
  { name: "body", sample: "正文：转录完成后可以直接编辑、导出或生成摘要。" },
  { name: "support", sample: "辅助说明：单个文件最长 4 小时。" },
  { name: "meta", sample: "元信息：2 分钟前 · 26.4 MB" },
];

function TypographySection() {
  return (
    <Section
      title="字号阶梯"
      note="6 级，已定案。正文下限 13px，次要信息下限 12px，不出现 9–11px。新增级别要先改 token，不许在组件里另写字号。"
    >
      {TYPE_STEPS.map((step) => (
        <div className={styles.typeRow} key={step.name}>
          <span className={`${styles.typeMeta} mono`}>{step.name}</span>
          <span
            style={{
              fontSize: `var(--fs-${step.name})`,
              lineHeight: `var(--lh-${step.name})`,
              letterSpacing: `var(--tr-${step.name})`,
              fontWeight: `var(--fw-${step.name})` as unknown as number,
            }}
          >
            {step.sample}
          </span>
        </div>
      ))}
    </Section>
  );
}

function ButtonSection() {
  const [loading, setLoading] = useState(false);
  const variants = ["primary", "secondary", "ghost", "danger"] as const;
  return (
    <Section
      title="Button"
      note="全站唯一按钮。loading 是内建原语：置位后自动 disabled、显示 spinner、aria-busy=true、cursor: wait。最小点击区 ≥32px，粗指针下 ≥44px。"
    >
      <div className={styles.subhead}>变体 × 尺寸</div>
      <div className={styles.stack}>
        {(["sm", "md", "lg"] as const).map((size) => (
          <div className={styles.row} key={size}>
            <span className={`${styles.typeMeta} mono`}>size={size}</span>
            {variants.map((variant) => (
              <Button key={variant} variant={variant} size={size}>
                {variant}
              </Button>
            ))}
          </div>
        ))}
      </div>

      <div className={styles.subhead}>禁用</div>
      <div className={styles.row}>
        {variants.map((variant) => (
          <Button key={variant} variant={variant} disabled>
            {variant} 禁用
          </Button>
        ))}
      </div>

      <div className={styles.subhead}>Loading（常驻，用于看静态样式）</div>
      <div className={styles.row}>
        {variants.map((variant) => (
          <Button key={variant} variant={variant} loading loadingLabel="处理中…">
            {variant}
          </Button>
        ))}
      </div>

      <div className={styles.subhead}>Loading 开关（用于验证真的被禁用）</div>
      <div className={styles.row}>
        <Button
          variant="primary"
          loading={loading}
          loadingLabel="保存中…"
          data-testid="toggle-loading-target"
          onClick={() => setLoading(true)}
        >
          保存
        </Button>
        <Button
          variant="secondary"
          data-testid="toggle-loading"
          onClick={() => setLoading((value) => !value)}
        >
          切换 loading（当前 {loading ? "开" : "关"}）
        </Button>
      </div>

      <div className={styles.subhead}>图标按钮与整行按钮</div>
      <div className={styles.row}>
        <Tooltip content="这是一个只有图标的按钮">
          <Button variant="secondary" iconOnly aria-label="更多" icon={<DotsIcon />} />
        </Tooltip>
        <Button variant="ghost" iconOnly aria-label="更多" icon={<DotsIcon />} />
        <Button variant="primary" icon={<DotsIcon />}>
          带图标
        </Button>
      </div>
      <div className={styles.subhead}>fullWidth</div>
      <Button variant="secondary" fullWidth>
        整行按钮
      </Button>
    </Section>
  );
}

function AsyncSection() {
  const [runs, setRuns] = useState(0);
  const [clicks, setClicks] = useState(0);
  const action = useAsyncAction(
    async () => {
      await delay(1400);
      setRuns((value) => value + 1);
      return "ok";
    },
    { successMessage: "异步操作完成" },
  );
  const failing = useAsyncAction(async () => {
    await delay(700);
    throw new Error("服务器开小差了（这是演示用的错误）");
  });

  return (
    <Section
      title="useAsyncAction / withBusy"
      note="所有异步按钮的唯一路径。in-flight 期间重复调用直接被丢弃——审计发现老代码有 16 处异步处理器没有防重复保护，管理后台的重置密码连点会发出多个并发危险请求。"
    >
      <div className={styles.row}>
        <Button
          variant="primary"
          loading={action.pending}
          loadingLabel="执行中…"
          data-testid="async-run"
          onClick={() => {
            setClicks((value) => value + 1);
            void action.run();
          }}
        >
          执行 1.4 秒的异步操作
        </Button>
        <span className={styles.readout}>
          点击 <b data-testid="async-clicks">{clicks}</b> 次 · 真正执行{" "}
          <b data-testid="async-runs">{runs}</b> 次
        </span>
      </div>
      <p className={styles.sectionNote}>
        连点这个按钮：点击数会一直涨，执行数只会 +1。按钮被 disabled 之前落进来的重复点击由
        ref 闸门同步挡掉（React 的 state 更新是异步的，光靠 state 挡不住同一帧内的连点）。
      </p>

      <div className={styles.row}>
        <Button
          variant="danger"
          loading={failing.pending}
          data-testid="async-fail"
          onClick={() => void failing.run()}
        >
          触发一个失败
        </Button>
        <span className={styles.dark}>失败会自动转成 error toast，不会变成未捕获的 rejection。</span>
      </div>
    </Section>
  );
}

function FeedbackSection() {
  const toast = useToast();
  return (
    <Section
      title="Toast"
      note="全局唯一结果反馈通道，z-index 2000，高于 Dialog(1000) 与弹出菜单(1100)。有队列（同屏最多 3 条）、进出场动画、悬停暂停倒计时、可手动关闭。"
    >
      <div className={styles.row}>
        <Button data-testid="toast-success" onClick={() => toast.success("导出成功", "文件已保存到本地")}>
          成功
        </Button>
        <Button data-testid="toast-error" onClick={() => toast.error("上传失败", "网络中断，请重试")}>
          失败
        </Button>
        <Button data-testid="toast-warning" onClick={() => toast.warning("队列已满", "请稍后再提交")}>
          警告
        </Button>
        <Button data-testid="toast-info" onClick={() => toast.info("已加入队列")}>
          信息
        </Button>
        <Button
          variant="secondary"
          data-testid="toast-burst"
          onClick={() => {
            for (let index = 1; index <= 5; index += 1) {
              toast.info(`排队第 ${index} 条`, "同屏最多 3 条，其余排队");
            }
          }}
        >
          一次发 5 条（看队列）
        </Button>
        <Button
          variant="ghost"
          data-testid="toast-sticky"
          onClick={() =>
            toast.show({
              title: "不会自动消失",
              description: "duration=0，只能手动关闭",
              variant: "warning",
              duration: 0,
            })
          }
        >
          常驻 toast
        </Button>
      </div>
    </Section>
  );
}

function OverlaySection() {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState("尚未选择");

  return (
    <Section
      title="Dialog / DropdownMenu / ConfirmAction"
      note="焦点陷阱、Esc 关闭、点遮罩关闭、关闭后焦点还原、body 锁滚动全部交给 Radix，不再各写各的。行内二次确认取代原生 confirm()。"
    >
      <div className={styles.subhead}>Dialog</div>
      <div className={styles.row}>
        <Dialog
          open={open}
          onOpenChange={setOpen}
          trigger={
            <Button variant="primary" data-testid="dialog-trigger">
              打开对话框
            </Button>
          }
          title="重命名任务"
          description="焦点会被困在对话框内；按 Esc 或点遮罩关闭后，焦点会回到刚才那个触发按钮。"
          footer={
            <>
              <Button variant="ghost" data-testid="dialog-cancel" onClick={() => setOpen(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                data-testid="dialog-confirm"
                onClick={() => {
                  setOpen(false);
                  toast.success("已重命名", name || "（空标题）");
                }}
              >
                保存
              </Button>
            </>
          }
        >
          <div className={styles.stack}>
            <Field
              label="任务标题"
              value={name}
              onChange={setName}
              placeholder="例如：季度复盘会议"
              hint="Enter 直接保存"
              onSubmit={() => {
                setOpen(false);
                toast.success("已重命名", name || "（空标题）");
              }}
            />
            <div className={styles.row}>
              <Button
                variant="secondary"
                data-testid="dialog-toast"
                onClick={() => toast.info("这条 toast 应当盖在对话框上面")}
              >
                在对话框里发一条 toast
              </Button>
            </div>
          </div>
        </Dialog>

        <Dialog
          trigger={<Button variant="secondary">不可点遮罩关闭</Button>}
          title="正在导出"
          description="dismissible=false：点遮罩不会关，只能用按钮关。用于不能被误关的流程。"
          dismissible={false}
          footer={<Button variant="primary">知道了</Button>}
        />
      </div>

      <div className={styles.subhead}>DropdownMenu</div>
      <div className={styles.row}>
        <DropdownMenu
          trigger={
            <Button variant="secondary" data-testid="menu-trigger">
              导出为…
            </Button>
          }
        >
          <DropdownMenuLabel>纯文本</DropdownMenuLabel>
          <DropdownMenuItem data-testid="menu-item-txt" onSelect={() => setPicked("TXT")}>
            TXT
          </DropdownMenuItem>
          <DropdownMenuItem data-testid="menu-item-md" onSelect={() => setPicked("Markdown")}>
            Markdown
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>字幕</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => setPicked("SRT")}>SRT</DropdownMenuItem>
          <DropdownMenuItem disabled>VTT（暂不可用）</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem danger onSelect={() => setPicked("删除")}>
            删除任务
          </DropdownMenuItem>
        </DropdownMenu>
        <span className={styles.readout}>
          最近选择：<b data-testid="menu-picked">{picked}</b>
        </span>
      </div>

      <div className={styles.subhead}>ConfirmAction（行内二次确认）</div>
      <ConfirmSample />
    </Section>
  );
}

function ConfirmSample() {
  const [deleted, setDeleted] = useState(0);
  return (
    <div className={styles.row}>
      <ConfirmAction
        label="删除任务"
        confirmLabel="确认删除？"
        loadingLabel="删除中…"
        onConfirm={async () => {
          await delay(800);
          setDeleted((value) => value + 1);
        }}
        actionOptions={{ successMessage: "任务已删除" }}
      />
      <ConfirmAction
        label="重置密码"
        confirmLabel="确认重置？"
        variant="secondary"
        timeout={0}
        onConfirm={async () => {
          await delay(600);
        }}
        actionOptions={{ successMessage: "临时密码已发送" }}
      />
      <span className={styles.readout}>
        已执行 <b data-testid="confirm-count">{deleted}</b> 次
      </span>
    </div>
  );
}

function FormSection() {
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [email, setEmail] = useState("bad-address");
  const [submits, setSubmits] = useState(0);

  return (
    <Section
      title="Field"
      note="label 与控件绑定、错误信息走 aria-invalid + aria-describedby、Enter（单行）与 Cmd/Ctrl+Enter（多行）提交，且组字期间按 Enter 不提交。"
    >
      <div className={styles.formGrid}>
        <Field
          label="任务标题"
          value={title}
          onChange={setTitle}
          placeholder="按 Enter 提交"
          hint="试试用中文输入法打字，组字时按 Enter 不应提交"
          onSubmit={() => setSubmits((value) => value + 1)}
          id="kitchen-title"
        />
        <Field
          label="邮箱"
          type="email"
          value={email}
          onChange={setEmail}
          required
          error={email.includes("@") ? undefined : "请输入有效的邮箱地址"}
          id="kitchen-email"
        />
        <Field label="禁用状态" value="不可编辑" onChange={() => {}} disabled id="kitchen-disabled" />
        <Field
          label="备注"
          multiline
          rows={4}
          value={note}
          onChange={setNote}
          placeholder="Cmd/Ctrl + Enter 提交"
          hint="多行输入用 Cmd/Ctrl + Enter 提交"
          onSubmit={() => setSubmits((value) => value + 1)}
          id="kitchen-note"
        />
      </div>
      <div className={styles.subhead}>提交计数</div>
      <span className={styles.readout}>
        已提交 <b data-testid="submit-count">{submits}</b> 次
      </span>
    </Section>
  );
}

const STATUSES: TaskStatus[] = ["pending", "processing", "success", "failed"];

function StatusSection() {
  return (
    <Section
      title="StatusBadge"
      note="对应后端四个枚举。四个状态的图标轮廓互不相同（圆+指针 / 缺口圆弧 / 折线对勾 / 三角警示），不靠颜色区分，色盲与黑白打印下同样可读。色值目前是占位 token。"
    >
      <div className={styles.row}>
        {STATUSES.map((status) => (
          <StatusBadge key={status} status={status} />
        ))}
      </div>
      <div className={styles.subhead}>size=md</div>
      <div className={styles.row}>
        {STATUSES.map((status) => (
          <StatusBadge key={status} status={status} size="md" />
        ))}
      </div>
      <div className={styles.subhead}>去色预览（模拟黑白打印 / 全色盲）</div>
      <div className={styles.row} style={{ filter: "grayscale(1)" }}>
        {STATUSES.map((status) => (
          <StatusBadge key={status} status={status} size="md" />
        ))}
      </div>
    </Section>
  );
}

function LoadingSection() {
  return (
    <Section
      title="Spinner / Skeleton"
      note="Spinner 带 data-motion=essential，在「降低动效」下改为慢速旋转而不是直接停住——转圈是「还在处理」的唯一线索。"
    >
      <div className={styles.row}>
        <Spinner size={14} />
        <Spinner size={16} />
        <Spinner size={20} />
        <Spinner size={28} label="正在加载" />
      </div>
      <div className={styles.subhead}>Skeleton</div>
      <div className={styles.card} aria-busy="true">
        <div className={styles.row} style={{ alignItems: "flex-start" }}>
          <Skeleton shape="circle" width={40} height={40} />
          <div style={{ flex: 1, minWidth: 200 }}>
            <SkeletonText lines={3} />
          </div>
        </div>
        <div style={{ marginTop: "var(--space-4)" }}>
          <Skeleton shape="block" height={96} />
        </div>
      </div>
    </Section>
  );
}

function MotionSection() {
  const [round, setRound] = useState(0);
  const [visible, setVisible] = useState(true);
  return (
    <Section
      title="动效基础设施"
      note="时长与曲线在 tokens.css（CSS 侧）和 design/motion.ts（JS 侧）各存一份且必须一致。全部尊重 prefers-reduced-motion：CSS 侧靠媒体查询，JS 侧靠 MotionConfig reducedMotion=user。数值待 v2 效果图对齐。"
    >
      <div className={styles.row}>
        <Button
          variant="secondary"
          data-testid="motion-replay"
          onClick={() => {
            setVisible(false);
            setRound((value) => value + 1);
            window.setTimeout(() => setVisible(true), 260);
          }}
        >
          重放入场动画
        </Button>
        <span className={styles.dark}>fadeUp + staggerList，弹簧过渡</span>
      </div>
      <div style={{ marginTop: "var(--space-4)" }}>
        <AnimatePresence mode="wait">
          {visible ? (
            <m.ul
              key={round}
              variants={staggerList}
              initial="hidden"
              animate="visible"
              exit="exit"
              style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: "var(--space-2)" }}
            >
              {["季度复盘会议.mp4", "产品访谈 03.m4a", "课程 · 第 7 讲", "客户电话录音"].map(
                (item, index) => (
                  <m.li key={item} variants={fadeUp} className={styles.motionItem}>
                    <StatusBadge status={STATUSES[index % STATUSES.length] ?? "pending"} />
                    <span>{item}</span>
                  </m.li>
                ),
              )}
            </m.ul>
          ) : null}
        </AnimatePresence>
      </div>
    </Section>
  );
}

function DotsIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.4" />
      <circle cx="8" cy="8" r="1.4" />
      <circle cx="12.5" cy="8" r="1.4" />
    </svg>
  );
}
