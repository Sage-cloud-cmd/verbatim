/**
 * 扩展下载地址（`/api/extension/package`）。
 *
 * 扩展包不由本站托管：站长把 ZIP 传到网盘，把分享链接填进站长后台，这里只是
 * 把那条链接取回来给弹窗。所以下载是一个普通的外链 `<a>`，不是本站的接口。
 */
import { api } from "./client";

export interface ExtensionDownload {
  configured: boolean;
  /** 站长填的下载地址。`configured` 为 false 时不存在。 */
  url?: string;
  /** 按钮文案，站长可改，默认「下载扩展包」。 */
  label?: string;
  /** 网盘那份包的版本，站长手填，可能为空。 */
  version?: string;
  /** 一句补充说明（提取码怎么填、装完做什么），可能为空。 */
  note?: string;
}

export function fetchExtensionDownload(signal?: AbortSignal): Promise<ExtensionDownload> {
  return api<ExtensionDownload>("/api/extension/package", {
    silent401: true,
    ...(signal ? { signal } : {}),
  });
}
