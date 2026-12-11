// [fork] Urlaub switch of a calendar (SPEC 12.45) and "Urlaub in Outlook ans Team schicken" (SPEC 12.52, 12.53).
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { calendars } from "@/lib/db/schema";
import { getSessionUser } from "@/lib/auth/sessions";
import { logUserAction } from "@/lib/audit-log";
import { isOutlookConfigured } from "@/lib/outlook/config";
import { teamPreview } from "@/lib/outlook/team-preview";
import { outlookWorker } from "@/lib/outlook/worker";
import { rateLimit } from "@/lib/rate-limiter";
import { canAdministerRotationMembership, canManageRotations } from "@/lib/rotation/permissions";
import { calendarNameOf } from "@/lib/rotation/references";
import type { CalendarVacationTeamOutlookToggledMetadata, CalendarVacationToggledMetadata } from "@/lib/vacation/audit";
import { calendarHasRotation, isVacationSwitchOn, isVacationTeamOutlookOn, setVacationCalendar, setVacationTeamOutlook } from "@/lib/vacation/calendars";
import { readJson } from "@/lib/vacation/http";
import type { CalendarVacationSetting } from "@/lib/vacation/types";

type Context = { params: Promise<{ id: string }> };

const settingOf = async (calendarId: string, userId: string): Promise<CalendarVacationSetting> => ({
  // The explicit switch, not "has Urlaub": a rotation covers only its own members (SPEC 12.48).
  enabled: isVacationSwitchOn(calendarId),
  hasRotation: calendarHasRotation(calendarId),
  canToggle: await canAdministerRotationMembership(userId, calendarId), // [fork] SPEC 12.48
  teamOutlook: isVacationTeamOutlookOn(calendarId), // [fork] SPEC 12.52
  outlookConfigured: isOutlookConfigured(), // [fork] SPEC 12.53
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

/** Exactly one boolean switch per request: { enabled } or { teamOutlook } (SPEC 12.52). */
function parseSwitch(body: unknown): { field: "enabled" | "teamOutlook"; value: boolean } | null {
  if (typeof body !== "object" || body === null) return null;
  const { enabled, teamOutlook } = body as { enabled?: unknown; teamOutlook?: unknown };
  if (enabled !== undefined && teamOutlook !== undefined) return null;
  if (typeof enabled === "boolean") return { field: "enabled", value: enabled };
  if (typeof teamOutlook === "boolean") return { field: "teamOutlook", value: teamOutlook };
  return null;
}

export async function GET(request: NextRequest, { params }: Context) {
  const { id } = await params;
  const auth = await authorize(request, id);
  if (auth instanceof NextResponse) return auth;
  // [fork] SPEC 12.53: preview for the confirmation before switching the team switch on; admins only like the switch.
  if (request.nextUrl.searchParams.get("preview") === "team") {
    if (!(await canAdministerRotationMembership(auth.userId, id))) return NextResponse.json({ error: "adminOnly" }, { status: 403 });
    const limited = rateLimit(request, auth.userId, "bundle-mutations", id);
    if (limited) return limited;
    return NextResponse.json(teamPreview(id, new Date()));
  }
  return NextResponse.json(await settingOf(id, auth.userId));
}

export async function PUT(request: NextRequest, { params }: Context) {
  const { id } = await params;
  const auth = await authorize(request, id);
  if (auth instanceof NextResponse) return auth;
  // [fork] SPEC 12.48: switching on or off makes people members of an Urlaubskalender; admins only. Same for SPEC 12.52.
  if (!(await canAdministerRotationMembership(auth.userId, id))) {
    return NextResponse.json({ error: "adminOnly" }, { status: 403 });
  }
  const limited = rateLimit(request, auth.userId, "bundle-mutations", id);
  if (limited) return limited;
  const parsed = parseSwitch(await readJson(request));
  if (!parsed) return NextResponse.json({ error: "invalid" }, { status: 400 });
  const metadata = { calendarId: id, calendarName: calendarNameOf(id), enabled: parsed.value };
  if (parsed.field === "enabled") {
    setVacationCalendar(id, parsed.value);
    await logUserAction<CalendarVacationToggledMetadata>({
      action: "calendar.vacation_toggled",
      userId: auth.userId,
      resourceType: "calendar",
      resourceId: id,
      metadata,
      request,
    });
  } else {
    setVacationTeamOutlook(id, parsed.value);
    await logUserAction<CalendarVacationTeamOutlookToggledMetadata>({
      action: "calendar.vacation_team_outlook_toggled",
      userId: auth.userId,
      resourceType: "calendar",
      resourceId: id,
      metadata,
      request,
    });
  }
  // [fork] SPEC 12.52: both switches change who gets a team event; sync at once, not only at the next tick.
  outlookWorker.kick();
  return NextResponse.json(await settingOf(id, auth.userId));
}
