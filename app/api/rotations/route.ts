import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/sessions";
import { logUserAction } from "@/lib/audit-log";
import { rateLimit } from "@/lib/rate-limiter";
import { canAdministerRotationMembership, canManageRotations } from "@/lib/rotation/permissions";
import { calendarNameOf, checkRotationReferences } from "@/lib/rotation/references";
import { createRotation, listRotations } from "@/lib/rotation/service";
import { validateRotationInput } from "@/lib/rotation/validate";
import { readJson, rotationErrorResponse } from "@/lib/rotation/http";
import type { RotationCreatedMetadata } from "@/lib/rotation/audit";

export async function GET(request: NextRequest) {
  try {
    const calendarId = request.nextUrl.searchParams.get("calendarId");
    if (!calendarId) return NextResponse.json({ error: "calendarId" }, { status: 400 });
    const user = await getSessionUser(request.headers);
    if (!(await canManageRotations(user?.id, calendarId))) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    return NextResponse.json(listRotations(calendarId));
  } catch (error) {
    return rotationErrorResponse(error, "Failed to list rotations:");
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getSessionUser(request.headers);
    const parsed = validateRotationInput(await readJson(request));
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const input = parsed.value;

    if (!(await canManageRotations(user?.id, input.calendarId))) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    // [fork] SPEC 12.48: only admins create rotations.
    if (!(await canAdministerRotationMembership(user?.id, input.calendarId))) {
      return NextResponse.json({ error: "adminOnly" }, { status: 403 });
    }
    const rateLimitResponse = rateLimit(request, user?.id, "bundle-mutations", input.calendarId);
    if (rateLimitResponse) return rateLimitResponse;
    // [fork] SPEC 12.51: a new rotation has no plan end yet, so the automatic extension cannot be on.
    if (input.autoExtendEnabled) return NextResponse.json({ error: "autoExtendNoPlan" }, { status: 400 });

    const referenceError = await checkRotationReferences(input, user?.id);
    if (referenceError) return NextResponse.json({ error: referenceError }, { status: 400 });

    const rotation = createRotation(input, user?.id ?? null);
    await logUserAction<RotationCreatedMetadata>({
      action: "rotation.created",
      userId: user?.id,
      resourceType: "rotation",
      resourceId: rotation.id,
      metadata: {
        rotationName: rotation.name,
        calendarId: input.calendarId,
        calendarName: calendarNameOf(input.calendarId),
        memberCount: input.memberIds.length,
        perShift: input.perShift,
        memberIds: input.memberIds, // [fork] SPEC 12.48
      },
      request,
    });
    return NextResponse.json(rotation, { status: 201 });
  } catch (error) {
    return rotationErrorResponse(error, "Failed to create rotation:");
  }
}
