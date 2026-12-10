// [fork] SPEC 12.49: Outlook titles use the call name; attendees and partner lists keep the full name.
import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { dayOffs } from "@/lib/dayoff/schema";
import { reconcileRotation } from "@/lib/dayoff/service";
import { dayOffKey, placeKey } from "@/lib/outlook/desired";
import { loadDesiredPlaces } from "@/lib/outlook/sync";
import { setNames } from "@/lib/people/service";
import { rotations } from "@/lib/rotation/schema";
import { vacations } from "@/lib/vacation/schema";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";

let s: Awaited<ReturnType<typeof seedDuties>>;

const placesOf = () => loadDesiredPlaces(now, s.rotation.id);
const byKey = (key: string) => loadDesiredPlaces(now).find((p) => p.key === key);

beforeEach(async () => {
  s = await seedDuties(); // 11-07 holds m0 and m1
  db.update(rotations).set({ outlookEnabled: true }).where(eq(rotations.id, s.rotation.id)).run();
});

describe("Outlook titles use the call name (SPEC 12.49)", () => {
  it("names a holder with a nickname by the nickname", () => {
    setNames(s.m0, { firstName: "Thomas", lastName: "Maier", nickname: "Tom" });
    const place = placesOf().find((p) => p.key === placeKey(s.duty("2026-11-07"), s.m0))!;
    expect(place.event.subject).toBe("Tom Dienst");
    expect(place.event.attendees[0].name).toBe("Thomas Maier");

    const partner = placesOf().find((p) => p.key === placeKey(s.duty("2026-11-07"), s.m1))!;
    expect(partner.event.details.partners).toEqual(["Thomas Maier"]);
  });

  it("keeps the subject unchanged for holders without names", () => {
    db.update(user).set({ name: "Anna Maria Huber" }).where(eq(user.id, s.m1)).run();
    const place = placesOf().find((p) => p.key === placeKey(s.duty("2026-11-07"), s.m1))!;
    expect(place.event.subject).toBe("Anna Dienst");
  });

  it("names Dienstfrei and vacation events by the call name", () => {
    db.update(rotations).set({ dayOffEnabled: true }).where(eq(rotations.id, s.rotation.id)).run();
    db.transaction((tx) => reconcileRotation(tx, s.rotation.id, now));
    setNames(s.m0, { firstName: "Thomas", lastName: "Maier", nickname: "Tom" });
    const dayOff = db
      .select()
      .from(dayOffs)
      .where(and(eq(dayOffs.userId, s.m0), eq(dayOffs.rotationId, s.rotation.id)))
      .all()
      .find((d) => d.shiftId && d.date)!;
    expect(byKey(dayOffKey(dayOff.id, s.m0))!.event.subject).toBe("Tom dienstfrei");

    const [v] = db
      .insert(vacations)
      .values({ userId: s.m0, startDate: "2026-12-21", endDate: "2026-12-23", status: "approved", requestedBy: s.m0 })
      .returning()
      .all();
    expect(byKey(`vacation:${v.id}`)!.event.subject).toBe("Tom Urlaub");
  });
});
