// [fork] SPEC 12.56: Ersatz and Rücktausch suggestions.
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { outlookEvents } from "@/lib/outlook/schema";
import { placeKey } from "@/lib/outlook/desired";
import { overlapsOf } from "@/lib/vacation/overlap";
import { overlapOptions, sentKeys } from "@/lib/vacation/substitute";
import { seedDuties } from "@/lib/swap/__tests__/fixtures";

const SATURDAYS = ["2026-11-07", "2026-11-14", "2026-11-21", "2026-11-28", "2026-12-05", "2026-12-12", "2026-12-19", "2026-12-26"];
const sent = (shiftId: string, userId: string) =>
  db.insert(outlookEvents).values({ eventKey: placeKey(shiftId, userId), shiftId, userId, eventId: `dry-${shiftId}-${userId}`, state: "active", startsAt: new Date() }).run();

describe("overlapOptions", () => {
  it("suggests an available Teilnehmer and a later duty of theirs", async () => {
    const s = await seedDuties();
    const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
    const [overlap] = overlapsOf(db, s.m0, { from: own, to: own }, "2026-10-22");
    const preview = overlapOptions(db, s.m0, overlap, { from: own, to: own }, sentKeys(db));
    const ids = preview.options.map((o) => o.userId);
    expect(ids).not.toContain(s.m0);
    for (const holder of s.holders(s.duty(own))) expect(ids).not.toContain(holder);
    expect(preview.suggestion).not.toBeNull();
    const counter = preview.options.find((o) => o.userId === preview.suggestion!.substituteId)!.counters.find((c) => c.shiftId === preview.suggestion!.counterShiftId)!;
    expect(counter.date > own).toBe(true);
    expect(s.holders(counter.shiftId)).not.toContain(s.m0);
  });

  it("prefers a Rücktausch whose event was not sent yet", async () => {
    const s = await seedDuties();
    const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
    const [overlap] = overlapsOf(db, s.m0, { from: own, to: own }, "2026-10-22");
    const first = overlapOptions(db, s.m0, overlap, { from: own, to: own }, sentKeys(db)).suggestion!;
    sent(first.counterShiftId, first.substituteId);
    const second = overlapOptions(db, s.m0, overlap, { from: own, to: own }, sentKeys(db)).suggestion!;
    expect(second).not.toEqual(first);
  });
});
