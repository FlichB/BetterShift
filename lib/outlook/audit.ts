// [fork] Typed audit metadata for Outlook sync and notification events. Passed as the generic of
// logUserAction<T>()/logSystemEvent<T>() so lib/audit-log.ts's union stays untouched.
import type { HorizonCadence } from "@/lib/outlook/horizon";

export interface OutlookToggleMetadata {
  rotationName: string;
  calendarId: string;
  calendarName: string;
}

/** One duty whose event could not be synced; logged on the first failure only. */
export interface OutlookSyncFailedMetadata {
  rotationId: string | null;
  shiftId: string;
  date: string;
  message: string;
}

export interface OutlookAuthFailedMetadata {
  message: string;
  pausedMinutes: number;
}

export interface NotificationFailedMetadata {
  kind: string;
  swapId: string;
  message: string;
}

/** [fork] SPEC 12.47: months ahead or cadence of a rotation's Outlook events changed. */
export interface OutlookHorizonChangedMetadata extends OutlookToggleMetadata {
  months: number | null;
  cadence: HorizonCadence;
  previousMonths: number | null;
  previousCadence: HorizonCadence;
  /** Invitations the change cancels (Schließtermine not counted). */
  cancelCount: number;
}

/** [fork] SPEC 12.55: an admin confirmed "office@ abgleichen"; `count` events are queued for cancellation. */
export interface OutlookCleanupStartedMetadata {
  runId: string;
  count: number;
  /** Orphans the preview showed that were gone or owned again at confirmation and therefore left out. */
  dropped: number;
  dryRun: boolean;
}

/** [fork] SPEC 12.55: the queue of one "office@ abgleichen" run is done. */
export interface OutlookCleanupFinishedMetadata {
  runId: string;
  total: number;
  cancelled: number;
  /** Already gone in office@, begun meanwhile, or taken over by a live entry. */
  skipped: number;
  failed: number;
}
