// [fork] Urlaub: the Verwaltung approves a change or cancel request and the rotations are replanned (SPEC 12.43).
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { outlookWorker } from "@/lib/outlook/worker";
import { decisionAudit, logVacationAction } from "@/lib/vacation/audit";
import { readJson, requireManagerOf, vacationError, vacationErrorResponse, vacationSession } from "@/lib/vacation/http";
import { vacationChanges, vacations } from "@/lib/vacation/schema";
import { approveChange } from "@/lib/vacation/service";
import type { DecisionOutcome } from "@/lib/vacation/types";
import { parseDecision } from "@/lib/vacation/validate";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await vacationSession(request);
    if (session instanceof NextResponse) return session;
    const change = db.select().from(vacationChanges).where(eq(vacationChanges.id, id)).get();
    const before = change ? db.select().from(vacations).where(eq(vacations.id, change.vacationId)).get() : null;
    if (!change || !before) return vacationError("notFound");
    const denied = await requireManagerOf(session.userId, before.userId);
    if (denied) return denied;
    const decision = parseDecision(await readJson(request)); // [fork] SPEC 12.56
    if (!decision.ok) return vacationError("invalid");
    const outcome: DecisionOutcome = { sentAffected: [] };
    const updated = await approveChange(id, session.userId, new Date(), decision.value, outcome);
    const after = db.select().from(vacations).where(eq(vacations.id, before.id)).get() ?? before;
    await logVacationAction("vacation.change_approved", session.userId, after, request, {
      changeKind: change.kind,
      previousStart: before.startDate,
      previousEnd: before.endDate,
      previousStartTime: before.startTime,
      previousEndTime: before.endTime,
      ...decisionAudit(decision.value, outcome),
    });
    outlookWorker.kick();
    return NextResponse.json(updated);
  } catch (error) {
    return vacationErrorResponse(error, "Failed to approve vacation change:");
  }
}
