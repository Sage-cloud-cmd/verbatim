import { expect, test } from "bun:test";
import type { Credentials } from "@verbatim/core";
import { VENDORS } from "@verbatim/core";
import { DASHSCOPE_ASR_MODEL } from "../asr/dashscope";
import { openAiBase, providerLabel, versionedBase } from "./endpoints";

const credentials = (provider: Credentials["provider"], baseUrl: string | null): Credentials => ({
  provider,
  baseUrl,
  model: "m",
  apiKey: "sk-test-0000000000",
});

test("every listed vendor's address is one the server accepts and calls as it stands", () => {
  for (const vendor of VENDORS) {
    if (vendor.baseUrl === null) continue;
    const typed = credentials(vendor.provider, vendor.baseUrl);
    expect(openAiBase(typed, "llm")).toBe(vendor.baseUrl);
    // Nothing is appended when its model list is missing: the address is already the API.
    expect([vendor.id, versionedBase(typed, vendor.baseUrl)]).toEqual([vendor.id, null]);
  }
});

test("百炼's speech slot starts from the one model its speech API takes", () => {
  const dashscope = VENDORS.find((vendor) => vendor.provider === "dashscope");
  expect(dashscope?.model?.asr).toBe(DASHSCOPE_ASR_MODEL);
});

test("failures name a listed vendor by name and any other typed address as 接口", () => {
  expect(providerLabel(credentials("dashscope", null))).toBe("百炼");
  expect(providerLabel(credentials("openai_compatible", "https://api.deepseek.com/v1"))).toBe(
    "DeepSeek",
  );
  expect(providerLabel(credentials("openai_compatible", "https://api.example.com/v1"))).toBe(
    "接口",
  );
  // A vendor's dedicated address is still that vendor speaking.
  expect(
    providerLabel(
      credentials("openai_compatible", "https://llm-abc.cn-beijing.maas.aliyuncs.com/v1"),
    ),
  ).toBe("阿里云百炼");
});
