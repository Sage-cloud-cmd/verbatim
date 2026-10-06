import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useMemo } from "react";
import { providersQuery } from "../../api/queries";
import { Icon } from "../../components/Icon";
import { currentBrowser } from "../../lib/browser";
import { useExtensionPresence } from "../../lib/useExtension";
import { entries } from "../mobile/mobileGuide";

/** One item's face: its number (a check once done), what to do, and where it leads. */
function Step({
  n,
  done,
  title,
  hint,
  trail = <Icon name="chevron_right" />,
}: {
  /** null: something to know rather than to do, marked with a phone instead of a number. */
  n: number | null;
  /** undefined while not known yet. */
  done: boolean | undefined;
  title: string;
  hint: string;
  trail?: ReactNode;
}) {
  return (
    <>
      <span className="start-mark" aria-hidden="true">
        {done ? <Icon name="check" /> : n === null ? <Icon name="smartphone" /> : n}
      </span>
      <span className="start-text">
        <b>{title}</b>
        <span>{hint}</span>
      </span>
      <span className="start-state">{done ? "已完成" : done === undefined ? null : trail}</span>
    </>
  );
}

/**
 * The empty library's 「开始使用」: keys, the extension, the first video. The first two tick
 * themselves off from the person's settings and from asking the extension. A phone or tablet
 * cannot take the extension: there it is a pointer to the phone page instead, after the to-dos.
 */
export function GettingStarted() {
  const providers = useQuery(providersQuery);
  const { presence } = useExtensionPresence();
  const onPhone = useMemo(() => currentBrowser().mobile, []);
  const keysDone = providers.data?.slots.some((s) => s.slot === "asr_primary");
  const extensionDone = presence === undefined ? undefined : presence !== null;

  return (
    <ol className="start" aria-label="开始使用">
      <li data-done={keysDone === true}>
        <Link to="/settings" hash="providers" className="start-row">
          <Step n={1} done={keysDone} title="填写服务商 Key" hint="语音识别必填，AI 笔记可选" />
        </Link>
      </li>
      {onPhone ? null : (
        <li data-done={extensionDone === true}>
          <Link to="/connect/extension" className="start-row">
            <Step
              n={2}
              done={extensionDone}
              title="安装浏览器扩展"
              hint="小鹅通、YouTube 需要，在电脑上装；B 站、抖音和本地文件不用"
            />
          </Link>
        </li>
      )}
      <li data-done={false}>
        <button
          type="button"
          className="start-row"
          onClick={() => document.getElementById("composer-input")?.focus()}
        >
          <Step
            n={onPhone ? 2 : 3}
            done={false}
            title="粘贴第一个链接或上传文件"
            hint="用最上面的输入框，或点它右边的上传按钮"
          />
        </button>
      </li>
      {onPhone ? (
        <li data-done={false}>
          <Link to="/mobile" className="start-row">
            <Step
              n={null}
              done={false}
              title={entries.gettingStarted.title}
              hint={entries.gettingStarted.hint}
            />
          </Link>
        </li>
      ) : null}
    </ol>
  );
}
