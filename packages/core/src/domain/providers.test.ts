import { expect, test } from "bun:test";
import { keySource, typedBaseUrl, VENDORS, vendorOf, vendorsFor } from "./providers";

const stored = { provider: "openai_compatible" as const, baseUrl: "https://api.example.com/v1" };

test("a stored key is reused only while provider and base URL are unchanged", () => {
  const draft = { provider: "openai_compatible" as const, baseUrl: "https://api.example.com/v1/" };
  expect(keySource(stored, draft)).toBe("stored");
  expect(() => keySource(stored, { ...draft, baseUrl: "https://evil.example.com/v1" })).toThrow();
  expect(() => keySource(stored, { provider: "siliconflow", baseUrl: null })).toThrow();
  expect(() => keySource(null, draft)).toThrow();
  expect(keySource(null, { ...draft, apiKey: "sk-new" })).toBe("draft");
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
