// [fork] SPEC 12.55: "office@ abgleichen" – progress (GET) and start after the preview was confirmed (POST).
import { NextRequest, NextResponse } from "next/server";
import { logAdminAction } from "@/lib/audit-log";
import { rateLimit } from "@/lib/rate-limiter";
import type { OutlookCleanupStartedMetadata } from "@/lib/outlook/audit";
import { cleanupProgress, enqueueCleanup, scanOrphans, unfinishedRun } from "@/lib/outlook/cleanup";
import { graphErrorResponse, requireCleanupAccess } from "@/lib/outlook/cleanup-route";
import { outlookWorker } from "@/lib/outlook/worker";

const MAX_IDS = 10_000;

export async function GET(request: NextRequest) {
  const access = await requireCleanupAccess(request);
  if (access.error) return access.error;
  return NextResponse.json({ dryRun: access.config.dryRun, progress: cleanupProgress() });
}

export async function POST(request: NextRequest) {
  const access = await requireCleanupAccess(request);
  if (access.error) return access.error;
  const rateLimitResponse = rateLimit(request, access.user.id, "outlook-cleanup");
  if (rateLimitResponse) return rateLimitResponse;

  const body = (await request.json().catch(() => null)) as { eventIds?: unknown } | null;
  const ids = body?.eventIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_IDS || !ids.every((id) => typeof id === "string" && id.length > 0)) {
    return NextResponse.json({ error: "invalidEventIds" }, { status: 400 });
  }
  if (unfinishedRun()) return NextResponse.json({ error: "cleanupRunning" }, { status: 409 });

  // Scan again: only what the admin saw AND is still an orphan now gets cancelled.
  const now = new Date();
  let orphans;
  try {
    ({ orphans } = await scanOrphans(outlookWorker.client(access.config), now, access.config.appUrl));
  } catch (error) {
    return graphErrorResponse(error);
  }
  const confirmed = new Set(ids as string[]);
  const queued = orphans.filter((o) => confirmed.has(o.eventId));
  if (queued.length === 0) return NextResponse.json({ error: "nothingToCancel" }, { status: 409 });
  if (unfinishedRun()) return NextResponse.json({ error: "cleanupRunning" }, { status: 409 }); // started during the scan

  const runId = enqueueCleanup(queued, access.user.id, now);
  await logAdminAction<OutlookCleanupStartedMetadata>({
    action: "admin.outlook_cleanup.start",
    userId: access.user.id,
    resourceType: "outlook",
    resourceId: runId,
    request,
    metadata: { runId, count: queued.length, dropped: confirmed.size - queued.length, dryRun: access.config.dryRun },
  });
  outlookWorker.kick();
  return NextResponse.json({ runId, count: queued.length, progress: cleanupProgress() }, { status: 202 });
}
