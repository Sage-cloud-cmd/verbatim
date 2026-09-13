/**
 * className 拼接。
 *
 * CSS Modules 的类型是索引签名，配合 tsconfig 的 noUncheckedIndexedAccess，
 * 每个 `styles.x` 都是 `string | undefined`；直接塞进模板字符串会渲染出
 * 字面量 "undefined"。这个函数负责把 falsy 项过滤掉。
 */
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
}
