import { expect, test } from "bun:test";
import { keySource } from "./providers";

const stored = { provider: "openai_compatible" as const, baseUrl: "https://api.example.com/v1" };

test("a stored key is reused only while provider and base URL are unchanged", () => {
  const draft = { provider: "openai_compatible" as const, baseUrl: "https://api.example.com/v1/" };
  expect(keySource(stored, draft)).toBe("stored");
  expect(() => keySource(stored, { ...draft, baseUrl: "https://evil.example.com/v1" })).toThrow();
  expect(() => keySource(stored, { provider: "siliconflow", baseUrl: null })).toThrow();
  expect(() => keySource(null, draft)).toThrow();
  expect(keySource(null, { ...draft, apiKey: "sk-new" })).toBe("draft");
});
