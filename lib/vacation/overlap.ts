// [fork] SPEC 12.56: a vacation day on which the person holds a not yet begun Platz.
import { and, asc, eq, gt, gte, lte } from "drizzle-orm";
import { shiftSignups } from "@/lib/db/schema";
import { rotationDuties, rotations } from "@/lib/rotation/schema";
import type { Reader } from "@/lib/vacation/dates";
import type { DateRange, Overlap } from "@/lib/vacation/types";

export function overlapsOf(reader: Reader, userId: string, range: DateRange, today: string): Overlap[] {
  return reader
    .select({
      rotationId: rotations.id,
      rotationName: rotations.name,
      calendarId: rotations.calendarId,
      shiftId: rotationDuties.shiftId,
      date: rotationDuties.date,
    })
    .from(rotationDuties)
    .innerJoin(rotations, eq(rotations.id, rotationDuties.rotationId))
    .innerJoin(shiftSignups, and(eq(shiftSignups.shiftId, rotationDuties.shiftId), eq(shiftSignups.userId, userId)))
    .where(
      and(
        eq(rotationDuties.kind, "duty"),
        gte(rotationDuties.date, range.from),
        lte(rotationDuties.date, range.to),
        gt(rotationDuties.date, today)
      )
    )
    .orderBy(asc(rotationDuties.date))
    .all();
}
