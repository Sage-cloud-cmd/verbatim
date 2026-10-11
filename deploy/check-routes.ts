/**
 * After a release: asks the live site for every contract route without logging in, and checks the
 * API is what answered. Almost every answer is the API's 401, which is fine: who answered is all
 * that matters here. A redirect or an HTML error page means the proxy in front swallowed the
 * route, which nothing run on the Mac can see: `POST /api/uploads` was a 301 from nginx from the
 * first release until 2026-10-10. The two upload routes are sent 2 MB, more than nginx lets
 * through where the upload limit does not apply.
 *
 *   bun deploy/check-routes.ts https://verbatim.0798520.xyz
 */
import { routes } from "../packages/contract/src/routes";

const origin = process.argv[2]?.replace(/\/+$/, "");
if (!origin) {
  console.error("usage: bun deploy/check-routes.ts <site origin>");
  process.exit(2);
}

const UPLOAD_PROBE_BYTES = 2 * 1024 * 1024;

async function ask(route: (typeof routes)[keyof typeof routes]): Promise<string | null> {
  const path = route.path.replace(/:[A-Za-z]+/g, "x");
  const raw = "body" in route && route.body === "raw";
  const body = raw ? new Uint8Array(UPLOAD_PROBE_BYTES) : route.method === "GET" ? undefined : "{}";
  const type = raw ? "application/octet-stream" : "application/json";
  let response: Response;
  try {
    response = await fetch(`${origin}${path}`, {
      method: route.method,
      redirect: "manual",
      headers: body === undefined ? {} : { "Content-Type": type },
      body,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    return `没有回答（${error instanceof Error ? error.message : String(error)}）`;
  }
  const expected = route.access === "public" ? 200 : 401;
  const json = (response.headers.get("content-type") ?? "").startsWith("application/json");
  await response.body?.cancel();
  if (response.status === expected && json) return null;
  const to = response.headers.get("location");
  return `HTTP ${response.status}${to ? ` → ${to}` : ""}${json ? "" : "，不是后台的回答"}`;
}

const failed: string[] = [];
for (const route of Object.values(routes)) {
  const problem = await ask(route);
  if (problem) failed.push(`  ${route.method} ${route.path}：${problem}`);
}
// The page's service worker and the build files it keeps are served by the proxy itself. A
// worker script that came back as the page (or cached for long) would leave browsers on a shell
// that can never update; a missing build file answered with the page would be kept as code.
async function served(path: string, want: { status: number; type?: string; cache?: string }) {
  let response: Response;
  try {
    response = await fetch(`${origin}${path}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    return `没有回答（${error instanceof Error ? error.message : String(error)}）`;
  }
  await response.body?.cancel();
  const type = response.headers.get("content-type") ?? "";
  const cache = response.headers.get("cache-control") ?? "";
  if (response.status !== want.status) return `HTTP ${response.status}，应为 ${want.status}`;
  if (want.type && !type.includes(want.type))
    return `类型是 ${type || "（无）"}，应含 ${want.type}`;
  if (want.cache && !cache.includes(want.cache)) {
    return `Cache-Control 是 ${cache || "（无）"}，应含 ${want.cache}`;
  }
  return null;
}
const files: [string, Parameters<typeof served>[1]][] = [
  ["/sw.js", { status: 200, type: "javascript", cache: "no-cache" }],
  ["/assets/no-such-file.js", { status: 404 }],
];
for (const [path, want] of files) {
  const problem = await served(path, want);
  if (problem) failed.push(`  GET ${path}：${problem}`);
}

if (failed.length > 0) {
  console.error(`这些请求没有得到应有的回答，检查服务器上的 nginx 配置：\n${failed.join("\n")}`);
  process.exit(1);
}
console.log(`${Object.keys(routes).length} 个接口都由后台回答，页面的后台脚本和构建文件的回答也对`);
