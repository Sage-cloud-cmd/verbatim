import { JobFailure } from "@verbatim/core";
import { abortFailure } from "../failures";
import { sleep } from "../net/http";

/** Detail requests go out one at a time, at least this long after the one before ended. */
export const DOUYIN_MIN_GAP_MS = 4_000;
/** Detail requests per UTC day. Past it nothing is sent until the next day. */
export const DOUYIN_DAILY_LIMIT = 300;
/** How long nothing is sent after a refusal; each refusal in a row doubles it, up to the maximum. */
export const DOUYIN_PAUSE_MS = 30 * 60_000;
export const DOUYIN_MAX_PAUSE_MS = 6 * 60 * 60_000;

const DAY_MS = 86_400_000;
const OR_UPLOAD = "或在电脑上用浏览器扩展交给 Verbatim，或把视频保存下来后上传";

export type GateClock = {
  /** Epoch milliseconds: the daily limit follows the UTC day. */
  now(): number;
  /** Resolves after `ms`; rejects with the caller's failure when `signal` aborts first. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
};

const systemClock: GateClock = { now: () => Date.now(), sleep };

/**
 * Thrown by the request handed to `DouyinGate.run` when Douyin turned it away. `reason` goes to
 * the server log: a kind or a status, never an address or a response body.
 */
export class DouyinRefused extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "DouyinRefused";
  }
}

/** "20 分钟", "1.5 小时": rounded up, so the wait is never promised shorter than it is. */
function howLong(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  return minutes < 60 ? `${minutes} 分钟` : `${Math.ceil(minutes / 30) / 2} 小时`;
}

/** Waits for the callers ahead; the caller's own abort ends the wait at once. */
function untilTurn(ahead: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(abortFailure(signal));
      return;
    }
    const onAbort = () => reject(abortFailure(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    void ahead.then(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    });
  });
}

/**
 * Keeps the server a quiet, occasional visitor of Douyin's detail endpoint, and makes it stop
 * when it is turned away: requests go one at a time with a gap between them, a day has a fixed
 * number of them, and a refusal pauses everything (30 minutes, doubling while refusals follow one
 * another, 6 hours at most) until a request is answered again. While paused or over the day's
 * number nothing is sent at all; the job fails at once, saying when to come back. Kept for the
 * life of the process, like Bilibili's guest cookie; a restart forgets it.
 */
export class DouyinGate {
  private readonly clock: GateClock;
  private readonly log: (line: string) => void;
  /** Settles when every caller so far has left. */
  private line: Promise<void> = Promise.resolve();
  private lastEndedAt = Number.NEGATIVE_INFINITY;
  private day = -1;
  private sentToday = 0;
  private refusalsInARow = 0;
  private pausedUntil = 0;

  constructor(options: { clock?: GateClock; log?: (line: string) => void } = {}) {
    this.clock = options.clock ?? systemClock;
    this.log = options.log ?? ((line) => console.warn(line));
  }

  /**
   * Sends one detail request when its turn comes. `request` returns what Douyin answered, or
   * throws `DouyinRefused`. Whatever else it throws (the job's abort, a request that did not get
   * through) passes on as it is: it was sent, so it counts toward the day and the gap, but it is
   * neither a refusal nor an answer, and the run of refusals stays as it was.
   */
  async run<T>(signal: AbortSignal, request: () => Promise<T>): Promise<T> {
    const ahead = this.line;
    let leave = () => {};
    const here = new Promise<void>((resolve) => {
      leave = resolve;
    });
    // Whoever comes next waits for this caller and for everyone before it, so a caller that
    // gives up while waiting does not let the next one in beside a request still in flight.
    this.line = ahead.then(() => here);
    try {
      await untilTurn(ahead, signal);
      this.admit();
      const wait = this.lastEndedAt + DOUYIN_MIN_GAP_MS - this.clock.now();
      if (wait > 0) await this.clock.sleep(wait, signal);
      this.sentToday += 1;
      try {
        const answer = await request();
        this.refusalsInARow = 0;
        return answer;
      } catch (error) {
        if (!(error instanceof DouyinRefused)) throw error;
        throw this.refused(error.reason);
      } finally {
        this.lastEndedAt = this.clock.now();
      }
    } finally {
      leave();
    }
  }

  /** Fails, with nothing sent, while the day's requests are used up or a pause is on. */
  private admit(): void {
    const now = this.clock.now();
    const day = Math.floor(now / DAY_MS);
    if (day !== this.day) {
      this.day = day;
      this.sentToday = 0;
    }
    if (this.sentToday >= DOUYIN_DAILY_LIMIT) {
      throw new JobFailure("download_failed", `今天取抖音的次数已到上限，明天再试，${OR_UPLOAD}`);
    }
    if (now < this.pausedUntil) {
      const left = howLong(this.pausedUntil - now);
      throw new JobFailure(
        "download_failed",
        `抖音暂时拒绝了服务器的请求，约 ${left}后可再试，${OR_UPLOAD}`,
      );
    }
  }

  private refused(reason: string): JobFailure {
    this.refusalsInARow += 1;
    const pauseMs = Math.min(DOUYIN_PAUSE_MS * 2 ** (this.refusalsInARow - 1), DOUYIN_MAX_PAUSE_MS);
    this.pausedUntil = this.clock.now() + pauseMs;
    this.log(`抖音拒绝了详情请求（${reason}），${howLong(pauseMs)}内不再请求`);
    return new JobFailure(
      "download_failed",
      `抖音暂时拒绝了服务器的请求，可以稍后重试，${OR_UPLOAD}`,
    );
  }
}
