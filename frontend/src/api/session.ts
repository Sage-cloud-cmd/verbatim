/** 当前登录用户与会话。 */
import { api } from "./client";

export interface CurrentUser {
  id: string;
  email: string;
  role: "user" | "admin";
  status: string;
  must_change_password: boolean;
  retention_days: number | null;
  created_at: string | null;
  approved_at: string | null;
}

export function fetchMe(signal?: AbortSignal): Promise<CurrentUser> {
  return api<CurrentUser>("/api/me", { silent401: true, ...(signal ? { signal } : {}) });
}

export function logout(): Promise<void> {
  return api<void>("/api/logout", { method: "POST" });
}
