import { describe, expect, test } from "bun:test";
import { filterModels } from "./settings";

describe("filterModels", () => {
  const ids = [
    "whisper-1",
    "gpt-4o-mini",
    "FunAudioLLM/SenseVoiceSmall",
    "text-embedding-3-small",
    "gpt-4o-mini",
    "tts-1",
    "deepseek-chat",
    "paraformer-v2",
    "dall-e-3-image",
    42,
    "bad\nid",
    "x".repeat(101),
  ];

  test("speech slots keep speech models, deduplicated and sorted", () => {
    expect(filterModels("asr_primary", ids)).toEqual({
      models: ["FunAudioLLM/SenseVoiceSmall", "paraformer-v2", "whisper-1"],
      filtered: true,
    });
  });

  test("the LLM slot drops embedding, rerank, TTS, whisper/asr, image, video and moderation models", () => {
    const llm = [...ids, "bge-reranker", "omni-moderation", "wan-video", "qwen3-asr"];
    expect(filterModels("llm", llm)).toEqual({
      models: ["FunAudioLLM/SenseVoiceSmall", "deepseek-chat", "gpt-4o-mini", "paraformer-v2"],
      filtered: true,
    });
  });

  test("when nothing fits, every valid id comes back unfiltered", () => {
    expect(filterModels("asr_backup", ["gpt-4o", "claude-3"])).toEqual({
      models: ["claude-3", "gpt-4o"],
      filtered: false,
    });
  });

  test("a list the provider already narrowed is not second-guessed", () => {
    expect(filterModels("asr_primary", ["TeleAI/TeleSpeech", "a"], true)).toEqual({
      models: ["TeleAI/TeleSpeech", "a"],
      filtered: true,
    });
  });

  test("at most 1000 models", () => {
    const many = Array.from({ length: 1_500 }, (_, i) => `chat-${String(i).padStart(4, "0")}`);
    expect(filterModels("llm", many).models).toHaveLength(1_000);
  });
});
