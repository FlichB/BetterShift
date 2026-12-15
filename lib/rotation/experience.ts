// [fork] SPEC 12.57: does a rotation duty have an experienced person? Read-only; for the rotation card,
// the mail after a swap, Ersatz suggestions and the forced-swap hint. Never serialised for staff.
import { and, asc, eq, gte } from "drizzle-orm";
import type { db } from "@/lib/db";
import { shiftSignups, shifts } from "@/lib/db/schema";
import { formatDateToLocal } from "@/lib/date-utils";
import { hasStarted } from "@/lib/rotation/dates";
import { rotationDuties, rotationMembers, rotations } from "@/lib/rotation/schema";

type Reader = Pick<typeof db, "select">;

export interface ExperienceStatus {
  required: boolean;
  /** Teilnehmer marked experienced. */
  marked: number;
  /** Upcoming duties without an experienced holder; empty while the rule is not active. */
  duties: { shiftId: string; date: string; holderIds: string[] }[];
}

function markedIds(reader: Reader, rotationId: string): string[] {
  return reader
    .select({ id: rotationMembers.userId })
    .from(rotationMembers)
    .where(and(eq(rotationMembers.rotationId, rotationId), eq(rotationMembers.experienced, true)))
    .all()
    .map((r) => r.id);
}

/** Experienced Teilnehmer of the rotation while the rule is active, else null. */
export function activeExperienced(reader: Reader, rotationId: string): Set<string> | null {
  const rotation = reader
    .select({ required: rotations.requireExperienced })
    .from(rotations)
    .where(eq(rotations.id, rotationId))
    .get();
  if (!rotation?.required) return null;
  const ids = markedIds(reader, rotationId);
  return ids.length > 0 ? new Set(ids) : null;
}

export const hasExperienced = (userIds: readonly string[], experienced: ReadonlySet<string>): boolean =>
  userIds.some((u) => experienced.has(u));

const holdersOf = (reader: Reader, shiftId: string): string[] =>
  reader
    .select({ id: shiftSignups.userId })
    .from(shiftSignups)
    .where(eq(shiftSignups.shiftId, shiftId))
    .all()
    .map((r) => r.id);

/** For a rotation duty (kind 'duty') with the rule active: its rotation, date, start, holders and the experienced set; else null. */
export function shiftExperience(reader: Reader, shiftId: string) {
  const duty = reader
    .select({ rotationId: rotationDuties.rotationId, date: rotationDuties.date, startTime: shifts.startTime })
    .from(rotationDuties)
    .innerJoin(shifts, eq(shifts.id, rotationDuties.shiftId))
    .where(and(eq(rotationDuties.shiftId, shiftId), eq(rotationDuties.kind, "duty")))
    .get();
  if (!duty) return null;
  const experienced = activeExperienced(reader, duty.rotationId);
  return experienced ? { ...duty, holderIds: holdersOf(reader, shiftId), experienced } : null;
}

/** True when the shift is a not yet begun rotation duty with the rule active and no experienced holder. */
export function lacksExperienced(reader: Reader, shiftId: string, now: Date): boolean {
  const s = shiftExperience(reader, shiftId);
  return s !== null && !hasStarted(s.date, s.startTime, now) && !hasExperienced(s.holderIds, s.experienced);
}

/** Not yet begun duties (as of `now`), rule active, without an experienced holder, by date. */
export function dutiesWithoutExperienced(reader: Reader, rotationId: string, now: Date) {
  const experienced = activeExperienced(reader, rotationId);
  if (!experienced) return [];
  const today = formatDateToLocal(now);
  return reader
    .select({ shiftId: rotationDuties.shiftId, date: rotationDuties.date, startTime: shifts.startTime })
    .from(rotationDuties)
    .innerJoin(shifts, eq(shifts.id, rotationDuties.shiftId))
    .where(and(eq(rotationDuties.rotationId, rotationId), eq(rotationDuties.kind, "duty"), gte(rotationDuties.date, today)))
    .orderBy(asc(rotationDuties.date))
    .all()
    .filter((d) => !hasStarted(d.date, d.startTime, now)) // [fork] today's duty drops out once it has begun
    .map(({ shiftId, date }) => ({ shiftId, date, holderIds: holdersOf(reader, shiftId) }))
    .filter((d) => !hasExperienced(d.holderIds, experienced));
}

export function experienceStatus(reader: Reader, rotationId: string, now: Date): ExperienceStatus {
  const rotation = reader
    .select({ required: rotations.requireExperienced })
    .from(rotations)
    .where(eq(rotations.id, rotationId))
    .get();
  return {
    required: rotation?.required ?? false,
    marked: markedIds(reader, rotationId).length,
    duties: dutiesWithoutExperienced(reader, rotationId, now),
  };
}
