// [fork] SPEC 12.51: switch, lead, plan end and the last run of "Automatisch fortschreiben" for form and card.
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/sessions";
import { autoExtendInfo } from "@/lib/rotation/auto-extend";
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
    return NextResponse.json(autoExtendInfo(rotation, new Date()));
  } catch (error) {
    return rotationErrorResponse(error, "Failed to load the automatic extension:");
  }
}
