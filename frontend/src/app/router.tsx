import { useLayoutEffect } from "react";
import {
  createBrowserRouter,
  Navigate,
  Outlet,
  ScrollRestoration,
  useMatches,
  useRouteError,
  type RouteObject,
} from "react-router";

import styles from "./app.module.css";
import { useRecordVisits } from "./navigation";

/**
 * 单页应用的路由表。四条地址与服务端 static_site.py 里那四条一一对应：
 * 直接打开或刷新时服务端先过一遍鉴权再返回同一个外壳，站内切换则由这里接手。
 *
 * 每页按路由拆包（lazy），首屏只下载当前这一页；普通会员永远拿不到后台的代码。
 */

const SITE = "Video Transcriber";
const RELOAD_FLAG = "vt-chunk-reload";

interface RouteHandle {
  title: string;
}

/**
 * 发布新版本后，还开着的旧标签页再切页时，要的是旧文件名的分包——服务器上已经
 * 没有了，动态 import 会失败。这时整页刷新一次拿新版本；只刷一次，避免真坏了
 * 的时候无限重载。
 */
async function loadPage<T>(loader: () => Promise<T>): Promise<T> {
  try {
    const module = await loader();
    try {
      sessionStorage.removeItem(RELOAD_FLAG);
    } catch {
      /* 隐私模式下 sessionStorage 可能不可用，不影响正常加载 */
    }
    return module;
  } catch (error) {
    let reloaded = true;
    try {
      reloaded = sessionStorage.getItem(RELOAD_FLAG) === "1";
      if (!reloaded) sessionStorage.setItem(RELOAD_FLAG, "1");
    } catch {
      /* 拿不到标记就不自动刷新，交给错误页 */
    }
    if (!reloaded) {
      window.location.reload();
      return new Promise<T>(() => {});
    }
    throw error;
  }
}

function RootLayout() {
  useRecordVisits();
  const matches = useMatches();
  const handle = [...matches].reverse().find((match) => (match.handle as RouteHandle | undefined)?.title)
    ?.handle as RouteHandle | undefined;
  const title = handle?.title ?? SITE;
  // layout effect：先于页面组件自己的 effect 执行。详情页拿到任务后会把标题改成
  // 任务名，这里若晚一步就会把它盖回「任务详情」。
  useLayoutEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <>
      <Outlet />
      <ScrollRestoration />
    </>
  );
}

function RouteError() {
  const error = useRouteError();
  const message = error instanceof Error ? error.message : "页面加载失败";
  return (
    <div className={styles.errorPage}>
      <div className={styles.errorCard} role="alert">
        <h1 className={styles.errorTitle}>页面没能打开</h1>
        <p className={styles.errorMessage}>{message}</p>
        <div className={styles.errorActions}>
          <button type="button" className={styles.errorButton} onClick={() => window.location.reload()}>
            重新加载
          </button>
          <a className={styles.errorButton} href="/">
            回到工作台
          </a>
        </div>
      </div>
    </div>
  );
}

export const routes: RouteObject[] = [
  {
    Component: RootLayout,
    ErrorBoundary: RouteError,
    HydrateFallback: () => null,
    children: [
      {
        path: "/",
        handle: { title: `工作台 · ${SITE}` } satisfies RouteHandle,
        lazy: async () => {
          const { WorkbenchPage } = await loadPage(() => import("../workbench/WorkbenchPage"));
          return { Component: WorkbenchPage };
        },
      },
      {
        path: "/tasks/:taskId",
        handle: { title: `任务详情 · ${SITE}` } satisfies RouteHandle,
        lazy: async () => {
          const { DetailRoute } = await loadPage(() => import("../detail/DetailRoute"));
          return { Component: DetailRoute };
        },
      },
      {
        path: "/login",
        handle: { title: `登录 · ${SITE}` } satisfies RouteHandle,
        lazy: async () => {
          const { LoginPage } = await loadPage(() => import("../auth/LoginPage"));
          return { Component: LoginPage };
        },
      },
      {
        path: "/admin",
        handle: { title: `管理后台 · ${SITE}` } satisfies RouteHandle,
        lazy: async () => {
          const { AdminRoute } = await loadPage(() => import("../admin/AdminRoute"));
          return { Component: AdminRoute };
        },
      },
      // 服务端只对上面四条返回外壳，这一条只兜站内跳错的情况。
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
];

export const router = createBrowserRouter(routes);
