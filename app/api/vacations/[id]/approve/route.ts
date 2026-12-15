// [fork] Urlaub: the Verwaltung approves a request and the person's rotations are replanned (SPEC 12.43).
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { outlookWorker } from "@/lib/outlook/worker";
import { decisionAudit, logVacationAction } from "@/lib/vacation/audit";
import { readJson, requireManagerOf, vacationError, vacationErrorResponse, vacationSession } from "@/lib/vacation/http";
import { vacations } from "@/lib/vacation/schema";
import { approveVacation } from "@/lib/vacation/service";
import type { DecisionOutcome } from "@/lib/vacation/types";
import { parseDecision } from "@/lib/vacation/validate";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const session = await vacationSession(request);
    if (session instanceof NextResponse) return session;
    const row = db.select().from(vacations).where(eq(vacations.id, id)).get();
    if (!row) return vacationError("notFound");
    const denied = await requireManagerOf(session.userId, row.userId);
    if (denied) return denied;
    // [fork] SPEC 12.56: Ersatz/Rücktausch choices and the confirmation for already sent events.
    const decision = parseDecision(await readJson(request));
    if (!decision.ok) return vacationError("invalid");
    const outcome: DecisionOutcome = { sentAffected: [] };
    const updated = await approveVacation(id, session.userId, new Date(), decision.value, outcome);
    await logVacationAction("vacation.approved", session.userId, updated, request, decisionAudit(decision.value, outcome));
    outlookWorker.kick();
    return NextResponse.json(updated);
  } catch (error) {
    return vacationErrorResponse(error, "Failed to approve vacation:");
  }
}
