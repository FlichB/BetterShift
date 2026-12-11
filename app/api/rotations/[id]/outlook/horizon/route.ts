// [fork] Outlook-Horizont of a rotation (SPEC 12.47): preview the cancellations, then save.
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/sessions";
import { logUserAction } from "@/lib/audit-log";
import { formatDateToLocal } from "@/lib/date-utils";
import { rateLimit } from "@/lib/rate-limiter";
import type { OutlookHorizonChangedMetadata } from "@/lib/outlook/audit";
import { horizonEnd, parseHorizon } from "@/lib/outlook/horizon";
import { horizonCancelCount, outlookStatus, setOutlookHorizon } from "@/lib/outlook/rotation";
import { outlookWorker } from "@/lib/outlook/worker";
import { readJson, rotationErrorResponse } from "@/lib/rotation/http";
import { canManageRotations } from "@/lib/rotation/permissions";
import { calendarNameOf } from "@/lib/rotation/references";
import { getRotation, type RotationDetail } from "@/lib/rotation/service";

type Context = { params: Promise<{ id: string }> };

/** The session comes first, so that nobody without one learns whether a rotation exists. */
async function authorize(request: NextRequest, id: string): Promise<{ userId: string; rotation: RotationDetail } | NextResponse> {
  const user = await getSessionUser(request.headers);
  if (!user) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const rotation = getRotation(id);
  if (!rotation) return NextResponse.json({ error: "notFound" }, { status: 404 });
  if (!(await canManageRotations(user.id, rotation.calendarId))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return { userId: user.id, rotation };
}

export async function GET(request: NextRequest, { params }: Context) {
  try {
    const { id } = await params;
    const auth = await authorize(request, id);
    if (auth instanceof NextResponse) return auth;
    const query = request.nextUrl.searchParams;
    const months = query.get("months");
    const horizon = parseHorizon({ months: months === "unlimited" ? null : Number(months), cadence: query.get("cadence") });
    if (!horizon) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const now = new Date();
    return NextResponse.json({
      horizonEnd: horizonEnd(formatDateToLocal(now), horizon.months, horizon.cadence),
      cancelCount: horizonCancelCount(id, horizon, now),
    });
  } catch (error) {
    return rotationErrorResponse(error, "Failed to preview the Outlook horizon:");
  }
}

export async function PUT(request: NextRequest, { params }: Context) {
  try {
    const { id } = await params;
    const auth = await authorize(request, id);
    if (auth instanceof NextResponse) return auth;
    const { rotation, userId } = auth;
    const limited = rateLimit(request, userId, "bundle-mutations", rotation.calendarId);
    if (limited) return limited;

    const horizon = parseHorizon(await readJson(request));
    if (!horizon) return NextResponse.json({ error: "invalid" }, { status: 400 });
    // The form only offers the fields while Outlook is on (SPEC 12.47).
    if (!rotation.outlookEnabled) return NextResponse.json({ error: "outlookDisabled" }, { status: 409 });

    const now = new Date();
    const cancelCount = horizonCancelCount(id, horizon, now);
    setOutlookHorizon(id, horizon);
    await logUserAction<OutlookHorizonChangedMetadata>({
      action: "outlook.horizon_changed",
      userId,
      resourceType: "rotation",
      resourceId: id,
      metadata: {
        rotationName: rotation.name,
        calendarId: rotation.calendarId,
        calendarName: calendarNameOf(rotation.calendarId),
        months: horizon.months,
        cadence: horizon.cadence,
        previousMonths: rotation.outlookHorizonMonths,
        previousCadence: rotation.outlookHorizonCadence,
        cancelCount,
      },
      request,
    });
    outlookWorker.kick(); // takes effect at once, not only at the next tick
    return NextResponse.json(outlookStatus(id, true, now));
  } catch (error) {
    return rotationErrorResponse(error, "Failed to save the Outlook horizon:");
  }
}
