import {
  type Book,
  type Course,
  courseTag,
  type Lesson,
  type LessonMemory,
  listLessons,
  type RunEnd,
  type RunMode,
  type RunProgress,
  runLessons,
  type Site,
  type SiteFailure,
  type VerbatimSide,
} from "../capture/xuecheng";

// What the panel on a 学丞 course page knows and is doing, without the DOM: the course's
// sub-courses, their lessons once listed, what each lesson is in Verbatim, and the one job under
// way. Jobs run one at a time, so the site sees one request at a time. Listing a sub-course that
// was opened also looks up its lessons (`check`); that is given up the moment something is to be
// sent, and picked up again after it.

export type CourseSlot = {
  course: Course;
  tag: string | null;
  open: boolean;
  /** Null until listed. */
  lessons: Lesson[] | null;
};

export type Job = { mode: RunMode; courseId: string; lessonId: string | null };

/** The job under way, or the last one, as the panel shows it. */
export type RunView = Job & {
  phase: "listing" | "running" | "ended";
  progress: RunProgress | null;
  end: RunEnd | null;
  /** Stop was asked for and the current request is being waited out. */
  stopping: boolean;
};

export type CourseState = {
  bookId: string;
  book: Book | null;
  loadingBook: boolean;
  bookProblem: SiteFailure | null;
  slots: Map<string, CourseSlot>;
  memory: Map<string, LessonMemory>;
  run: RunView | null;
};

export type CourseSessionDeps = {
  site: Site;
  verbatim: VerbatimSide;
  changed: () => void;
};

export function createCourseSession(bookId: string, deps: CourseSessionDeps) {
  const s: CourseState = {
    bookId,
    book: null,
    loadingBook: false,
    bookProblem: null,
    slots: new Map(),
    memory: new Map(),
    run: null,
  };
  const pending: Job[] = [];
  let current: { job: Job; stop: boolean } | null = null;
  let disposed = false;

  const changed = () => {
    if (!disposed) deps.changed();
  };

  async function loadBook(): Promise<void> {
    if (s.book || s.loadingBook || disposed) return;
    s.loadingBook = true;
    s.bookProblem = null;
    changed();
    const answer = await deps.site.book(bookId);
    s.loadingBook = false;
    if (disposed) return;
    if (answer.ok) {
      s.book = answer.value;
      for (const course of answer.value.courses) {
        s.slots.set(course.courseId, {
          course,
          tag: courseTag(course),
          open: false,
          lessons: null,
        });
      }
    } else {
      s.bookProblem = answer.failure;
    }
    changed();
  }

  function same(a: Job, b: Job): boolean {
    return a.mode === b.mode && a.courseId === b.courseId && a.lessonId === b.lessonId;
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
    // A whole sub-course being sent finds out about every lesson of it anyway.
    for (const job of resumed) {
      if (!(send.lessonId === null && job.courseId === send.courseId)) pending.push(job);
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
    const slot = s.slots.get(job.courseId);
    if (!slot) return;
    const stopped = () => mine.stop || disposed;
    const run: RunView = { ...job, phase: "listing", progress: null, end: null, stopping: false };
    s.run = run;
    changed();
    if (!slot.lessons) {
      const listed = await listLessons(deps.site, bookId, slot.course, stopped);
      if (listed === "stopped" || !listed.ok) {
        run.phase = "ended";
        run.end =
          listed === "stopped" ? { kind: "stopped" } : { kind: "site", failure: listed.failure };
        changed();
        return;
      }
      slot.lessons = listed.value;
    }
    const lessons =
      job.lessonId === null ? slot.lessons : slot.lessons.filter((l) => l.id === job.lessonId);
    run.phase = "running";
    changed();
    const result = await runLessons(lessons, job.mode, {
      site: deps.site,
      verbatim: deps.verbatim,
      memory: s.memory,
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

  /** Every lesson of the sub-course has been looked up (or sent) on this page. */
  function known(slot: CourseSlot): boolean {
    return (
      slot.lessons?.every(
        (lesson) => (s.memory.get(lesson.id)?.state ?? "unknown") !== "unknown",
      ) === true
    );
  }

  return {
    state: s,
    loadBook,
    /** Opens or closes a sub-course; the first opening lists its lessons and looks them up. */
    toggle(courseId: string): void {
      const slot = s.slots.get(courseId);
      if (!slot) return;
      slot.open = !slot.open;
      changed();
      if (slot.open && !known(slot)) enqueue({ mode: "check", courseId, lessonId: null });
    },
    sendCourse(courseId: string): void {
      if (!s.slots.has(courseId) || sending()) return;
      yieldChecks({ mode: "send", courseId, lessonId: null });
    },
    sendLesson(courseId: string, lessonId: string): void {
      if (!s.slots.has(courseId) || sending()) return;
      yieldChecks({ mode: "send", courseId, lessonId });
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

export type CourseSession = ReturnType<typeof createCourseSession>;
