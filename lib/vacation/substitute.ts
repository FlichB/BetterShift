// [fork] SPEC 12.56: Ersatz and Rücktausch suggestions for an overlapped duty. Read-only.
import { and, asc, eq, isNotNull, ne } from "drizzle-orm";
import { dayOffs } from "@/lib/dayoff/schema";
import { user } from "@/lib/db/schema";
import { outlookEvents } from "@/lib/outlook/schema";
import { placeKey } from "@/lib/outlook/desired";
import { rotationDuties, rotationMembers } from "@/lib/rotation/schema";
import { counterWindowEnd } from "@/lib/swap/rules";
import { dutiesOf, loadSlot } from "@/lib/swap/service";
import { isOnVacation, type Reader } from "@/lib/vacation/dates";
import type { DateRange, Overlap, OverlapPreview, SubstituteOption } from "@/lib/vacation/types";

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

export function overlapOptions(reader: Reader, userId: string, overlap: Overlap, vacation: DateRange, keys: Set<string>): OverlapPreview {
  const holders = loadSlot(reader, overlap.shiftId)?.holderIds ?? [];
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
  const yearShifts = new Set(
    reader
      .select({ shiftId: rotationDuties.shiftId, date: rotationDuties.date })
      .from(rotationDuties)
      .where(and(eq(rotationDuties.rotationId, overlap.rotationId), eq(rotationDuties.kind, "duty")))
      .all()
      .filter((r) => r.date.startsWith(year))
      .map((r) => r.shiftId)
  );

  const rows = members.map((m) => {
    const duties = dutiesOf(reader, m.userId);
    const counters = duties
      .filter(
        (d) =>
          d.calendarId === overlap.calendarId &&
          d.date > vacation.to &&
          d.date <= windowEnd &&
          !(loadSlot(reader, d.shiftId)?.holderIds ?? []).includes(userId) &&
          availableOn(reader, userId, d.date)
      )
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((d) => ({ shiftId: d.shiftId, date: d.date, sent: keys.has(placeKey(d.shiftId, m.userId)) }));
    const load = duties.filter((d) => yearShifts.has(d.shiftId)).length;
    const option: SubstituteOption = { userId: m.userId, name: m.name, counters };
    return { option, position: m.position, load, unsent: counters.some((c) => !c.sent) };
  });

  const ranked = rows
    .filter((r) => r.option.counters.length > 0)
    .sort((a, b) => Number(b.unsent) - Number(a.unsent) || a.load - b.load || a.position - b.position);
  const best = ranked[0];
  const counter = best && (best.option.counters.find((c) => !c.sent) ?? best.option.counters[0]);
  return {
    ...overlap,
    options: rows.map((r) => r.option),
    suggestion: best && counter ? { substituteId: best.option.userId, counterShiftId: counter.shiftId } : null,
  };
}
