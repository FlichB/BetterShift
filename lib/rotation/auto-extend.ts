// [fork] SPEC 12.51: Rotationen automatisch fortschreiben. The hourly job checks every switched-on rotation
// at most once a day and extends its plan to the end of (this month + N), appending only after what is
// already covered. Hard errors write nothing; plan warnings never stop it. In-process like the other
// timers, so not replica-safe (accepted in the spec).
import { and, eq, isNull, ne, or } from "drizzle-orm";
import { logSystemEvent } from "@/lib/audit-log";
import { db } from "@/lib/db";
import { calendars } from "@/lib/db/schema";
import { formatDateToLocal } from "@/lib/date-utils";
import { logReconcileEventsLater } from "@/lib/dayoff/audit";
import { outlookWorker } from "@/lib/outlook/worker";
import { activeBans } from "@/lib/people/bans";
import type { RotationAutoExtendedMetadata } from "@/lib/rotation/audit";
import { enqueueAutoExtendMail } from "@/lib/rotation/auto-extend-mail";
import {
  autoExtendTarget,
  emptyAutoExtendStatus,
  type AutoExtendErrorCode,
  type AutoExtendInfo,
} from "@/lib/rotation/auto-extend-types";
import { addDays } from "@/lib/rotation/dates";
import { loadHolidays } from "@/lib/rotation/holidays";
import { rotationAutoExtend, rotations, type Rotation } from "@/lib/rotation/schema";
import {
  applyPlan,
  getRotation,
  planEnd,
  planInTx,
  prepareGeneration,
  RotationServiceError,
  type GenerationSummary,
  type PreparedGeneration,
  type RotationDetail,
  type Tx,
} from "@/lib/rotation/service";

export type AutoExtendOutcome =
  | { kind: "skipped" }
  | { kind: "upToDate" }
  | { kind: "failed"; error: AutoExtendErrorCode }
  | { kind: "extended"; from: string; to: string; summary: GenerationSummary };

type StatusPatch = Omit<typeof rotationAutoExtend.$inferInsert, "rotationId">;

const later = (a: string, b: string) => (a > b ? a : b);

/** RotationServiceError codes that are hard errors of the automatic extension. */
const SERVICE_ERRORS: readonly string[] = ["presetMissing", "presetArchived", "signupsDisabled"];

function hardErrorOf(error: unknown): AutoExtendErrorCode | null {
  return error instanceof RotationServiceError && SERVICE_ERRORS.includes(error.code) ? (error.code as AutoExtendErrorCode) : null;
}

function readRow(reader: Tx | typeof db, rotationId: string) {
  return reader.select().from(rotationAutoExtend).where(eq(rotationAutoExtend.rotationId, rotationId)).get();
}

function writeStatus(tx: Tx, rotationId: string, patch: StatusPatch): void {
  tx.insert(rotationAutoExtend)
    .values({ rotationId, ...patch })
    .onConflictDoUpdate({ target: rotationAutoExtend.rotationId, set: patch })
    .run();
}

/** Years touched by [from, to] in which the Feiertagskalender has no entry at all (e.g. its sync has not reached them). */
export function holidayGapYears(reader: Tx | typeof db, holidayCalendarId: string, from: string, to: string): number[] {
  const years: number[] = [];
  for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
    if (loadHolidays(reader, holidayCalendarId, `${year}-01-01`, `${year}-12-31`).length === 0) years.push(year);
  }
  return years;
}

interface Ready {
  ownerId: string;
  prepared: PreparedGeneration;
}

/** The hard checks in the order the card names them; the preset and sign-up checks come from prepareGeneration. */
async function prepare(rotation: RotationDetail, end: string | null): Promise<Ready | AutoExtendErrorCode> {
  if (end === null) return "noPlan";
  const ownerId = db.select({ ownerId: calendars.ownerId }).from(calendars).where(eq(calendars.id, rotation.calendarId)).get()?.ownerId;
  if (!ownerId) return "noOwner";
  if (rotation.memberIds.length === 0) return "noMembers";
  try {
    return { ownerId, prepared: await prepareGeneration(rotation.id) };
  } catch (error) {
    const code = hardErrorOf(error);
    if (code) return code;
    throw error;
  }
}

/** Stores a hard error; the calendar owner is mailed only when it is new (after a success or a different error). */
function recordFailure(
  rotationId: string,
  previousError: AutoExtendErrorCode | null,
  error: AutoExtendErrorCode,
  today: string,
  now: Date
): AutoExtendOutcome {
  db.transaction((tx) => {
    if (error !== previousError && error !== "noOwner") {
      enqueueAutoExtendMail(tx, rotationId, { kind: "auto_extend_failed", errorCode: error }, now);
    }
    writeStatus(tx, rotationId, { checkedOn: today, error });
  });
  return { kind: "failed", error };
}

async function logExtended(rotation: RotationDetail, from: string, to: string, summary: GenerationSummary): Promise<void> {
  try {
    const calendarName = db.select({ name: calendars.name }).from(calendars).where(eq(calendars.id, rotation.calendarId)).get()?.name ?? "";
    await logSystemEvent<RotationAutoExtendedMetadata>({
      action: "rotation.auto_extended",
      resourceType: "rotation",
      resourceId: rotation.id,
      metadata: {
        rotationName: rotation.name,
        calendarId: rotation.calendarId,
        calendarName,
        from,
        to,
        created: summary.created,
        updated: summary.updated,
        deleted: summary.deleted,
      },
    });
  } catch (error) {
    console.error(`[AutoExtend] Audit entry for rotation ${rotation.id} failed:`, error);
  }
}

/** One check of one rotation. `now` decides today, the target and the Ausgleich state, as in runGeneration. */
export async function autoExtendRotation(id: string, now: Date): Promise<AutoExtendOutcome> {
  const rotation = getRotation(id);
  if (!rotation?.autoExtendEnabled) return { kind: "skipped" };
  const today = formatDateToLocal(now);
  const target = autoExtendTarget(today, rotation.autoExtendMonths);
  const end = planEnd(db, id);
  const previous = readRow(db, id);
  // Days up to the last automatic target count as covered even if no duty falls on them
  // (a Saturday rotation ends before the month does); a longer manual generation shows in planEnd.
  const covered = end === null ? null : previous?.extendedTo ? later(end, previous.extendedTo) : end;
  if (covered !== null && covered >= target) {
    db.transaction((tx) => writeStatus(tx, id, { checkedOn: today, error: null }));
    return { kind: "upToDate" };
  }

  const ready = await prepare(rotation, end);
  if (typeof ready === "string") return recordFailure(id, previous?.error ?? null, ready, today, now);
  // prepare() answers "noPlan" without a plan end, so covered is set here.
  const from = later(addDays(covered!, 1), today);

  let applied: ReturnType<typeof applyPlan>;
  try {
    applied = db.transaction((tx) => {
      const plan = planInTx(tx, ready.prepared, from, target, now);
      const result = applyPlan(tx, ready.prepared, plan, ready.ownerId, now);
      const gapYears = rotation.holidayCalendarId ? holidayGapYears(tx, rotation.holidayCalendarId, from, target) : [];
      const mailedYears = previous?.holidayMailedYears ?? [];
      const newlyMailed: number[] = [];
      for (const year of gapYears) {
        if (mailedYears.includes(year)) continue;
        if (enqueueAutoExtendMail(tx, id, { kind: "auto_extend_holidays_missing", year }, now)) newlyMailed.push(year);
      }
      writeStatus(tx, id, {
        checkedOn: today,
        extendedOn: today,
        extendedTo: target,
        error: null,
        warnings: plan.warnings,
        bannedMembers: activeBans(tx, rotation.memberIds, now),
        holidayGapYears: gapYears,
        holidayMailedYears: [...mailedYears, ...newlyMailed],
      });
      return result;
    });
  } catch (error) {
    // The preset may change between prepareGeneration and the transaction (planInTx re-checks it).
    const code = hardErrorOf(error);
    if (!code) throw error;
    return recordFailure(id, previous?.error ?? null, code, today, now);
  }
  logReconcileEventsLater(applied.dayOffEvents);
  await logExtended(rotation, from, target, applied.summary);
  return { kind: "extended", from, to: target, summary: applied.summary };
}

/** The hourly step: every switched-on rotation not checked today. Returns how many were extended or failed. */
export async function autoExtendDue(now: Date): Promise<number> {
  const today = formatDateToLocal(now);
  const due = db
    .select({ id: rotations.id })
    .from(rotations)
    .leftJoin(rotationAutoExtend, eq(rotationAutoExtend.rotationId, rotations.id))
    .where(and(eq(rotations.autoExtendEnabled, true), or(isNull(rotationAutoExtend.checkedOn), ne(rotationAutoExtend.checkedOn, today))))
    .all();
  let changed = 0;
  for (const { id } of due) {
    try {
      const outcome = await autoExtendRotation(id, now);
      if (outcome.kind === "extended" || outcome.kind === "failed") changed++;
    } catch (error) {
      // Unexpected: nothing is stored, so the next hourly run tries again.
      console.error(`[AutoExtend] Rotation ${id} failed:`, error);
    }
  }
  if (changed > 0) outlookWorker.kick(); // new duties for Outlook, queued mails
  return changed;
}

/** For the form and the card: switch, lead, plan end, target and the last run. */
export function autoExtendInfo(rotation: Pick<Rotation, "id" | "autoExtendEnabled" | "autoExtendMonths">, now: Date): AutoExtendInfo {
  const row = readRow(db, rotation.id);
  return {
    enabled: rotation.autoExtendEnabled,
    months: rotation.autoExtendMonths,
    planEnd: planEnd(db, rotation.id),
    target: rotation.autoExtendEnabled ? autoExtendTarget(formatDateToLocal(now), rotation.autoExtendMonths) : null,
    status: row
      ? {
          checkedOn: row.checkedOn,
          extendedOn: row.extendedOn,
          extendedTo: row.extendedTo,
          error: row.error,
          warnings: row.warnings,
          bannedMembers: row.bannedMembers,
          holidayGapYears: row.holidayGapYears,
        }
      : emptyAutoExtendStatus(),
  };
}

/** Switching on needs a plan end (one generation with preview). */
export function hasPlanEnd(rotationId: string): boolean {
  return planEnd(db, rotationId) !== null;
}

/** The next hourly run checks the rotation again today, e.g. after switching on or a new lead. */
export function resetAutoExtendCheck(rotationId: string): void {
  db.update(rotationAutoExtend).set({ checkedOn: null }).where(eq(rotationAutoExtend.rotationId, rotationId)).run();
}
