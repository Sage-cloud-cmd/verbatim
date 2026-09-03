import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 入口路径必须是绝对路径：Rollup 对相对路径按 cwd 解析，而 Vite 按 root 解析，
// 两者不一致时换个目录执行 npm run build 就会找不到入口。
const page = (name: string): string =>
  decodeURIComponent(new URL(`./frontend/${name}.html`, import.meta.url).pathname);

// 多页构建（MPA）：服务端已有 4 条真实路由（工作台 / 详情 / 登录 / 管理后台），
// 每页各打一个入口，服务端路由一行不用改，也不需要客户端路由去兜 404。
//
// 产物落在 static/app/，由 FastAPI 现成的 /static 挂载直接提供；
// base 必须是 /static/app/，否则 HTML 里的资源路径会指向站点根目录而 404。

// 组件预览页（kitchen sink）只存在于 `npm run dev`，任何构建都产不出它。
//
// 为什么必须靠「构建不出来」而不是靠路由鉴权来挡：static/ 整个目录挂在 /static 下，
// 而 /static/ 在鉴权中间件里是 exempt 的。只要 static/app/kitchen.html 存在，
// 任何人都能匿名访问它——给 /next/kitchen-sink 加登录限制根本挡不住这条路径。
//
// 也刻意不留「用环境变量构建出来」的口子：把 kitchen 入口加进同一次构建会让
// Rollup 把它用到的组件提升进共享的 mount chunk（实测 307 KB → 357 KB），
// 于是即使 kitchen.html 本身没入库，预览页的代码也会混进每个页面的首包。
// 要看组件预览页就跑 `npm run dev`，打开 /static/app/kitchen.html。

export default defineConfig(({ command }) => ({
  root: "frontend",
  base: "/static/app/",
  plugins: [react()],
  build: {
    outDir: "../static/app",
    emptyOutDir: true,
    // 服务器上没有 Node，产物要入库；关掉 sourcemap 以免仓库体积失控。
    sourcemap: false,
    rollupOptions: {
      input: {
        workbench: page("workbench"),
        detail: page("detail"),
        login: page("login"),
        admin: page("admin"),
        ...(command === "serve" ? { kitchen: page("kitchen") } : {}),
      },
    },
  },
}));
