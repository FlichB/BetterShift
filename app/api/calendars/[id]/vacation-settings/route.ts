// [fork] Urlaub switch of a calendar (SPEC 12.45).
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { calendars } from "@/lib/db/schema";
import { getSessionUser } from "@/lib/auth/sessions";
import { logUserAction } from "@/lib/audit-log";
import { rateLimit } from "@/lib/rate-limiter";
import { canAdministerRotationMembership, canManageRotations } from "@/lib/rotation/permissions";
import { calendarNameOf } from "@/lib/rotation/references";
import type { CalendarVacationToggledMetadata } from "@/lib/vacation/audit";
import { calendarHasRotation, isVacationSwitchOn, setVacationCalendar } from "@/lib/vacation/calendars";
import { readJson } from "@/lib/vacation/http";
import type { CalendarVacationSetting } from "@/lib/vacation/types";

type Context = { params: Promise<{ id: string }> };

const settingOf = async (calendarId: string, userId: string): Promise<CalendarVacationSetting> => ({
  // The explicit switch, not "has Urlaub": a rotation covers only its own members (SPEC 12.48).
  enabled: isVacationSwitchOn(calendarId),
  hasRotation: calendarHasRotation(calendarId),
  canToggle: await canAdministerRotationMembership(userId, calendarId), // [fork] SPEC 12.48
});

/** The session comes first, so that nobody without one learns whether a calendar exists. */
async function authorize(request: NextRequest, calendarId: string): Promise<{ userId: string } | NextResponse> {
  const user = await getSessionUser(request.headers);
  if (!user) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (!db.select({ id: calendars.id }).from(calendars).where(eq(calendars.id, calendarId)).get()) {
    return NextResponse.json({ error: "notFound" }, { status: 404 });
  }
  if (!(await canManageRotations(user.id, calendarId))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return { userId: user.id };
}

export async function GET(request: NextRequest, { params }: Context) {
  const { id } = await params;
  const auth = await authorize(request, id);
  if (auth instanceof NextResponse) return auth;
  return NextResponse.json(await settingOf(id, auth.userId));
}

export async function PUT(request: NextRequest, { params }: Context) {
  const { id } = await params;
  const auth = await authorize(request, id);
  if (auth instanceof NextResponse) return auth;
  // [fork] SPEC 12.48: switching on or off makes people members of an Urlaubskalender; admins only.
  if (!(await canAdministerRotationMembership(auth.userId, id))) {
    return NextResponse.json({ error: "adminOnly" }, { status: 403 });
  }
  const limited = rateLimit(request, auth.userId, "bundle-mutations", id);
  if (limited) return limited;
  const body = await readJson(request);
  const enabled = typeof body === "object" && body !== null ? (body as { enabled?: unknown }).enabled : undefined;
  if (typeof enabled !== "boolean") return NextResponse.json({ error: "invalid" }, { status: 400 });
  setVacationCalendar(id, enabled);
  await logUserAction<CalendarVacationToggledMetadata>({
    action: "calendar.vacation_toggled",
    userId: auth.userId,
    resourceType: "calendar",
    resourceId: id,
    metadata: { calendarId: id, calendarName: calendarNameOf(id), enabled },
    request,
  });
  return NextResponse.json(await settingOf(id, auth.userId));
}
