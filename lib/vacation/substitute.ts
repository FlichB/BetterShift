// [fork] SPEC 12.56: Ersatz and Rücktausch suggestions for an overlapped duty. Read-only.
import { and, asc, eq, isNotNull, ne } from "drizzle-orm";
import { dayOffs } from "@/lib/dayoff/schema";
import { user } from "@/lib/db/schema";
import { outlookEvents } from "@/lib/outlook/schema";
import { placeKey } from "@/lib/outlook/desired";
import { activeExperienced, hasExperienced } from "@/lib/rotation/experience"; // [fork] SPEC 12.57
import { rotationDuties, rotationMembers } from "@/lib/rotation/schema";
import { counterWindowEnd } from "@/lib/swap/rules";
import { dutiesOf, loadSlot } from "@/lib/swap/service";
import { isOnVacation, type Reader } from "@/lib/vacation/dates";
import type { Assignment, DateRange, Overlap, OverlapPreview, SubstituteOption } from "@/lib/vacation/types";

/** Keys of Outlook events that really went out (dry-run ids count). */
export function sentKeys(reader: Reader): Set<string> {
  return new Set(
    reader
      .select({ key: outlookEvents.eventKey })
      .from(outlookEvents)
      .where(and(eq(outlookEvents.state, "active"), isNotNull(outlookEvents.eventId)))
      .all()
      .map((r) => r.key)
  );
}

export function isShiftSent(keys: Set<string>, shiftId: string): boolean {
  for (const key of keys) if (key.startsWith(`${shiftId}:`)) return true;
  return false;
}

/** Not on vacation, no day off and no own duty on the date. */
function availableOn(reader: Reader, userId: string, date: string): boolean {
  if (isOnVacation(reader, userId, date)) return false;
  const dayOff = reader
    .select({ id: dayOffs.id })
    .from(dayOffs)
    .where(and(eq(dayOffs.userId, userId), eq(dayOffs.date, date), ne(dayOffs.status, "dropped")))
    .get();
  if (dayOff) return false;
  return !dutiesOf(reader, userId).some((d) => d.date === date);
}

/** Choices of earlier rows of the same decision, which a later row's suggestion must not collide with. */
export interface Taken {
  /** Rücktausch shifts already chosen. */
  counters: Set<string>;
  /** Dates on which the person already gets a Rücktausch. */
  personDates: Set<string>;
  /** `${substituteId}:${date}` of an Ersatz already taking a duty that day. */
  substituteDates: Set<string>;
}

export const emptyTaken = (): Taken => ({ counters: new Set(), personDates: new Set(), substituteDates: new Set() });

/** Records a row's assignment so later rows avoid it; false when it collides with an earlier row. */
export function take(taken: Taken, overlap: OverlapPreview, assignment: { substituteId: string; counterShiftId: string }): boolean {
  const date = overlap.options.find((o) => o.userId === assignment.substituteId)?.counters.find((c) => c.shiftId === assignment.counterShiftId)?.date;
  const substituteKey = `${assignment.substituteId}:${overlap.date}`;
  const collides = taken.counters.has(assignment.counterShiftId) || (date !== undefined && taken.personDates.has(date)) || taken.substituteDates.has(substituteKey);
  taken.counters.add(assignment.counterShiftId);
  if (date !== undefined) taken.personDates.add(date);
  taken.substituteDates.add(substituteKey);
  return !collides;
}

/**
 * Every overlap has an offered Ersatz and one of their offered Rücktausch duties, and no two rows share a Rücktausch,
 * a Rücktausch date or an Ersatz on the same day. The server never trusts the dialog's choices without this.
 */
export function assignmentsFit(reader: Reader, userId: string, overlaps: Overlap[], vacation: DateRange, keys: Set<string>, assignments: Assignment[]): boolean {
  const taken = emptyTaken();
  for (const overlap of overlaps) {
    const a = assignments.find((x) => x.shiftId === overlap.shiftId);
    if (!a) return false;
    const preview = overlapOptions(reader, userId, overlap, vacation, keys);
    const option = preview.options.find((o) => o.userId === a.substituteId);
    if (!option || !option.counters.some((c) => c.shiftId === a.counterShiftId)) return false;
    if (!take(taken, preview, a)) return false;
  }
  return true;
}

/**
 * Ersatz options for one overlapped duty. The options list every fitting Ersatz and Rücktausch; the suggestion
 * also avoids what earlier rows of the same decision already took (`taken`).
 */
export function overlapOptions(reader: Reader, userId: string, overlap: Overlap, vacation: DateRange, keys: Set<string>, taken: Taken = emptyTaken()): OverlapPreview {
  const holders = loadSlot(reader, overlap.shiftId)?.holderIds ?? [];
  const experienced = activeExperienced(reader, overlap.rotationId); // [fork] SPEC 12.57
  const members = reader
    .select({ userId: rotationMembers.userId, position: rotationMembers.position, name: user.name })
    .from(rotationMembers)
    .innerJoin(user, eq(user.id, rotationMembers.userId))
    .where(eq(rotationMembers.rotationId, overlap.rotationId))
    .orderBy(asc(rotationMembers.position))
    .all()
    .filter((m) => m.userId !== userId && !holders.includes(m.userId) && availableOn(reader, m.userId, overlap.date));

  const windowEnd = counterWindowEnd(overlap.date);
  const year = overlap.date.slice(0, 4);
  const rotationShifts = reader
    .select({ shiftId: rotationDuties.shiftId, date: rotationDuties.date })
    .from(rotationDuties)
    .where(and(eq(rotationDuties.rotationId, overlap.rotationId), eq(rotationDuties.kind, "duty")))
    .all();
  // The Rücktausch is a later duty of the same rotation, so the consent check of the person's rotations covers it.
  const ofRotation = new Set(rotationShifts.map((r) => r.shiftId));
  const yearShifts = new Set(rotationShifts.filter((r) => r.date.startsWith(year)).map((r) => r.shiftId));

  const rows = members.map((m) => {
    const duties = dutiesOf(reader, m.userId);
    const counters = duties
      .filter(
        (d) =>
          ofRotation.has(d.shiftId) &&
          d.date > vacation.to &&
          d.date <= windowEnd &&
          !(loadSlot(reader, d.shiftId)?.holderIds ?? []).includes(userId) &&
          availableOn(reader, userId, d.date)
      )
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => ({ shiftId: d.shiftId, date: d.date, sent: keys.has(placeKey(d.shiftId, m.userId)) }));
    const load = duties.filter((d) => yearShifts.has(d.shiftId)).length;
    const option: SubstituteOption = { userId: m.userId, name: m.name, counters };
    // What the suggestion may still use after earlier rows: no shared Rücktausch, no double booking.
    const free = taken.substituteDates.has(`${m.userId}:${overlap.date}`)
      ? []
      : counters.filter((c) => !taken.counters.has(c.shiftId) && !taken.personDates.has(c.date));
    // [fork] SPEC 12.57: the duty keeps an experienced person once m replaces the absent person;
    // a Rücktausch keeps one once the absent person replaces m there.
    const keeps = !experienced || hasExperienced([...holders.filter((u) => u !== userId), m.userId], experienced);
    const counterKeeps = (shiftId: string) =>
      !experienced || hasExperienced([...(loadSlot(reader, shiftId)?.holderIds ?? []).filter((u) => u !== m.userId), userId], experienced);
    return { option, free, position: m.position, load, unsent: free.some((c) => !c.sent), keeps, counterKeeps };
  });

  const ranked = rows
    .filter((r) => r.free.length > 0)
    .sort((a, b) => Number(b.keeps) - Number(a.keeps) || Number(b.unsent) - Number(a.unsent) || a.load - b.load || a.position - b.position);
  const best = ranked[0];
  const counter =
    best &&
    (best.free.find((c) => best.counterKeeps(c.shiftId) && !c.sent) ??
      best.free.find((c) => best.counterKeeps(c.shiftId)) ??
      best.free.find((c) => !c.sent) ??
      best.free[0]);
  return {
    ...overlap,
    options: rows.map((r) => r.option),
    suggestion: best && counter ? { substituteId: best.option.userId, counterShiftId: counter.shiftId } : null,
  };
}
