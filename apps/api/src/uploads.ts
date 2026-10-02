import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { DomainError, validateUpload } from "@verbatim/core";
import {
  type DataPaths,
  type Db,
  findUpload,
  insertUpload,
  newId,
  setUploadReceived,
} from "@verbatim/db";
import type { ServerLimits } from "./config";

/** Unfinished uploads are removed by the worker's hourly cleanup after this long. */
export const UPLOAD_TTL_MS = 24 * 3_600_000;

/** Step 1 and 2 of a local upload; step 3 is `Library.submit({ kind: "upload" })`. */
export function createUploads(deps: {
  db: Db;
  paths: DataPaths;
  limits: ServerLimits;
  now?: () => number;
}) {
  const { db, paths, limits } = deps;
  const now = deps.now ?? Date.now;

  return {
    create(userId: string, request: { filename: string; sizeBytes: number; contentType: string }) {
      const filename = validateUpload(request.filename, request.contentType);
      if (request.sizeBytes > limits.maxUploadBytes) {
        throw new DomainError("payload_too_large", "文件超过了上传大小上限");
      }
      const id = newId();
      const expiresAt = new Date(now() + UPLOAD_TTL_MS);
      insertUpload(db, {
        id,
        userId,
        filename,
        contentType: request.contentType,
        sizeBytes: request.sizeBytes,
        receivedBytes: 0,
        path: join(paths.uploads, `${id}.part`),
        expiresAt,
        createdAt: new Date(now()),
      });
      return { uploadId: id, putPath: `/api/uploads/${id}`, expiresAt: expiresAt.toISOString() };
    },

    /**
     * Streams the request body to disk. The body must be exactly the declared size; anything
     * larger is cut off at the declared size, anything shorter is discarded.
     */
    async receive(userId: string, id: string, body: ReadableStream<Uint8Array> | null) {
      const upload = findUpload(db, userId, id);
      if (!upload || upload.expiresAt.getTime() < now()) {
        throw new DomainError("not_found", "上传不存在或已过期");
      }
      if (!body) throw new DomainError("validation_failed", "没有收到文件内容");
      const temp = `${upload.path}.${newId()}`;
      const writer = Bun.file(temp).writer();
      let received = 0;
      try {
        for await (const chunk of body) {
          received += chunk.byteLength;
          if (received > upload.sizeBytes) {
            throw new DomainError("payload_too_large", "文件比声明的大小更大");
          }
          writer.write(chunk);
        }
        await writer.end();
        if (received !== upload.sizeBytes) {
          throw new DomainError("validation_failed", "文件没有传完整，请重新上传");
        }
        await rename(temp, upload.path);
        setUploadReceived(db, upload.id, received);
      } catch (error) {
        await Promise.resolve(writer.end()).catch(() => {});
        await rm(temp, { force: true });
        throw error;
      }
    },
  };
}

export type Uploads = ReturnType<typeof createUploads>;
