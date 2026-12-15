import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/sessions";
import { logUserAction } from "@/lib/audit-log";
import { rateLimit } from "@/lib/rate-limiter";
import { outlookWorker } from "@/lib/outlook/worker";
import { hasPlanEnd, resetAutoExtendCheck } from "@/lib/rotation/auto-extend"; // [fork] SPEC 12.51
import { canAdministerRotationMembership, canManageRotations } from "@/lib/rotation/permissions";
import { calendarNameOf, checkRotationReferences } from "@/lib/rotation/references";
import { deleteRotation, getRotation, updateRotation } from "@/lib/rotation/service";
import { addedMemberIds, checkPastReinforcedDates, validateRotationInput } from "@/lib/rotation/validate";
import { readJson, rotationErrorResponse } from "@/lib/rotation/http";
import type { RotationDeletedMetadata, RotationUpdatedMetadata } from "@/lib/rotation/audit";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Context) {
  try {
    const { id } = await params;
    const rotation = getRotation(id);
    if (!rotation) return NextResponse.json({ error: "notFound" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!(await canManageRotations(user?.id, rotation.calendarId))) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    return NextResponse.json(rotation);
  } catch (error) {
    return rotationErrorResponse(error, "Failed to load rotation:");
  }
}

export async function PUT(request: NextRequest, { params }: Context) {
  try {
    const { id } = await params;
    const existing = getRotation(id);
    if (!existing) return NextResponse.json({ error: "notFound" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!(await canManageRotations(user?.id, existing.calendarId))) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    const rateLimitResponse = rateLimit(request, user?.id, "bundle-mutations", existing.calendarId);
    if (rateLimitResponse) return rateLimitResponse;

    const body = await readJson(request);
    const parsed = validateRotationInput(body);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    // [fork] Jahresausgleich: a caller that leaves the switch out keeps the stored value.
    const keepsSwitch = (body as Record<string, unknown>).yearlyFairness === undefined; // validated: an object
    // [fork] Mindestbesetzung: the same for the minimum staffing.
    const keepsMinPresent = (body as Record<string, unknown>).minPresent === undefined;
    const kept = keepsSwitch ? { ...parsed.value, yearlyFairness: existing.yearlyFairness } : parsed.value;
    const keptMin = keepsMinPresent ? { ...kept, minPresent: existing.minPresent } : kept;
    // [fork] SPEC 12.57: the same for the experience rule and the marks; stored marks of removed Teilnehmer drop out.
    const sent = body as Record<string, unknown>; // validated: an object
    const keptRule =
      sent.requireExperienced === undefined ? { ...keptMin, requireExperienced: existing.requireExperienced } : keptMin;
    const input =
      sent.experiencedIds === undefined
        ? { ...keptRule, experiencedIds: existing.experiencedIds.filter((id) => keptRule.memberIds.includes(id)) }
        : keptRule;
    if (input.requireExperienced && input.perShift < 2) {
      return NextResponse.json({ error: "requireExperienced" }, { status: 400 });
    }
    if (input.calendarId !== existing.calendarId) {
      return NextResponse.json({ error: "calendarId" }, { status: 400 });
    }
    // [fork] SPEC 12.48: only admins add Teilnehmer; reordering and removing stay with the Verwaltung.
    const added = addedMemberIds(existing.memberIds, input.memberIds);
    const removed = addedMemberIds(input.memberIds, existing.memberIds);
    if (added.length > 0 && !(await canAdministerRotationMembership(user?.id, existing.calendarId))) {
      return NextResponse.json({ error: "adminOnly" }, { status: 403 });
    }
    const pastError = checkPastReinforcedDates(existing.reinforcedDates, input.reinforcedDates);
    if (pastError) return NextResponse.json({ error: pastError }, { status: 400 });
    const referenceError = await checkRotationReferences(input, user?.id, existing.holidayCalendarId, existing.memberIds);
    if (referenceError) return NextResponse.json({ error: referenceError }, { status: 400 });
    // [fork] SPEC 12.51: only admins change switch or lead; omitted or unchanged values pass for the Verwaltung.
    const autoChanged =
      (input.autoExtendEnabled !== undefined && input.autoExtendEnabled !== existing.autoExtendEnabled) ||
      (input.autoExtendMonths !== undefined && input.autoExtendMonths !== existing.autoExtendMonths);
    if (autoChanged && !(await canAdministerRotationMembership(user?.id, existing.calendarId))) {
      return NextResponse.json({ error: "adminOnly" }, { status: 403 });
    }
    // [fork] SPEC 12.51: switching "Automatisch fortschreiben" on needs a plan end (one generation with preview).
    const autoTurnsOn = input.autoExtendEnabled === true && !existing.autoExtendEnabled;
    if (autoTurnsOn && !hasPlanEnd(id)) return NextResponse.json({ error: "autoExtendNoPlan" }, { status: 400 });

    const rotation = updateRotation(id, input);
    // [fork] SPEC 12.51: every save of a switched-on rotation → the next hourly run checks it again (clears a fixed error).
    if (rotation.autoExtendEnabled) resetAutoExtendCheck(id);
    await logUserAction<RotationUpdatedMetadata>({
      action: "rotation.updated",
      userId: user?.id,
      resourceType: "rotation",
      resourceId: id,
      metadata: {
        rotationName: rotation.name,
        calendarId: rotation.calendarId,
        calendarName: calendarNameOf(rotation.calendarId),
        memberCount: input.memberIds.length,
        startDate: input.startDate,
        addedMemberIds: added, // [fork] SPEC 12.48
        removedMemberIds: removed, // [fork] SPEC 12.48
        // [fork] SPEC 12.57: the experience switch (only when it changed) and the marks set or cleared.
        ...(input.requireExperienced !== existing.requireExperienced && {
          requireExperienced: { before: existing.requireExperienced, after: input.requireExperienced },
        }),
        addedExperiencedIds: addedMemberIds(existing.experiencedIds, input.experiencedIds),
        removedExperiencedIds: addedMemberIds(input.experiencedIds, existing.experiencedIds),
      },
      request,
    });
    outlookWorker.kick();
    return NextResponse.json(rotation);
  } catch (error) {
    return rotationErrorResponse(error, "Failed to update rotation:");
  }
}

export async function DELETE(request: NextRequest, { params }: Context) {
  try {
    const { id } = await params;
    const existing = getRotation(id);
    if (!existing) return NextResponse.json({ error: "notFound" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!(await canManageRotations(user?.id, existing.calendarId))) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    const rateLimitResponse = rateLimit(request, user?.id, "bundle-mutations", existing.calendarId);
    if (rateLimitResponse) return rateLimitResponse;

    const deleteFutureDuties = request.nextUrl.searchParams.get("deleteFutureDuties") === "1";
    const { deletedDuties } = deleteRotation(id, { deleteFutureDuties }, new Date());
    await logUserAction<RotationDeletedMetadata>({
      action: "rotation.deleted",
      userId: user?.id,
      resourceType: "rotation",
      resourceId: id,
      metadata: {
        rotationName: existing.name,
        calendarId: existing.calendarId,
        calendarName: calendarNameOf(existing.calendarId),
        deletedDuties,
      },
      request,
    });
    outlookWorker.kick();
    return NextResponse.json({ deletedDuties });
  } catch (error) {
    return rotationErrorResponse(error, "Failed to delete rotation:");
  }
}
