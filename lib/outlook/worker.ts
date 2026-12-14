// [fork] In-process scheduler for the Outlook sync and the notification outbox (spec 12.25).
// Same single-instance assumption as autoSyncService: no coordination across replicas.
import { logSystemEvent } from "@/lib/audit-log";
import { formatDateToLocal } from "@/lib/date-utils";
import { dispatchDayOffNotifications } from "@/lib/dayoff/dispatch"; // [fork]
import { dispatchVacationNotifications } from "@/lib/vacation/dispatch"; // [fork] Urlaub
import { dispatchAutoExtendNotifications } from "@/lib/rotation/auto-extend-mail"; // [fork] SPEC 12.51
import { dispatchNotifications } from "@/lib/notify/dispatch";
import { renderEventBody } from "@/lib/notify/render";
import { getMailTranslator, type MailTranslator } from "@/lib/notify/translator";
import type { OutlookAuthFailedMetadata } from "@/lib/outlook/audit";
import { getOutlookConfig, type OutlookConfig } from "@/lib/outlook/config";
import { graphClientFor, type GraphClient } from "@/lib/outlook/graph-client";
import { syncOutlook, verifyOutlook, type SyncFailure, type SyncOptions } from "@/lib/outlook/sync";
import { processCleanupQueue } from "@/lib/outlook/cleanup"; // [fork] SPEC 12.55

const AUTH_PAUSE_MINUTES = 15;
const KICK_DEBOUNCE_MS = 2_000;
const FULL_RUN_HOUR = 3;

interface WorkerState {
  interval: ReturnType<typeof setInterval> | null;
  kickTimer: ReturnType<typeof setTimeout> | null;
  running: Promise<void> | null;
  rerun: boolean;
  pausedUntil: number;
  lastFullRunDate: string | null;
  client: GraphClient | null;
}

// Next.js may load instrumentation.ts and route handlers as separate module instances;
// globalThis lets kick() from a route reach the timer started at boot.
const globalWorker = globalThis as typeof globalThis & { __bettershiftOutlookWorker?: WorkerState };
const state: WorkerState = (globalWorker.__bettershiftOutlookWorker ??= {
  interval: null,
  kickTimer: null,
  running: null,
  rerun: false,
  pausedUntil: 0,
  lastFullRunDate: null,
  client: null,
});

/** The nightly full reconcile runs on the first tick at or after 03:00 local time each day. */
export function isFullRunDue(lastDate: string | null, now: Date): boolean {
  return now.getHours() >= FULL_RUN_HOUR && formatDateToLocal(now) !== lastDate;
}

async function pause(message: string): Promise<void> {
  state.pausedUntil = Date.now() + AUTH_PAUSE_MINUTES * 60_000;
  state.client = null; // pick up fresh credentials after the pause
  console.error(`[Outlook] Graph rejected the credentials, pausing ${AUTH_PAUSE_MINUTES} minutes: ${message}`);
  await logSystemEvent<OutlookAuthFailedMetadata>({
    action: "outlook.auth_failed",
    resourceType: "outlook",
    metadata: { message, pausedMinutes: AUTH_PAUSE_MINUTES },
  });
}

async function logFailures(failures: SyncFailure[]): Promise<void> {
  for (const failure of failures) {
    await logSystemEvent<SyncFailure>({
      action: "outlook.sync_failed",
      resourceType: failure.rotationId ? "rotation" : "vacation", // [fork] Urlaub events have no rotation
      resourceId: failure.rotationId ?? failure.shiftId,
      metadata: failure,
    });
  }
}

/** Event body and cancel texts in the mail locale; an event beyond the horizon says when it comes back (SPEC 12.47). */
export function syncTexts(t: MailTranslator, appUrl: string): Pick<SyncOptions, "renderBody" | "cancelComment" | "horizonCancelComment" | "vacationCancelComment" | "teamCancelComment" | "teamHorizonCancelComment"> {
  return {
    renderBody: (event) => renderEventBody(t, appUrl, event.details),
    cancelComment: t("outlook.cancelComment"),
    vacationCancelComment: t("outlook.vacationCancelComment"), // [fork] SPEC 12.52
    teamCancelComment: t("outlook.teamCancelComment"), // [fork] SPEC 12.53/12.54
    teamHorizonCancelComment: (months) => t("outlook.teamHorizonCancelComment", { months }), // [fork] SPEC 12.53/12.54
    horizonCancelComment: (months) => t("outlook.horizonCancelComment", { months }),
  };
}

async function runOnce(): Promise<void> {
  const config = getOutlookConfig();
  if (!config || Date.now() < state.pausedUntil) return;
  const client = (state.client ??= graphClientFor(config));
  const now = new Date();

  if (isFullRunDue(state.lastFullRunDate, now)) {
    const verified = await verifyOutlook(client, now);
    if (verified.authError) return pause(verified.authError);
    if (!verified.throttled) state.lastFullRunDate = formatDateToLocal(now);
  }

  const { t } = await getMailTranslator();
  // [fork] SPEC 12.55: the "office@ abgleichen" queue shares the call limit, after the sync's own cancels.
  const cleanupComment = t("outlook.cleanupCancelComment");
  const sync = await syncOutlook(client, now, {
    ...syncTexts(t, config.appUrl),
    afterCancels: (budget) => processCleanupQueue(client, now, budget, cleanupComment),
  });
  // Audit logging must never skip the auth pause below.
  await logFailures(sync.failures).catch((error) => console.error("[Outlook] Logging sync failures failed:", error));
  if (sync.authError) return pause(sync.authError);

  const mails = await dispatchNotifications(client, config, now);
  if (mails.authError) return pause(mails.authError);
  // [fork] Separate queue: a failure here must not skip the rest of the run.
  const dayOffMails = await dispatchDayOffNotifications(client, config, now).catch((error) => {
    console.error("[Outlook] Dienstfrei mail dispatch failed:", error);
    return null;
  });
  if (dayOffMails?.authError) return pause(dayOffMails.authError);
  const vacationMails = await dispatchVacationNotifications(client, config, now).catch((error) => {
    console.error("[Outlook] Urlaub mail dispatch failed:", error);
    return null;
  }); // [fork] Urlaub
  if (vacationMails?.authError) return pause(vacationMails.authError);
  // [fork] SPEC 12.51: mails of the automatic extension to the calendar owner.
  const autoExtendMails = await dispatchAutoExtendNotifications(client, config, now).catch((error) => {
    console.error("[Outlook] Rotation auto-extend mail dispatch failed:", error);
    return null;
  });
  if (autoExtendMails?.authError) return pause(autoExtendMails.authError);
  // [fork] SPEC 12.53: events the call limit left over go out on the next interval tick, not in a burst right away.
}

function run(): Promise<void> {
  if (state.running) {
    state.rerun = true;
    return state.running;
  }
  state.running = runOnce()
    .catch((error) => console.error("[Outlook] Sync run failed:", error))
    .finally(() => {
      state.running = null;
      if (state.rerun) {
        state.rerun = false;
        outlookWorker.kick();
      }
    });
  return state.running;
}

export const outlookWorker = {
  start(): void {
    const config = getOutlookConfig();
    if (!config || state.interval) return;
    if (config.dryRun) console.info("[Outlook] Dry-run mode: Graph calls are only logged.");
    void run();
    state.interval = setInterval(() => void run(), config.intervalMs);
    state.interval.unref?.();
  },
  stop(): void {
    if (state.interval) clearInterval(state.interval);
    if (state.kickTimer) clearTimeout(state.kickTimer);
    state.interval = null;
    state.kickTimer = null;
  },
  /**
   * [fork] SPEC 12.55: the worker's Graph client, for admin actions outside a run ("office@ abgleichen" preview).
   * Shared so the dry-run client sees the events this process created.
   */
  client(config: OutlookConfig): GraphClient {
    return (state.client ??= graphClientFor(config));
  },
  /** Debounced run after a change made through fork code; no-op while the worker is not running. */
  kick(): void {
    if (!state.interval || state.kickTimer) return;
    state.kickTimer = setTimeout(() => {
      state.kickTimer = null;
      void run();
    }, KICK_DEBOUNCE_MS);
    state.kickTimer.unref?.();
  },
};
