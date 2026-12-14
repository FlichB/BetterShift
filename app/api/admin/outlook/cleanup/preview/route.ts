// [fork] SPEC 12.55: "office@ abgleichen" preview – reads office@ and lists the BetterShift-made events without an entry.
import { NextRequest, NextResponse } from "next/server";
import { rateLimit } from "@/lib/rate-limiter";
import { scanOrphans } from "@/lib/outlook/cleanup";
import { graphErrorResponse, requireCleanupAccess } from "@/lib/outlook/cleanup-route";
import { outlookWorker } from "@/lib/outlook/worker";

export async function GET(request: NextRequest) {
  const access = await requireCleanupAccess(request);
  if (access.error) return access.error;
  const rateLimitResponse = rateLimit(request, access.user.id, "outlook-cleanup");
  if (rateLimitResponse) return rateLimitResponse;

  try {
    const { orphans, scanned, pendingSyncCancels } = await scanOrphans(outlookWorker.client(access.config), new Date(), access.config.appUrl);
    return NextResponse.json({
      scanned,
      pendingSyncCancels,
      events: orphans.map((o) => ({ id: o.eventId, date: o.date, subject: o.subject, attendees: o.attendeeCount })),
    });
  } catch (error) {
    return graphErrorResponse(error);
  }
}
