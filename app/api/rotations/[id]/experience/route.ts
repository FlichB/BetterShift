// [fork] SPEC 12.57: upcoming duties without an experienced person, for the rotation card. Verwaltung only.
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/sessions";
import { db } from "@/lib/db";
import { formatDateToLocal } from "@/lib/date-utils";
import { experienceStatus } from "@/lib/rotation/experience";
import { rotationErrorResponse } from "@/lib/rotation/http";
import { canManageRotations } from "@/lib/rotation/permissions";
import { getRotation } from "@/lib/rotation/service";

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const rotation = getRotation(id);
    if (!rotation) return NextResponse.json({ error: "notFound" }, { status: 404 });
    const user = await getSessionUser(request.headers);
    if (!(await canManageRotations(user?.id, rotation.calendarId))) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    return NextResponse.json(experienceStatus(db, id, formatDateToLocal(new Date())));
  } catch (error) {
    return rotationErrorResponse(error, "Failed to load the experience status:");
  }
}
