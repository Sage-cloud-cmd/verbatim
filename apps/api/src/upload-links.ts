import { createHash, randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import {
  UPLOAD_LINK_TTL_HOURS,
  UploadLinkCode,
  type UploadLinkInfo,
  type UploadLinkState,
} from "@verbatim/contract";
import { DomainError, type Library, type UploadLinks } from "@verbatim/core";
import {
  bindUploadLinkUpload,
  claimUploadLink,
  countOpenUploadLinks,
  type Db,
  deleteUpload,
  findUpload,
  findUploadLink,
  insertUploadLink,
  newId,
  releaseUploadLink,
  setUploadLinkVideo,
  type UploadLinkRow,
  uploadLinkByCodeHash,
} from "@verbatim/db";
import type { ServerLimits } from "./config";
import type { Uploads } from "./uploads";

/** Open (unused, unexpired) links one person may have at once: a looping model cannot flood. */
export const MAX_OPEN_UPLOAD_LINKS = 20;
const TTL_MS = UPLOAD_LINK_TTL_HOURS * 3_600_000;

/** Who acts through a link: its owner, for that one link (the `upload_link` caller). */
export type LinkCaller = { userId: string; linkId: string };

function hashCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

export function uploadLinkState(link: UploadLinkRow, now: number): UploadLinkState {
  if (link.usedAt !== null) return "used";
  return link.expiresAt.getTime() > now ? "open" : "expired";
}

/**
 * Upload links: the owner's side (`owner`, the `UploadLinks` port MCP uses) and the page's side
 * (`info`, `createUpload`, `receive`, `createVideo`), which acts as the owner for one file. The
 * code is never stored, logged or echoed; only its SHA-256 is kept.
 */
export function createUploadLinks(deps: {
  db: Db;
  library: Library;
  uploads: Uploads;
  limits: ServerLimits;
  now?: () => number;
}) {
  const { db, library, uploads, limits } = deps;
  const now = deps.now ?? Date.now;

  const owner: UploadLinks = {
    async create(userId, title) {
      const code = randomBytes(32).toString("base64url");
      const at = now();
      const row: UploadLinkRow = {
        id: newId(),
        userId,
        codeHash: hashCode(code),
        title: title ?? null,
        uploadId: null,
        usedAt: null,
        videoId: null,
        createdAt: new Date(at),
        expiresAt: new Date(at + TTL_MS),
      };
      db.transaction(
        (tx) => {
          if (countOpenUploadLinks(tx, userId, at) >= MAX_OPEN_UPLOAD_LINKS) {
            throw new DomainError(
              "limit_reached",
              `最多同时有 ${MAX_OPEN_UPLOAD_LINKS} 个还没用的上传链接`,
            );
          }
          insertUploadLink(tx, row);
        },
        { behavior: "immediate" },
      );
      return { id: row.id, code, expiresAt: row.expiresAt.toISOString() };
    },

    async status(userId, id) {
      const link = findUploadLink(db, userId, id);
      if (!link) throw new DomainError("not_found", "上传链接不存在");
      return {
        state: uploadLinkState(link, now()),
        expiresAt: link.expiresAt.toISOString(),
        videoId: link.videoId,
      };
    },
  };

  /** The link as it is now; it may have been used or swept since the request was let in. */
  function current(caller: LinkCaller): UploadLinkRow {
    const link = findUploadLink(db, caller.userId, caller.linkId);
    if (!link) throw new DomainError("unauthorized", "上传链接无效");
    return link;
  }

  /** What the page shows when a used or expired link is asked to take a file. */
  function assertOpen(link: UploadLinkRow): void {
    const state = uploadLinkState(link, now());
    if (state === "used") throw new DomainError("conflict", "这个上传链接已经用过了");
    if (state === "expired") throw new DomainError("forbidden", "这个上传链接已经过期了");
  }

  /** Only the upload started last through the link may receive bytes or become its video. */
  function assertBound(link: UploadLinkRow, uploadId: string): void {
    if (link.uploadId !== uploadId) throw new DomainError("not_found", "上传不存在或已过期");
  }

  function discardUpload(userId: string, uploadId: string): void {
    const upload = findUpload(db, userId, uploadId);
    if (!upload) return;
    rmSync(upload.path, { force: true });
    deleteUpload(db, upload.id);
  }

  async function info(caller: LinkCaller): Promise<UploadLinkInfo> {
    const link = current(caller);
    let video: UploadLinkInfo["video"] = null;
    if (link.videoId !== null) {
      try {
        const detail = await library.getVideo(link.userId, link.videoId);
        video = { title: detail.title, transcript: detail.transcript };
      } catch (error) {
        if (!(error instanceof DomainError && error.code === "not_found")) throw error;
      }
    }
    return {
      state: uploadLinkState(link, now()),
      title: link.title,
      expiresAt: link.expiresAt.toISOString(),
      maxUploadBytes: limits.maxUploadBytes,
      video,
    };
  }

  return {
    owner,

    /** The link a code opens, in any state; null when malformed, unknown or its owner disabled. */
    byCode(code: string | null): UploadLinkRow | null {
      if (code === null || !UploadLinkCode.safeParse(code).success) return null;
      return uploadLinkByCodeHash(db, hashCode(code)) ?? null;
    },

    info,

    /**
     * Step 1 through a link, under the owner's upload rules. Starting again (a dropped connection)
     * replaces the previous attempt, whose file goes at once: one link holds one file at most.
     */
    createUpload(
      caller: LinkCaller,
      request: { filename: string; sizeBytes: number; contentType: string },
    ) {
      const link = current(caller);
      assertOpen(link);
      const created = uploads.create(link.userId, request);
      if (!bindUploadLinkUpload(db, link.id, created.uploadId, now())) {
        discardUpload(link.userId, created.uploadId);
        assertOpen(current(caller));
        throw new DomainError("conflict", "这个上传链接已经用过了");
      }
      if (link.uploadId !== null) discardUpload(link.userId, link.uploadId);
      return { ...created, putPath: `/api/uploads/by-link/${created.uploadId}` };
    },

    /** Step 2: the bytes, streamed exactly like a signed-in upload. */
    async receive(caller: LinkCaller, uploadId: string, body: ReadableStream<Uint8Array> | null) {
      const link = current(caller);
      assertOpen(link);
      assertBound(link, uploadId);
      await uploads.receive(link.userId, uploadId, body);
    },

    /**
     * Step 3: the video, made once. The link is claimed before the video is made, so of two
     * concurrent calls only one gets that far; if making it fails the link is open again.
     */
    async createVideo(caller: LinkCaller, request: { uploadId: string; title?: string }) {
      const link = current(caller);
      assertOpen(link);
      assertBound(link, request.uploadId);
      if (!claimUploadLink(db, link.id, request.uploadId, now())) {
        assertOpen(current(caller));
        throw new DomainError("not_found", "上传不存在或已过期");
      }
      let videoId: string;
      try {
        const { video } = await library.submit(link.userId, {
          kind: "upload",
          uploadId: request.uploadId,
          title: request.title ?? link.title ?? undefined,
        });
        videoId = video.id;
      } catch (error) {
        releaseUploadLink(db, link.id);
        throw error;
      }
      setUploadLinkVideo(db, link.id, videoId);
      return info(caller);
    },
  };
}

export type UploadLinkService = ReturnType<typeof createUploadLinks>;
