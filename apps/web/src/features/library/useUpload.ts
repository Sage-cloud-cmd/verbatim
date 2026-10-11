// The composer's handle on the tab's upload (./uploads.ts): what it shows, and what its buttons do.
import { useQueryClient } from "@tanstack/react-query";
import type { CreateVideoResponse, Limits } from "@verbatim/contract";
import {
  cancelUpload,
  clearUploadError,
  dismissUpload,
  retryUpload,
  startUpload,
  type UploadContext,
  useUploads,
} from "./uploads";

export function useUpload({
  limits,
  activeJobs,
  onCreated,
}: {
  limits: Limits | undefined;
  activeJobs: number;
  onCreated: (result: CreateVideoResponse) => void;
}) {
  const client = useQueryClient();
  const { progress, error, held } = useUploads();
  const context: UploadContext = { client, limits, activeJobs, onCreated };
  return {
    state: progress,
    error,
    held,
    start: (file: File) => startUpload(file, context),
    cancel: cancelUpload,
    retry: () => retryUpload(context),
    dismiss: dismissUpload,
    clearError: clearUploadError,
  };
}
