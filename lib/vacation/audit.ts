// [fork] Typed audit metadata for Urlaub events. Passed as the generic of
// logUserAction<T>()/logSystemEvent<T>() so lib/audit-log.ts's union stays untouched.
import { logUserAction } from "@/lib/audit-log";
import type { Assignment, Decision, DecisionOutcome, SentAffected, VacationNotificationKind } from "@/lib/vacation/types";

export interface VacationNotificationFailedMetadata {
  kind: VacationNotificationKind;
  vacationId: string;
  attempts: number;
  message: string;
}

/** The Urlaub switch of a calendar (action "calendar.vacation_toggled"). */
export interface CalendarVacationToggledMetadata {
  calendarId: string;
  calendarName: string;
  enabled: boolean;
}

/** [fork] SPEC 12.52: "Urlaub in Outlook ans Team schicken" of a calendar (action "calendar.vacation_team_outlook_toggled"). */
export interface CalendarVacationTeamOutlookToggledMetadata {
  calendarId: string;
  calendarName: string;
  enabled: boolean;
}

export type VacationAuditAction =
  | "vacation.requested"
  | "vacation.approved"
  | "vacation.rejected"
  | "vacation.withdrawn"
  | "vacation.entered"
  | "vacation.changed"
  | "vacation.cancelled"
  | "vacation.change_requested"
  | "vacation.change_approved"
  | "vacation.change_rejected"
  | "vacation.change_withdrawn"
  | "vacation.swap_requested";

export interface VacationAuditMetadata {
  vacationId: string;
  holderUserId: string;
  startDate: string;
  endDate: string;
  /** SPEC 12.46: the time of day of a timed absence; null for whole days. */
  startTime?: string | null;
  endTime?: string | null;
  previousStart?: string;
  previousEnd?: string;
  previousStartTime?: string | null;
  previousEndTime?: string | null;
  changeKind?: "change" | "cancel";
  note?: string | null;
  /** [fork] SPEC 12.56: who took which overlapped duty (Ersatz and Rücktausch). */
  assignments?: Assignment[];
  /** [fork] SPEC 12.56: "Trotzdem genehmigen" was confirmed for already sent Outlook events. */
  sentConfirmed?: boolean;
  /** [fork] SPEC 12.56: who had already got the Outlook events that "Trotzdem genehmigen" changed. */
  sentAffected?: SentAffected[];
}

/** [fork] SPEC 12.56: the audit fields of an Ersatz/Rücktausch decision; empty when there was nothing to decide. */
export function decisionAudit(decision: Decision, outcome: DecisionOutcome): Partial<VacationAuditMetadata> {
  return {
    ...(decision.assignments.length > 0 || decision.confirmSent ? { assignments: decision.assignments, sentConfirmed: decision.confirmSent } : {}),
    ...(decision.confirmSent && outcome.sentAffected.length > 0 ? { sentAffected: outcome.sentAffected } : {}),
  };
}

/**
 * Audit entry for a vacation action; `vacation` is the row after the action. Never throws: the
 * action is already committed, so a failed audit write must not answer 500.
 */
export async function logVacationAction(
  action: VacationAuditAction,
  actorId: string,
  vacation: { id: string; userId: string; startDate: string; endDate: string; startTime?: string | null; endTime?: string | null },
  request: Request,
  extra: Partial<VacationAuditMetadata> = {}
): Promise<void> {
  try {
    await logUserAction<VacationAuditMetadata>({
      action,
      userId: actorId,
      resourceType: "vacation",
      resourceId: vacation.id,
      metadata: {
        vacationId: vacation.id,
        holderUserId: vacation.userId,
        startDate: vacation.startDate,
        endDate: vacation.endDate,
        startTime: vacation.startTime ?? null,
        endTime: vacation.endTime ?? null,
        ...extra,
      },
      request,
    });
  } catch (error) {
    console.error(`[Urlaub] Audit entry ${action} for vacation ${vacation.id} failed:`, error);
  }
}
