"use client";

// [fork] SPEC 12.55: "office@ abgleichen" in the admin panel – progress, preview scan and start.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query-keys";

export interface OutlookCleanupProgress {
  runId: string;
  startedAt: string;
  finishedAt: string | null;
  total: number;
  pending: number;
  cancelled: number;
  skipped: number;
  failed: number;
}

export interface OutlookCleanupStatus {
  dryRun: boolean;
  progress: OutlookCleanupProgress | null;
}

export interface OutlookCleanupPreview {
  scanned: number;
  pendingSyncCancels: number;
  events: { id: string; date: string; subject: string; attendees: number }[];
}

/** Error with the route's error code ("outlookNotConfigured", "outlookAuth", …) and the HTTP status. */
export class OutlookCleanupError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string
  ) {
    super(code);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new OutlookCleanupError(response.status, typeof data?.error === "string" ? data.error : "generic");
  return data as T;
}

const RUNNING_POLL_MS = 5_000;

export function useOutlookCleanupStatus() {
  return useQuery<OutlookCleanupStatus, OutlookCleanupError>({
    queryKey: queryKeys.admin.outlookCleanup,
    queryFn: () => request<OutlookCleanupStatus>("/api/admin/outlook/cleanup"),
    retry: false,
    // Poll only while cancellations are still queued.
    refetchInterval: (query) => (query.state.data?.progress && !query.state.data.progress.finishedAt ? RUNNING_POLL_MS : false),
  });
}

/** Reads office@ on demand; a mutation because every scan is a deliberate, rate-limited Graph read. */
export function useOutlookCleanupPreview() {
  return useMutation<OutlookCleanupPreview, OutlookCleanupError>({
    mutationFn: () => request<OutlookCleanupPreview>("/api/admin/outlook/cleanup/preview"),
  });
}

export function useStartOutlookCleanup() {
  const queryClient = useQueryClient();
  return useMutation<{ runId: string; count: number; progress: OutlookCleanupProgress | null }, OutlookCleanupError, string[]>({
    mutationFn: (eventIds) =>
      request("/api/admin/outlook/cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventIds }),
      }),
    onSuccess: (data) => {
      queryClient.setQueryData<OutlookCleanupStatus>(queryKeys.admin.outlookCleanup, (previous) =>
        previous ? { ...previous, progress: data.progress } : previous
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.admin.outlookCleanup }),
  });
}
