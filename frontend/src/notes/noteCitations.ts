/**
 * 一处内容只留一个时间戳。
 *
 * 模型会把一条结论的**全部证据**并排列出来：`…痛点 [00:00] [00:18]。` 甚至三个。
 * 提示词那边已经改成「只标一个，取这条内容开始的那一刻」（见 services/content.py
 * 的 _NOTES_RULES 第 5 条），但两件事决定了渲染这边还要再收一次：
 *   · 模型不是每次都听话；
 *   · **已经生成好的笔记不会自己变**——用户不该为了看懂时间戳去重新生成一遍。
 *
 * 收的规则很窄：只合并**连续**的那一串（中间除了空白没有别的东西），留最前面
 * 那个。隔着文字的两个时间戳是两条不同的线索，一个都不动。
 */
import type { InlineToken } from "../chat/markdown";

function blank(token: InlineToken): boolean {
  return token.kind === "text" && token.text.trim() === "";
}

export function collapseCitations(tokens: readonly InlineToken[]): InlineToken[] {
  const out: InlineToken[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    if (token.kind === "strong") {
      out.push({ kind: "strong", tokens: collapseCitations(token.tokens) });
      continue;
    }
    if (token.kind !== "time") {
      out.push(token);
      continue;
    }
    // 留下这一个，然后把紧跟其后的「空白 + 时间戳」整串吃掉。
    out.push(token);
    let ahead = index + 1;
    while (ahead < tokens.length) {
      let probe = ahead;
      while (probe < tokens.length && blank(tokens[probe]!)) probe += 1;
      if (probe >= tokens.length || tokens[probe]!.kind !== "time") break;
      ahead = probe + 1;
    }
    index = ahead - 1;
  }
  return out;
}
