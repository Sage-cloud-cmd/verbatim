import { Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { currentBrowser } from "../../lib/browser";
import { entries } from "./mobileGuide";

/**
 * The library hint's sentence about 小鹅通 and YouTube, which the server cannot fetch: on a
 * computer, the extension; on a phone or tablet, which cannot take it, the phone page.
 */
export function ImportHint() {
  const env = useMemo(currentBrowser, []);
  if (!env.mobile)
    return (
      <>
        小鹅通、YouTube 请用<Link to="/connect/extension">浏览器扩展</Link>导入。
      </>
    );
  const { lead, phone, tablet } = entries.composer;
  return (
    <>
      {lead}
      <Link to="/mobile">{env.tablet ? tablet : phone}</Link>。
    </>
  );
}
