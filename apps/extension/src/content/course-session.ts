import type {
  LessonState,
  RunEnd,
  RunMode,
  RunProgress,
  SiteAnswer,
  SiteFailure,
} from "../capture/xuecheng";

// What the panel on a course page knows and is doing, without the DOM: the course's groups (学丞's
// sub-courses, a 小鹅通 course's chapters), their lessons once listed, what each lesson is in
// Verbatim, and the one job under way. Jobs run one at a time, so the site sees one request at a
// time. Opening a group also looks up its lessons (`check`); that is given up the moment something
// is to be sent, and picked up again after it. What differs between sites comes in as a
// `CourseSource`.

/** What the panel needs of any lesson. */
export type CourseLesson = { id: string; name: string; trail: string[]; durationMs?: number };

export type CourseGroup<L extends CourseLesson> = {
  id: string;
  name: string;
  /** A short line under the name: the lesson count, another name. */
  meta: string;
  /** The library category its lessons go into (a hashtag without `#`), if any. */
  tag: string | null;
  /** Known up front, or null until listed. */
  lessons: L[] | null;
};

export type CourseOverview<L extends CourseLesson> = {
  title: string;
  /** Said once above the groups: lessons left out, a course not bought… */
  note: string | null;
  groups: CourseGroup<L>[];
  /** The buttons' words, when not the site's: a 圈子 of several courses sends each whole. */
  actions?: { group: string; whole: string | null };
  /** Said when there are no groups, instead of 「这门课里没有找到视频。」. */
  empty?: string;
};

/** A lesson's state on this page; `reason` says why it is `unsupported`, when the site said. */
export type LessonMemory = { state: LessonState; reason?: string };

export type RunLessons<L extends CourseLesson> = (
  lessons: readonly L[],
  mode: RunMode,
  deps: {
    stopped: () => boolean;
    progress: (progress: RunProgress) => void;
  },
) => Promise<{ end: RunEnd; progress: RunProgress }>;

/** One site's course logic, as the session uses it. */
export type CourseSource<L extends CourseLesson> = {
  load: (stopped: () => boolean) => Promise<SiteAnswer<CourseOverview<L>> | "stopped">;
  /** A group's lessons, for a group the overview did not list them for. */
  list: (group: CourseGroup<L>, stopped: () => boolean) => Promise<SiteAnswer<L[]> | "stopped">;
  /** Runs lessons through the site and Verbatim, keeping what it finds in `memory`. */
  run: RunLessons<L>;
  /** What the source writes each lesson's state into; the panel reads it. */
  memory: Map<string, LessonMemory>;
};

/** `groupId` null: every group, in order. `lessonId`: that lesson only. */
export type Job = { mode: RunMode; groupId: string | null; lessonId: string | null };

/** The job under way, or the last one, as the panel shows it. */
export type RunView = Job & {
  phase: "listing" | "running" | "ended";
  progress: RunProgress | null;
  end: RunEnd | null;
  /** Stop was asked for and the current request is being waited out. */
  stopping: boolean;
};

export type GroupSlot<L extends CourseLesson> = CourseGroup<L> & { open: boolean };

export type CourseState<L extends CourseLesson> = {
  overview: CourseOverview<L> | null;
  loading: boolean;
  problem: SiteFailure | null;
  slots: Map<string, GroupSlot<L>>;
  memory: Map<string, LessonMemory>;
  run: RunView | null;
};

export type CourseSessionDeps<L extends CourseLesson> = {
  source: CourseSource<L>;
  changed: () => void;
};

export function createCourseSession<L extends CourseLesson>(deps: CourseSessionDeps<L>) {
  const { source } = deps;
  const s: CourseState<L> = {
    overview: null,
    loading: false,
    problem: null,
    slots: new Map(),
    memory: source.memory,
    run: null,
  };
  const pending: Job[] = [];
  let current: { job: Job; stop: boolean } | null = null;
  let disposed = false;

  const changed = () => {
    if (!disposed) deps.changed();
  };

  async function load(): Promise<void> {
    if (s.overview || s.loading || disposed) return;
    s.loading = true;
    s.problem = null;
    changed();
    const answer = await source.load(() => disposed);
    s.loading = false;
    if (disposed || answer === "stopped") return;
    if (answer.ok) {
      s.overview = answer.value;
      for (const group of answer.value.groups) s.slots.set(group.id, { ...group, open: false });
    } else {
      s.problem = answer.failure;
    }
    changed();
  }

  function same(a: Job, b: Job): boolean {
    return a.mode === b.mode && a.groupId === b.groupId && a.lessonId === b.lessonId;
  }

  function enqueue(job: Job): void {
    if (pending.some((other) => same(other, job))) return;
    if (current && same(current.job, job) && !current.stop) return;
    pending.push(job);
    void pump();
  }

  /** Something is to be sent: looking lessons up gives way, and is picked up again after. */
  function yieldChecks(send: Job): void {
    const resumed: Job[] = [];
    for (let i = pending.length - 1; i >= 0; i -= 1) {
      const job = pending[i];
      if (job?.mode === "check") {
        pending.splice(i, 1);
        resumed.unshift(job);
      }
    }
    if (current?.job.mode === "check" && !current.stop) {
      current.stop = true;
      resumed.unshift(current.job);
    }
    pending.push(send);
    // A whole group (or the whole course) being sent finds out about every lesson of it anyway.
    for (const job of resumed) {
      const covered =
        send.lessonId === null && (send.groupId === null || job.groupId === send.groupId);
      if (!covered) pending.push(job);
    }
    void pump();
  }

  let pumping = false;
  async function pump(): Promise<void> {
    if (pumping) return;
    pumping = true;
    try {
      for (let job = pending.shift(); job && !disposed; job = pending.shift()) {
        const mine = { job, stop: false };
        current = mine;
        try {
          await execute(mine);
        } finally {
          current = null;
        }
      }
    } finally {
      pumping = false;
      changed();
    }
  }

  async function execute(mine: { job: Job; stop: boolean }): Promise<void> {
    const { job } = mine;
    const slots =
      job.groupId === null
        ? [...s.slots.values()]
        : [s.slots.get(job.groupId)].filter((slot) => slot !== undefined);
    if (slots.length === 0) return;
    const stopped = () => mine.stop || disposed;
    const run: RunView = { ...job, phase: "listing", progress: null, end: null, stopping: false };
    s.run = run;
    changed();
    const lessons: L[] = [];
    for (const slot of slots) {
      if (!slot.lessons) {
        const listed = await source.list(slot, stopped);
        if (listed === "stopped" || !listed.ok) {
          run.phase = "ended";
          run.end =
            listed === "stopped" ? { kind: "stopped" } : { kind: "site", failure: listed.failure };
          changed();
          return;
        }
        slot.lessons = listed.value;
      }
      lessons.push(
        ...(job.lessonId === null
          ? slot.lessons
          : slot.lessons.filter((lesson) => lesson.id === job.lessonId)),
      );
    }
    run.phase = "running";
    changed();
    const result = await source.run(lessons, job.mode, {
      stopped,
      progress: (progress) => {
        run.progress = progress;
        changed();
      },
    });
    run.progress = result.progress;
    run.end = result.end;
    run.phase = "ended";
    // A send that stops for any reason leaves the rest alone: the person clicks again.
    if (result.end.kind !== "done" && result.end.kind !== "stopped") pending.length = 0;
    changed();
  }

  /** A send is under way or waiting: no other may start. */
  function sending(): boolean {
    return current?.job.mode === "send" || pending.some((job) => job.mode === "send");
  }

  /** Every lesson of the group has been looked up (or sent) on this page. */
  function known(slot: GroupSlot<L>): boolean {
    return (
      slot.lessons?.every(
        (lesson) => (s.memory.get(lesson.id)?.state ?? "unknown") !== "unknown",
      ) === true
    );
  }

  return {
    state: s,
    load,
    /** Opens or closes a group; the first opening lists its lessons and looks them up. */
    toggle(groupId: string): void {
      const slot = s.slots.get(groupId);
      if (!slot) return;
      slot.open = !slot.open;
      changed();
      if (slot.open && !known(slot)) enqueue({ mode: "check", groupId, lessonId: null });
    },
    /** Every lesson of every group. */
    sendAll(): void {
      if (s.slots.size === 0 || sending()) return;
      yieldChecks({ mode: "send", groupId: null, lessonId: null });
    },
    sendGroup(groupId: string): void {
      if (!s.slots.has(groupId) || sending()) return;
      yieldChecks({ mode: "send", groupId, lessonId: null });
    },
    sendLesson(groupId: string, lessonId: string): void {
      if (!s.slots.has(groupId) || sending()) return;
      yieldChecks({ mode: "send", groupId, lessonId });
    },
    /** Stops the job under way after its current request, and drops the ones waiting. */
    stop(): void {
      pending.length = 0;
      if (current) {
        current.stop = true;
        if (s.run) s.run.stopping = true;
      }
      changed();
    },
    sending,
    /** Something is under way or waiting. */
    busy(): boolean {
      return current !== null || pending.length > 0;
    },
    dispose(): void {
      disposed = true;
      pending.length = 0;
      if (current) current.stop = true;
    },
  };
}

export type CourseSession<L extends CourseLesson = CourseLesson> = ReturnType<
  typeof createCourseSession<L>
>;
