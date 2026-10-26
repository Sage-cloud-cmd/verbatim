import { expect, test } from "bun:test";
import type { ProviderKind, ProviderSlot } from "@verbatim/contract";
import {
  hostOwner,
  keySource,
  speechTiming,
  typedBaseUrl,
  VENDORS,
  vendorOf,
  vendorsFor,
} from "./providers";

type Stored = { provider: ProviderKind; baseUrl: string | null };
const example: Stored = { provider: "openai_compatible", baseUrl: "https://api.example.com/v1" };
const bailian: Stored = { provider: "dashscope", baseUrl: null };
/** One person's slots, as `keySource` asks about them. */
const slots = (stored: Partial<Record<ProviderSlot, Stored>>) => (slot: ProviderSlot) =>
  stored[slot];

test("a stored key is reused only while provider and base URL are unchanged", () => {
  const draft = { provider: "openai_compatible" as const, baseUrl: "https://api.example.com/v1/" };
  const own = slots({ llm: example });
  expect(keySource("llm", draft, own)).toEqual({ from: "stored", slot: "llm" });
  expect(() =>
    keySource("llm", { ...draft, baseUrl: "https://evil.example.com/v1" }, own),
  ).toThrow();
  expect(() => keySource("llm", { provider: "siliconflow", baseUrl: null }, own)).toThrow();
  expect(() => keySource("llm", draft, slots({}))).toThrow();
  expect(keySource("llm", { ...draft, apiKey: "sk-new" }, slots({}))).toEqual({ from: "draft" });
});

test("a key comes from the draft, then the slot itself, then the slot the draft names", () => {
  const draft = { provider: "dashscope" as const, baseUrl: null, keyFrom: "asr_primary" as const };
  const both = slots({ llm: bailian, asr_primary: bailian });
  expect(keySource("llm", { ...draft, apiKey: "sk-typed" }, both)).toEqual({ from: "draft" });
  expect(keySource("llm", draft, both)).toEqual({ from: "stored", slot: "llm" });
  // The slot itself is with somebody else: what it holds is not this vendor's key.
  expect(keySource("llm", draft, slots({ llm: example, asr_primary: bailian }))).toEqual({
    from: "stored",
    slot: "asr_primary",
  });
  expect(keySource("llm", draft, slots({ asr_primary: bailian }))).toEqual({
    from: "stored",
    slot: "asr_primary",
  });
});

test("a key is never borrowed from a slot stored for another vendor or another address", () => {
  const from = { keyFrom: "asr_primary" as const };
  const refused = (draft: Stored, stored: Partial<Record<ProviderSlot, Stored>>) =>
    expect(() => keySource("llm", { ...draft, ...from }, slots(stored))).toThrow("请填写 Key");
  refused(bailian, { asr_primary: { provider: "siliconflow", baseUrl: null } });
  refused({ ...example, baseUrl: "https://evil.example.com/v1" }, { asr_primary: example });
  refused(bailian, {});
  // Only the slot that was named: the others are not searched for a key that fits.
  refused(bailian, { asr_backup: bailian });
  expect(() => keySource("llm", bailian, slots({ asr_primary: bailian }))).toThrow("请填写 Key");
});

test("an address typed without a scheme means https; a typed scheme stays; a non-address is none", () => {
  expect(typedBaseUrl("api.example.com/v1")).toBe("https://api.example.com/v1");
  expect(typedBaseUrl("  api.example.com:8443/v1\t")).toBe("https://api.example.com:8443/v1");
  expect(typedBaseUrl("//api.example.com/v1")).toBe("https://api.example.com/v1");
  expect(typedBaseUrl("http://api.example.com/v1")).toBe("http://api.example.com/v1");
  // Nothing, a scheme alone, two words, and a key pasted into the wrong field.
  for (const typed of ["", "   ", "https://", "api example.com", "sk-0123456789abcdef"]) {
    expect([typed, typedBaseUrl(typed)]).toEqual([typed, null]);
  }
});

test("a listed vendor saves as a fixed kind or as its own https address, nothing in between", () => {
  expect(new Set(VENDORS.map((vendor) => vendor.id)).size).toBe(VENDORS.length);
  for (const vendor of VENDORS) {
    if (vendor.provider !== "openai_compatible") {
      expect([vendor.id, vendor.baseUrl]).toEqual([vendor.id, null]);
      continue;
    }
    // Exactly what the server stores and compares: lower case, no slash at the end, and ending
    // in a version segment so nothing is appended to it.
    expect(vendor.baseUrl).toMatch(/^https:\/\/[a-z0-9.-]+(\/[a-z0-9]+)*\/v\d+$/);
    expect(vendorOf({ provider: "openai_compatible", baseUrl: vendor.baseUrl })).toBe(vendor);
  }
});

test("a setting is recognised as its vendor; a typed address of nobody listed is not", () => {
  const typed = (baseUrl: string | null) => vendorOf({ provider: "openai_compatible", baseUrl });
  expect(vendorOf({ provider: "dashscope", baseUrl: null })?.name).toBe("阿里云百炼");
  expect(vendorOf({ provider: "siliconflow", baseUrl: null })?.id).toBe("siliconflow");
  expect(typed("https://api.deepseek.com/v1/")?.id).toBe("deepseek");
  expect(typed("https://api.example.com/v1")).toBeNull();
  expect(typed("https://api.deepseek.com/v1/extra")).toBeNull();
  expect(typed(null)).toBeNull();
});

test("speech slots only offer vendors that recognise speech", () => {
  const speech = vendorsFor("asr").map((vendor) => vendor.id);
  expect(speech.slice(0, 2)).toEqual(["dashscope", "siliconflow"]);
  expect(speech).not.toContain("deepseek");
  expect(vendorsFor("llm").map((vendor) => vendor.id)).toContain("deepseek");
});

test("a typed address on a vendor's own domain is named after the vendor; anyone else's is not", () => {
  expect(hostOwner("https://llm-abc123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1")).toBe(
    "阿里云百炼",
  );
  expect(hostOwner("https://API.SiliconFlow.cn/v1")).toBe("硅基流动");
  expect(hostOwner("https://ark.cn-shanghai.volces.com/api/v3")).toBe("火山方舟（豆包）");
  // A look-alike host is nobody's.
  expect(hostOwner("https://aliyuncs.com.example.org/v1")).toBeNull();
  expect(hostOwner("https://notaliyuncs.com/v1")).toBeNull();
  expect(hostOwner("not an address")).toBeNull();
  expect(hostOwner(null)).toBeNull();
});

test("the catalog's timing follows the model: OpenAI-style vendors time sentences only with whisper", () => {
  const openai = { provider: "openai_compatible" as const, baseUrl: "https://api.openai.com/v1/" };
  const groq = {
    provider: "openai_compatible" as const,
    baseUrl: "https://api.groq.com/openai/v1",
  };
  expect(speechTiming({ ...openai, model: "whisper-1" })).toBe("sentence");
  expect(speechTiming({ ...openai, model: "gpt-4o-transcribe" })).toBe("estimated");
  expect(speechTiming({ ...groq, model: "whisper-large-v3-turbo" })).toBe("sentence");
  expect(speechTiming({ ...groq, model: "distil-whisper" })).toBe("estimated");
  expect(
    speechTiming({
      provider: "openai_compatible",
      baseUrl: "https://x.example/v1",
      model: "whisper-1",
    }),
  ).toBe("estimated");
  expect(speechTiming({ provider: "dashscope", baseUrl: null, model: "any" })).toBe("word");
  expect(speechTiming({ provider: "siliconflow", baseUrl: null, model: "any" })).toBe("estimated");
});
