// [fork] SPEC 12.57: experienced holders-to-be for the forced-swap sheet. Verwaltung only.
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/sessions";
import { db } from "@/lib/db";
import { shiftExperience } from "@/lib/rotation/experience";
import { rotationErrorResponse } from "@/lib/rotation/http";
import { canManageRotations } from "@/lib/rotation/permissions";
import { dutyCalendarId } from "@/lib/swap/service";

export async function GET(request: NextRequest) {
  try {
    const shiftId = request.nextUrl.searchParams.get("shiftId");
    const calendarId = shiftId ? dutyCalendarId(shiftId) : null;
    if (!shiftId || !calendarId) return NextResponse.json({ error: "notFound" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!(await canManageRotations(user?.id, calendarId))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const s = shiftExperience(db, shiftId);
    return NextResponse.json({ experiencedIds: s ? [...s.experienced] : null });
  } catch (error) {
    return rotationErrorResponse(error, "Failed to load the experience of a duty:");
  }
}
