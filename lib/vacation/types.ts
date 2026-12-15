// [fork] Urlaub (SPEC 12.43, design docs/superpowers/specs/2026-10-28-urlaub-design.md).
import type { StaffingGap } from "@/lib/staffing/index";

export type VacationStatus = "pending" | "approved" | "rejected" | "withdrawn" | "cancelled";
export type ChangeKind = "change" | "cancel";
export type ChangeStatus = "pending" | "approved" | "rejected" | "withdrawn";
export type VacationNotificationKind =
  | "vacation_requested"
  | "vacation_change_requested"
  | "vacation_approved"
  | "vacation_rejected"
  | "vacation_change_approved"
  | "vacation_change_rejected"
  | "vacation_entered"
  | "vacation_changed"
  | "vacation_cancelled"
  | "vacation_swap_requested"
  | "vacation_swap_resolved";
export type VacationErrorCode =
  | "notFound"
  | "forbidden"
  | "invalid"
  | "notEligible"
  | "tooLong"
  | "begun"
  | "overlap"
  | "wrongStatus"
  | "changePending"
  | "rotationUnavailable"
  | "reasonRequired"
  | "invalidTime"
  | "assignmentMissing"
  | "assignmentInvalid"
  | "sentAffected"
  | "noOverlap";

export const MAX_VACATION_DAYS = 366;
export const MAX_NOTE_LENGTH = 500;

/** A date range, both ends inclusive. */
export interface DateRange {
  from: string;
  to: string;
}

/** A vacation's span: whole days, or one day from startTime to endTime (SPEC 12.46). */
export interface VacationSpan extends DateRange {
  startTime: string | null;
  endTime: string | null;
}

/** The actions that change approved vacations; each one previews first (SPEC 12.56: no regeneration). */
export type VacationAction =
  | { kind: "approve"; vacationId: string }
  | { kind: "enter"; userId: string; startDate: string; endDate: string; startTime: string | null; endTime: string | null }
  | { kind: "change"; vacationId: string; startDate: string; endDate: string; startTime: string | null; endTime: string | null }
  | { kind: "cancel"; vacationId: string }
  | { kind: "approveChange"; changeId: string };

export interface VacationChangeView {
  id: string;
  kind: ChangeKind;
  startDate: string | null;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  note: string | null;
  status: ChangeStatus;
  decisionNote: string | null;
}

export interface VacationView {
  id: string;
  user: { id: string; name: string; nickname: string | null }; // [fork] SPEC 12.49
  startDate: string;
  endDate: string;
  startTime: string | null;
  endTime: string | null;
  note: string | null;
  status: VacationStatus;
  decisionNote: string | null;
  /** Entered by the Verwaltung rather than requested by the person. */
  direct: boolean;
  pendingChange: VacationChangeView | null;
  /** [fork] SPEC 12.56: dates of not yet begun duties of the person inside the vacation. */
  overlaps: string[];
  /** [fork] SPEC 12.56: "Diensttausch anfordern" was used and the request is still pending. */
  swapRequested: boolean;
}

/** [fork] SPEC 12.58: a colleague's vacation as staff see it – no notes, no change requests, no overlaps. */
export interface ColleagueVacation {
  id: string;
  user: { id: string; name: string; nickname: string | null };
  startDate: string;
  endDate: string;
  startTime: string | null;
  endTime: string | null;
  status: "pending" | "approved";
}

export interface VacationBoard {
  mine: VacationView[];
  /** Approved and pending vacations of everyone the caller manages, for the Urlaubskalender. */
  team: VacationView[];
  /** Pending requests and pending change requests the caller decides. */
  requests: VacationView[];
  people: { id: string; name: string; nickname: string | null }[]; // [fork] SPEC 12.49
  /** [fork] SPEC 12.58: approved and pending vacations of people sharing an Urlaubskalender with the caller, minus the caller and the people they manage. */
  colleagues: ColleagueVacation[];
  /** [fork] SPEC 12.58: the rows of the Urlaubskalender – managed people plus everyone sharing an Urlaubskalender with the caller. */
  calendarPeople: { id: string; name: string; nickname: string | null }[];
  isManager: boolean;
  canRequest: boolean;
  /** Failing Outlook events of the managed people's vacations; null when there are none or the caller is no manager. */
  outlookIssues: { failed: number; message: string } | null;
}

/** SPEC 12.45: the calendar's Urlaub switch. Rotation members always have Urlaub there; the switch covers everyone else. */
export interface CalendarVacationSetting {
  /** The explicit switch (SPEC 12.48), also in a calendar with a rotation. */
  enabled: boolean;
  hasRotation: boolean;
  /** [fork] SPEC 12.48: only admins with canManageRotations switch Urlaub on or off. */
  canToggle: boolean;
  /** [fork] SPEC 12.52: "Urlaub in Outlook ans Team schicken". */
  teamOutlook: boolean;
  /** [fork] SPEC 12.53: switching the team switch on asks for confirmation only when office@ really sends. */
  outlookConfigured: boolean;
}

/** [fork] SPEC 12.53/12.54: events the team switch would add the team to, and distinct team invitees. */
export interface TeamPreview {
  events: number;
  people: number;
  /** Sum of team attendees over all events (the holders are invited anyway). */
  invitations: number;
}

/** [fork] SPEC 12.56: a not yet begun Platz the person holds on one of their vacation days. */
export interface Overlap {
  rotationId: string;
  rotationName: string;
  calendarId: string;
  shiftId: string;
  date: string;
}
/** [fork] SPEC 12.56: who takes the overlapped Platz and which of their duties the person gets back. */
export interface Assignment {
  shiftId: string;
  substituteId: string;
  counterShiftId: string;
}
/** [fork] SPEC 12.56: what the Verwaltung confirmed in the dialog. */
export interface Decision {
  assignments: Assignment[];
  /** "Trotzdem genehmigen": already sent Outlook events change. */
  confirmSent: boolean;
}
export interface SubstituteOption {
  userId: string;
  name: string;
  counters: { shiftId: string; date: string; sent: boolean }[];
}
export interface OverlapPreview extends Overlap {
  options: SubstituteOption[];
  suggestion: { substituteId: string; counterShiftId: string } | null;
}
export interface SentAffected {
  userId: string;
  name: string;
  items: { kind: "duty" | "dayOff"; date: string }[];
}
export interface VacationPreview {
  overlaps: OverlapPreview[];
  /** The assignments the preview was computed for (given ones, else the suggestions). */
  assignments: Assignment[];
  sentAffected: SentAffected[];
  /** Werktage below the Mindestbesetzung after the action (SPEC 12.44). */
  staffing: StaffingGap[];
  /** The complete set of assignments does not fit together (e.g. the same Rücktausch twice); confirming would fail. */
  invalid: boolean;
  /** [fork] SPEC 12.57: dates of duties (overlapped or Rücktausch) left without an experienced person by the assignments. */
  noExperienced: string[];
}
/** [fork] SPEC 12.56: what an action reports back for its audit entry. */
export interface DecisionOutcome {
  /** Already sent Outlook events the confirmed assignments changed ("Trotzdem genehmigen"). */
  sentAffected: SentAffected[];
}
