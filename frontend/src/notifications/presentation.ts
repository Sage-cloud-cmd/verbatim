/** Only the model is shown on task pages; failure details belong to admin notices. */
export function asrEngineName(engine?: string, sourceType?: string, subtitleOrigin?: string, model?: string): string {
  switch (engine) {
    case "dashscope": return `阿里百炼 ${model || "qwen-audio-3.0-asr-flash"}`;
    case "openai_compatible": return `${model || "Qwen/Qwen3-ASR-1.7B"}（OpenAI 兼容接口）`;
    case "siliconflow": return `${model || "Qwen/Qwen3-ASR-1.7B"}（OpenAI 兼容接口）`;
    case "sensevoice": return "本地 SenseVoice";
    case "faster-whisper": return "本地 Whisper";
    case "subtitle":
      if (sourceType === "bilibili" && subtitleOrigin === "ai") return "B 站 AI 字幕";
      if (sourceType === "bilibili" && subtitleOrigin === "manual") return "B 站人工字幕";
      return "导入字幕";
    default: return "";
  }
}

export function unreadBadge(unread: number): string | null {
  return unread > 0 ? (unread > 99 ? "99+" : String(unread)) : null;
}

export function providerName(provider: string): string {
  return provider === "dashscope" ? "阿里百炼" : provider === "siliconflow" ? "硅基流动" : provider === "openai_compatible" ? "OpenAI 兼容接口" : "云端识别";
}

export function failureReason(kind: string): string {
  return ({ billing: "余额不足或额度已用完", credential: "Key 无效或没有权限", transient: "临时故障", invalid: "返回异常" } as Record<string, string>)[kind] ?? "返回异常";
}

export function slotName(slot: string): string { return slot === "asr_backup" ? "备用语音识别" : "主用语音识别"; }
export function eventTask(event: { title: string; task_id: string }) {
  return { title: event.title || "未命名任务", href: `/tasks/${encodeURIComponent(event.task_id)}` };
}
