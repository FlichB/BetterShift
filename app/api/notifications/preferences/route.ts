// [fork] Own swap-notification switches (spec 12.27).
import { NextRequest, NextResponse } from "next/server";
import { isAuthEnabled } from "@/lib/auth/feature-flags";
import { getSessionUser } from "@/lib/auth/sessions";
import { rateLimit } from "@/lib/rate-limiter";
import { getPreferences, setPreferences, validatePreferences } from "@/lib/notify/preferences";
import type { NotificationSettings } from "@/lib/notify/types";
import { isOutlookConfigured } from "@/lib/outlook/config";
import { outlookWorker } from "@/lib/outlook/worker"; // [fork] SPEC 12.52
import { readJson } from "@/lib/rotation/http";
import { managesAnyRotations } from "@/lib/rotation/permissions"; // [fork] SPEC 12.57

const notFound = () => NextResponse.json({ error: "notFound" }, { status: 404 });
const unauthorized = () => NextResponse.json({ error: "forbidden" }, { status: 401 });

export async function GET(request: NextRequest) {
  if (!isAuthEnabled()) return notFound();
  const user = await getSessionUser(request.headers);
  if (!user) return unauthorized();
  const body: NotificationSettings = {
    configured: isOutlookConfigured(),
    preferences: getPreferences(user.id),
    managesRotations: await managesAnyRotations(user.id), // [fork] SPEC 12.57
  };
  return NextResponse.json(body);
}

export async function PUT(request: NextRequest) {
  if (!isAuthEnabled()) return notFound();
  const user = await getSessionUser(request.headers);
  if (!user) return unauthorized();
  const rateLimitResponse = rateLimit(request, user.id, "swap-mutations");
  if (rateLimitResponse) return rateLimitResponse;
  const input = validatePreferences(await readJson(request));
  if (!input) return NextResponse.json({ error: "invalid" }, { status: 400 });
  // [fork] SPEC 12.52/12.57: an older client does not know the newer switches – keep the stored values.
  const stored = getPreferences(user.id);
  const preferences = {
    ...input,
    othersVacations: input.othersVacations ?? stored.othersVacations,
    noExperienced: input.noExperienced ?? stored.noExperienced,
  };
  const body: NotificationSettings = {
    configured: isOutlookConfigured(),
    preferences: setPreferences(user.id, preferences),
    managesRotations: await managesAnyRotations(user.id), // [fork] SPEC 12.57
  };
  outlookWorker.kick(); // [fork] SPEC 12.52: "othersVacations" changes the invitees of team events
  return NextResponse.json(body);
}
