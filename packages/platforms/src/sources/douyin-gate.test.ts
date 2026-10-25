import { expect, test } from "bun:test";
import { JobFailure } from "@verbatim/core";
import { sleep } from "../net/http";
import { DouyinGate, DouyinRefused, type GateClock } from "./douyin-gate";

// Nothing here waits: the clock moves only when the gate sleeps on it, or when a test says that
// time went by (`pass`).

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function fakeClock(start = Date.UTC(2026, 9, 6, 12)) {
  let now = start;
  const sleeps: number[] = [];
  const clock: GateClock = {
    now: () => now,
    async sleep(ms, signal) {
      if (signal.aborted) throw new JobFailure("canceled");
      sleeps.push(ms);
      now += ms;
    },
  };
  const pass = (ms: number) => {
    now += ms;
  };
  return { clock, sleeps, pass };
}

const signal = new AbortController().signal;
const answered = async () => "answer";
const refused = async (): Promise<never> => {
  throw new DouyinRefused("HTTP 403");
};

async function failure(promise: Promise<unknown>): Promise<JobFailure> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof JobFailure) return error;
    throw error;
  }
  throw new Error("expected a failure");
}

/** A gate, and a way to send through it that counts what really went out. */
function scene(start?: number) {
  const time = fakeClock(start);
  const logged: string[] = [];
  const gate = new DouyinGate({ clock: time.clock, log: (line) => logged.push(line) });
  const sent = { count: 0 };
  const send = (request: () => Promise<unknown> = answered) =>
    gate.run(signal, () => {
      sent.count += 1;
      return request();
    });
  return { ...time, gate, logged, sent, send };
}

test("requests go out one at a time, four seconds after the one before ended", async () => {
  const { gate, sleeps, pass } = scene();
  const events: string[] = [];
  let answerFirst = () => {};
  const first = gate.run(signal, async () => {
    events.push("first sent");
    await new Promise<void>((resolve) => {
      answerFirst = resolve;
    });
    pass(700);
    events.push("first answered");
    return 1;
  });
  const second = gate.run(signal, async () => {
    events.push("second sent");
    return 2;
  });
  await Bun.sleep(1);
  expect(events).toEqual(["first sent"]);
  answerFirst();
  expect(await Promise.all([first, second])).toEqual([1, 2]);
  expect(events).toEqual(["first sent", "first answered", "second sent"]);
  // Counted from when the first was answered, 0.7 s after it was sent.
  expect(sleeps).toEqual([4_000]);

  pass(3_999);
  await gate.run(signal, answered);
  expect(sleeps).toEqual([4_000, 1]);
  pass(4_000);
  await gate.run(signal, answered);
  expect(sleeps).toEqual([4_000, 1]);
});

test("a caller that gives up while waiting in line does not let the next one in early", async () => {
  const { gate } = scene();
  const events: string[] = [];
  let answerFirst = () => {};
  const first = gate.run(signal, async () => {
    events.push("first sent");
    await new Promise<void>((resolve) => {
      answerFirst = resolve;
    });
    return 1;
  });
  const impatient = new AbortController();
  const second = gate.run(impatient.signal, async () => {
    events.push("second sent");
    return 2;
  });
  const third = gate.run(signal, async () => {
    events.push("third sent");
    return 3;
  });
  await Bun.sleep(1);
  impatient.abort();
  expect((await failure(second)).code).toBe("canceled");
  await Bun.sleep(1);
  expect(events).toEqual(["first sent"]);
  answerFirst();
  expect(await Promise.all([first, third])).toEqual([1, 3]);
  expect(events).toEqual(["first sent", "third sent"]);
});

test("an abort while the gap is waited out ends the wait and sends nothing", async () => {
  const { clock } = fakeClock();
  const job = new AbortController();
  // The real sleep, entered at the moment the job is aborted.
  const gate = new DouyinGate({
    clock: {
      now: clock.now,
      sleep: (ms, during) => {
        job.abort();
        return sleep(ms, during);
      },
    },
    log: () => {},
  });
  await gate.run(signal, answered);
  let sent = false;
  const waiting = gate.run(job.signal, async () => {
    sent = true;
  });
  expect((await failure(waiting)).code).toBe("canceled");
  expect(sent).toBe(false);
});

test("a refusal pauses everything: nothing is sent until the pause is over, and each failure says how long is left", async () => {
  const { send, sent, pass, logged } = scene();

  const turnedAway = await failure(send(refused));
  expect(turnedAway.code).toBe("download_failed");
  expect(turnedAway.detail).toBe(
    "抖音暂时拒绝了服务器的请求，可以稍后重试，或在电脑上用浏览器扩展交给 Verbatim，或把视频保存下来后上传",
  );
  expect(sent.count).toBe(1);

  const atOnce = await failure(send());
  expect(atOnce.code).toBe("download_failed");
  expect(atOnce.detail).toBe(
    "抖音暂时拒绝了服务器的请求，约 30 分钟后可再试，或在电脑上用浏览器扩展交给 Verbatim，或把视频保存下来后上传",
  );
  // Rounded up: 20 minutes and 20 seconds are left.
  pass(9 * MINUTE + 40_000);
  expect((await failure(send())).detail).toContain("约 21 分钟后可再试");
  pass(20 * MINUTE + 19_999);
  expect((await failure(send())).detail).toContain("约 1 分钟后可再试");
  expect(sent.count).toBe(1);

  pass(1);
  expect(await send()).toBe("answer");
  expect(sent.count).toBe(2);
  // One line for the server log per refusal, saying what kind it was; none for the waiting.
  expect(logged).toHaveLength(1);
  expect(logged[0]).toContain("HTTP 403");
});

test("refusals in a row double the pause up to six hours; one answer starts it over", async () => {
  const { send, sent, pass } = scene();
  /** Refused, then left alone until the pause it was told about is just over. */
  const refusedThenWaited = async (pauseMs: number) => {
    await failure(send(refused));
    const told = /约 (.+)后可再试/.exec((await failure(send())).detail ?? "")?.[1];
    pass(pauseMs - 1);
    const before = sent.count;
    await failure(send());
    expect(sent.count).toBe(before);
    pass(1);
    return told;
  };
  expect(await refusedThenWaited(30 * MINUTE)).toBe("30 分钟");
  expect(await refusedThenWaited(60 * MINUTE)).toBe("1 小时");
  expect(await refusedThenWaited(120 * MINUTE)).toBe("2 小时");
  expect(await refusedThenWaited(240 * MINUTE)).toBe("4 小时");
  expect(await refusedThenWaited(360 * MINUTE)).toBe("6 小时");
  expect(await refusedThenWaited(360 * MINUTE)).toBe("6 小时");

  expect(await send()).toBe("answer");
  expect(await refusedThenWaited(30 * MINUTE)).toBe("30 分钟");
});

test("part of an hour left is said in half hours, rounded up", async () => {
  const { send, pass } = scene();
  await failure(send(refused));
  pass(30 * MINUTE);
  await failure(send(refused));
  pass(1);
  // A millisecond into the hour's pause.
  expect((await failure(send())).detail).toContain("约 1 小时后可再试");
  pass(60 * MINUTE);
  await failure(send(refused));
  // Of the two hours' pause, a millisecond more than an hour and a half is left; then exactly that.
  pass(30 * MINUTE - 1);
  expect((await failure(send())).detail).toContain("约 2 小时后可再试");
  pass(1);
  expect((await failure(send())).detail).toContain("约 1.5 小时后可再试");
});

test.each([
  ["the job's own abort", new JobFailure("canceled")],
  ["a request that did not get through", new JobFailure("download_failed", "连接抖音失败")],
])("%s passes on as it is: neither a refusal nor an answer", async (_, thrown) => {
  const { send, sent, pass } = scene();
  await failure(send(refused));
  pass(30 * MINUTE);
  const passedOn = await failure(
    send(async () => {
      throw thrown;
    }),
  );
  expect(passedOn).toBe(thrown);
  // Not paused by it: the next request goes out. Refused, it is the second in a row: an hour.
  pass(4_000);
  await failure(send(refused));
  expect(sent.count).toBe(3);
  expect((await failure(send())).detail).toContain("约 1 小时后可再试");
});

test("a day has 300 requests; past them nothing is sent until the next UTC day", async () => {
  const midnight = Date.UTC(2026, 9, 6);
  const { send, sent, pass, clock } = scene(midnight);
  // Answered or not getting through, each was sent and counts.
  const unreachable = async (): Promise<never> => {
    throw new JobFailure("download_failed", "连接抖音失败");
  };
  for (let i = 0; i < 300; i++) {
    if (i % 3 === 2) await failure(send(unreachable));
    else await send();
  }
  expect(sent.count).toBe(300);

  const over = await failure(send());
  expect(over.code).toBe("download_failed");
  expect(over.detail).toBe(
    "今天取抖音的次数已到上限，明天再试，或在电脑上用浏览器扩展交给 Verbatim，或把视频保存下来后上传",
  );
  pass(midnight + DAY - 1 - clock.now());
  await failure(send());
  expect(sent.count).toBe(300);

  pass(1);
  expect(await send()).toBe("answer");
  expect(sent.count).toBe(301);
});
