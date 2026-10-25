import type { Platform } from "@verbatim/contract";

/**
 * Where a transcription goes in its owner's own queue (`jobs.priority`): 0 for what was asked for
 * one at a time, 1 for a lesson of a course sent in bulk, which waits behind the person's own 0s
 * (and never changes anyone else's place). 学丞 lessons are the ones that arrive a course at a
 * time, the extension sending each lesson as it goes through the course, and so do their retries
 * when a course failed for want of balance: the platform is what tells them apart.
 */
export function transcribePriority(platform: Platform): 0 | 1 {
  return platform === "xuecheng" ? 1 : 0;
}
