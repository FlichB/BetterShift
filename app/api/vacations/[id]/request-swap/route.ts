// [fork] Urlaub: the Verwaltung asks for a Diensttausch of a vacation that overlaps the person's duty (SPEC 12.56).
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { outlookWorker } from "@/lib/outlook/worker";
import { logVacationAction } from "@/lib/vacation/audit";
import { requireManagerOf, vacationError, vacationErrorResponse, vacationSession } from "@/lib/vacation/http";
import { vacations } from "@/lib/vacation/schema";
import { requestSwap } from "@/lib/vacation/service";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await vacationSession(request);
    if (session instanceof NextResponse) return session;
    const row = db.select().from(vacations).where(eq(vacations.id, id)).get();
    if (!row) return vacationError("notFound");
    const denied = await requireManagerOf(session.userId, row.userId);
    if (denied) return denied;
    const updated = requestSwap(id, session.userId, new Date());
    await logVacationAction("vacation.swap_requested", session.userId, updated, request);
    outlookWorker.kick();
    return NextResponse.json(updated);
  } catch (error) {
    return vacationErrorResponse(error, "Failed to request a Diensttausch:");
  }
}
