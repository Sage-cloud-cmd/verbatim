import { useEffect } from "react";
import { Navigate } from "react-router";

import { ApiError, loginUrl } from "../api/client";
import { AdminPage } from "./AdminPage";
import { useMe } from "./useAdminData";

/**
 * 站内跳到 /admin 时服务端不再经手，这里补上与中间件一致的那道站长门：
 * 非站长回工作台，会话失效去登录页。数据接口本身仍由服务端 403 把关。
 */
export function AdminRoute() {
  const me = useMe();
  const unauthorized = me.error instanceof ApiError && me.error.status === 401;
  useEffect(() => {
    if (unauthorized) window.location.assign(loginUrl());
  }, [unauthorized]);

  if (me.isPending || unauthorized) return null;
  if (me.data?.role !== "admin") return <Navigate to="/" replace />;
  return <AdminPage />;
}
