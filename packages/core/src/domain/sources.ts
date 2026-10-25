// What Verbatim can take a link to, in the words people are told when it cannot. The web page
// makes 「浏览器扩展」 and 「先录屏再上传」 in these sentences links to the guides.

/** Nothing in what was sent looks like a link. */
export const NO_LINK = "没有找到链接。请粘贴视频链接，或包含链接的分享文字。";

/**
 * A link Verbatim cannot take (小红书, 快手, a page that is not one video…): what it can take,
 * and the way round for everything else.
 */
export const UNSUPPORTED_LINK =
  "不支持这个链接。能直接提交的是 B 站视频、抖音作品和公开的音视频文件链接；小鹅通、YouTube、学丞的视频要在电脑上用 Verbatim 浏览器扩展导入。其他网站（小红书、快手等）的视频，可以下载下来上传，或者先录屏再上传。";
