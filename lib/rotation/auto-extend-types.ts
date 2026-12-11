// [fork] SPEC 12.51: client-safe limits and types of "Automatisch fortschreiben" (no database imports).
import { horizonEnd } from "@/lib/outlook/horizon";
import type { BannedMember } from "@/lib/people/bans";
import type { PlanWarning } from "@/lib/rotation/plan";

export const AUTO_EXTEND_MIN_MONTHS = 1;
export const AUTO_EXTEND_MAX_MONTHS = 24;
export const DEFAULT_AUTO_EXTEND_MONTHS = 6;

/** Hard errors: nothing is written, the card shows them and the calendar owner gets one mail per error. */
export const AUTO_EXTEND_ERRORS = ["noPlan", "noOwner", "noMembers", "presetMissing", "presetArchived", "signupsDisabled"] as const;
export type AutoExtendErrorCode = (typeof AUTO_EXTEND_ERRORS)[number];

export type AutoExtendMailKind = "auto_extend_failed" | "auto_extend_holidays_missing";

/** What the last daily check found; shown on the rotation card. */
export interface AutoExtendStatus {
  /** Local YYYY-MM-DD of the last completed check. */
  checkedOn: string | null;
  /** Day of the last automatic extension and the target it planned up to. */
  extendedOn: string | null;
  extendedTo: string | null;
  error: AutoExtendErrorCode | null;
  /** Plan warnings and banned Teilnehmer of the last extension; they never stop it. */
  warnings: PlanWarning[];
  bannedMembers: BannedMember[];
  /** Years of the last extension in which the Feiertagskalender has no entry. */
  holidayGapYears: number[];
}

export function emptyAutoExtendStatus(): AutoExtendStatus {
  return { checkedOn: null, extendedOn: null, extendedTo: null, error: null, warnings: [], bannedMembers: [], holidayGapYears: [] };
}

/** Switch, lead, plan end and the last run of one rotation, as GET /api/rotations/[id]/auto-extend returns it. */
export interface AutoExtendInfo {
  enabled: boolean;
  months: number;
  planEnd: string | null;
  /** End of (this month + months) while switched on, else null. */
  target: string | null;
  status: AutoExtendStatus;
}

/** Last day the plan must reach: the end of (this month + months), so a new month arrives in one block. */
export function autoExtendTarget(today: string, months: number): string {
  return horizonEnd(today, months, "monthly")!;
}
