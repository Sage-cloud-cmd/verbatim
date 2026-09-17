import { api } from "./client";

export interface AsrFallback { provider: string; kind: string }
export interface AsrAlert extends AsrFallback {
  code: string | number;
  first_at: string;
  last_at: string;
  affected: number;
}
export interface AsrEvent {
  task_id: string;
  own: boolean;
  title: string;
  finished_at: string;
  engine: string;
  fallbacks: AsrFallback[];
}
export interface Notifications { alerts: AsrAlert[]; events: AsrEvent[]; unread: number }
export function fetchNotifications(signal?: AbortSignal): Promise<Notifications> {
  return api("/api/admin/notifications", { signal, silent401: true });
}
export function readNotifications(): Promise<{ unread: number }> {
  return api("/api/admin/notifications/read", { method: "POST" });
}
