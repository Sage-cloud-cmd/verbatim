/**
 * 与 Chrome 扩展之间的 postMessage 通道。
 *
 * **这个 hook 必须挂在页面层，不能挂在弹窗里。** 扩展的 `pair.js` 在
 * `document_idle` 就往页面发 `VT_EXTENSION_PRESENT`——那一刻工作台刚渲染完，
 * 而「浏览器扩展」弹窗还没有被打开过、组件根本没挂载。监听器写在弹窗里，
 * 用户打开弹窗时看到的永远是「未安装」，哪怕扩展就装着。老页面把监听挂在
 * `window` 上（app.js 顶层）是对的，这里保留同一个位置，只是换成 React 的写法。
 *
 * 安全：
 *   · **必须**校验 `event.source === window`。这个 window 上还有别的
 *     postMessage 通道（抖音 / 小鹅通导入桥接），而 iframe 与其他窗口也能往
 *     这里发消息；不校验来源就等于让任何嵌入方伪造「已连接」。
 *   · 发消息一律带**显式的** `location.origin` 作为 targetOrigin，不用 `"*"`。
 *   · 令牌只从 `postMessage` 出去一次，不进 toast、错误文案、console 或 URL。
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { useToast } from "../components/Toast";
import { issueImportToken } from "../api/importToken";
import {
  NOT_INSTALLED_MESSAGE,
  NO_ANSWER_MESSAGE,
  PAIR_FAILED_MESSAGE,
  PAIR_SUCCESS_MESSAGE,
  PAIR_TIMEOUT_MS,
  reduceExtensionMessage,
  type ExtensionFacts,
} from "../dialogs/extensionState";

export interface ExtensionBridge extends ExtensionFacts {
  /** 「一键连接」。返回的 Promise 在**令牌发出去之后**就 resolve，不等扩展回应。 */
  pair: () => Promise<void>;
  /** 超时或未安装时的那一句提示；连上了会被清掉。 */
  warning: string | null;
  clearWarning: () => void;
  /** 再问扩展一次「你在吗、配好了吗」。打开弹窗时用，不需要用户重连。 */
  refresh: () => void;
}

export function useExtensionBridge(): ExtensionBridge {
  const [facts, setFacts] = useState<ExtensionFacts>({ present: false, paired: false });
  const [warning, setWarning] = useState<string | null>(null);
  const answered = useRef(false);
  const toast = useToast();

  // facts 放一份 ref：归约要读「当前事实」，但监听器只注册一次。
  const factsRef = useRef(facts);
  factsRef.current = facts;

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // 来源校验在最前面。少了这一行，任何嵌入本页的第三方都能伪造「已连接」。
      if (event.source !== window) return;
      const next = reduceExtensionMessage(factsRef.current, event.data);
      if (!next) return;
      factsRef.current = next.facts;
      setFacts(next.facts);
      if (!next.answered) {
        // 迟到的 PRESENT（带 paired）同样算回应：它证明扩展活着且已配好。
        if (next.facts.paired) {
          answered.current = true;
          setWarning(null);
        }
        return;
      }
      answered.current = true;
      if (next.ok) {
        // 迟到的成功必须把那条「没有回应」的警告清掉，否则页面同时显示
        // 「已连接」和「扩展没有回应」，用户不知道该信哪一个。
        setWarning(null);
        toast.success(PAIR_SUCCESS_MESSAGE);
      } else {
        setWarning(PAIR_FAILED_MESSAGE);
        toast.error(PAIR_FAILED_MESSAGE);
      }
    };
    window.addEventListener("message", onMessage);
    // 挂上监听之后**主动问一次**。扩展的主动上报只发生在 document_idle 那一刻:
    // 页面若错过那一下(这个 effect 还没跑、单页路由切换、扩展是在页面之后才被
    // 重新加载的),就再也没有第二次机会——用户明明连着,界面却一直写「未连接」,
    // 只能再点一次「一键连接」。这条 ping 让状态可以随时重新校准；
    // 老版本扩展不认识它,不回话也不会更糟。
    window.postMessage({ type: "VT_EXTENSION_PING" }, window.location.origin);
    return () => window.removeEventListener("message", onMessage);
  }, [toast]);

  /** 让界面在需要时(比如打开「浏览器扩展」弹窗)再校准一次状态。 */
  const refresh = useCallback(() => {
    window.postMessage({ type: "VT_EXTENSION_PING" }, window.location.origin);
  }, []);

  const pair = useCallback(async () => {
    if (!factsRef.current.present) {
      setWarning(NOT_INSTALLED_MESSAGE);
      // 提示里没有令牌，也不会有：这条路径根本没去签发。
      toast.error("没检测到扩展", "请先加载或重载扩展，再刷新本页");
      return;
    }
    answered.current = false;
    setWarning(null);
    const { token } = await issueImportToken();
    // targetOrigin 写死本站源：`"*"` 会把令牌广播给任何监听者。
    window.postMessage({ type: "VT_PAIR_EXTENSION", token, base: window.location.origin }, window.location.origin);
    window.setTimeout(() => {
      if (!answered.current) setWarning(NO_ANSWER_MESSAGE);
    }, PAIR_TIMEOUT_MS);
  }, [toast]);

  const clearWarning = useCallback(() => setWarning(null), []);

  return { ...facts, pair, warning, clearWarning, refresh };
}
