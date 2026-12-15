// [fork] SPEC 12.56: Ersatz and Rücktausch suggestions.
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { outlookEvents } from "@/lib/outlook/schema";
import { placeKey } from "@/lib/outlook/desired";
import { overlapsOf } from "@/lib/vacation/overlap";
import { overlapOptions, sentKeys } from "@/lib/vacation/substitute";
import { markExperienced, now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { eq } from "drizzle-orm";
import { createRotation, runGeneration } from "@/lib/rotation/service";
import { rotationDuties } from "@/lib/rotation/schema";
import { rotationInputFor } from "@/tests/helpers/seed";

const SATURDAYS = ["2026-11-07", "2026-11-14", "2026-11-21", "2026-11-28", "2026-12-05", "2026-12-12", "2026-12-19", "2026-12-26"];
const sent = (shiftId: string, userId: string) =>
  db.insert(outlookEvents).values({ eventKey: placeKey(shiftId, userId), shiftId, userId, eventId: `dry-${shiftId}-${userId}`, state: "active", startsAt: new Date() }).run();

describe("overlapOptions", () => {
  // [fork] SPEC 12.57: m0 (experienced) is away on 11-07 [m0,m1]; m1 is not experienced.
  it("prefers an Ersatz who keeps an experienced person on the duty", async () => {
    const s = await seedDuties();
    const range = { from: "2026-11-07", to: "2026-11-07" };
    const [overlap] = overlapsOf(db, s.m0, range, "2026-10-22");
    const plain = overlapOptions(db, s.m0, overlap, range, sentKeys(db));
    const other = plain.options.find((o) => o.userId !== plain.suggestion!.substituteId && o.counters.length > 0)!.userId;
    markExperienced(s, [s.m0, other]);
    const ruled = overlapOptions(db, s.m0, overlap, range, sentKeys(db));
    expect(ruled.suggestion!.substituteId).toBe(other);
    expect(ruled.options).toEqual(plain.options); // nothing about experience reaches the client
  });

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

  it("offers only Rücktausch duties of the overlapped rotation (F3)", async () => {
    const s = await seedDuties();
    // A second rotation in the same calendar with the same people, on Sundays.
    const sunday = createRotation({ ...rotationInputFor(s.team, s.team.memberIds, "Sonntagsdienst"), weekdays: [7] }, s.team.ownerId);
    await runGeneration(sunday.id, "2026-11-02", "2026-12-27", s.team.ownerId, now);
    const [overlap] = overlapsOf(db, s.m0, { from: "2026-11-07", to: "2026-11-07" }, "2026-10-22");
    expect(overlap.rotationId).toBe(s.rotation.id);
    const preview = overlapOptions(db, s.m0, overlap, { from: "2026-11-07", to: "2026-11-07" }, sentKeys(db));
    const ofRotation = new Set(db.select({ shiftId: rotationDuties.shiftId }).from(rotationDuties).where(eq(rotationDuties.rotationId, overlap.rotationId)).all().map((r) => r.shiftId));
    const counters = preview.options.flatMap((o) => o.counters);
    expect(counters.length).toBeGreaterThan(0);
    for (const c of counters) expect(ofRotation.has(c.shiftId)).toBe(true);
  });
});
