// [fork] Hourly in-process job for Dienstfrei: reconcile, remind, and nudge the mail worker.
// [fork] SPEC 12.51: also extends switched-on rotations (at most once a day each).
import { reconcileAll, sendReminders } from "@/lib/dayoff/service";
import { outlookWorker } from "@/lib/outlook/worker";
import { autoExtendDue } from "@/lib/rotation/auto-extend"; // [fork] SPEC 12.51

const HOUR_MS = 3_600_000;
let timer: ReturnType<typeof setInterval> | null = null;

/** Runs one step of the hourly job; a failing step is logged and never skips the next ones. */
function step(name: string, run: () => unknown): void {
  try {
    run();
  } catch (error) {
    console.error(`[DayOffJob] ${name} failed:`, error);
  }
}

function tick(): void {
  const now = new Date();
  step("Reconcile", () => reconcileAll(now));
  step("Reminders", () => sendReminders(now));
  // [fork] SPEC 12.51: async; it logs per rotation and kicks the worker itself when something changed.
  step("Rotation auto-extend", () => {
    void autoExtendDue(now).catch((error) => console.error("[DayOffJob] Rotation auto-extend failed:", error));
  });
  step("Mail kick", () => outlookWorker.kick());
}

export const dayOffJob = {
  start(): void {
    if (timer) return;
    tick();
    timer = setInterval(tick, HOUR_MS);
    timer.unref?.();
  },
  stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
  },
};
