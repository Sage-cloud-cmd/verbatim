import { expect, test } from "bun:test";
import type { Credentials } from "@verbatim/core";
import type { CallPolicy } from "../net/http";
import { upload } from "./dashscope";

const DS = "https://dashscope.aliyuncs.com";
const OSS = "https://dashscope-file-mgr.oss-cn-beijing.aliyuncs.com";
const credentials: Credentials = {
  provider: "dashscope",
  baseUrl: null,
  model: "qwen-audio-3.0-asr-flash",
  apiKey: "sk-test-key-for-fakes",
};
const policy: CallPolicy = {
  attempts: 3,
  delaysMs: [0, 0],
  headersMs: 1_000,
  idleMs: 1_000,
  deadline: () => Date.now() + 5_000,
  maxBytes: 1024,
};

test("an upload whose answer is lost is sent again under a new name, which OSS accepts", async () => {
  // OSS as 百炼's policy sets it up: an object name can be written once, never overwritten.
  const stored: string[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(`${DS}/api/v1/uploads?`)) {
      return Response.json({
        data: {
          policy: "p",
          signature: "s",
          upload_dir: "dashscope-instant/abc",
          upload_host: OSS,
          oss_access_key_id: "id",
          x_oss_object_acl: "private",
          x_oss_forbid_overwrite: "true",
        },
      });
    }
    const form = init?.body;
    const key = form instanceof FormData ? String(form.get("key")) : "";
    if (stored.includes(key)) {
      return new Response("<Error><Code>FileAlreadyExists</Code></Error>", { status: 409 });
    }
    stored.push(key);
    // The first object is stored, but the connection drops before the answer arrives.
    if (stored.length === 1) throw new TypeError("socket closed");
    return new Response("");
  }) as unknown as typeof globalThis.fetch;

  const address = await upload(
    { fetch, userAgent: "test" },
    credentials,
    credentials.model,
    new Uint8Array(1_000),
    "mp3",
    policy,
    new AbortController().signal,
  );
  expect(stored).toHaveLength(2);
  // What is recognised is the object the successful attempt stored.
  expect(address).toBe(`oss://${stored[1]}`);
});
