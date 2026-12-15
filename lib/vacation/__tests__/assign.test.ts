// [fork] SPEC 12.56: applying Ersatz + Rücktausch, and who needs to agree.
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { outlookEvents } from "@/lib/outlook/schema";
import { placeKey } from "@/lib/outlook/desired";
import { applyAssignments, sentAffectedBy, simulate } from "@/lib/vacation/assign";
import { overlapsOf } from "@/lib/vacation/overlap";
import { overlapOptions, sentKeys } from "@/lib/vacation/substitute";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";

const SATURDAYS = ["2026-11-07", "2026-11-14", "2026-11-21", "2026-11-28", "2026-12-05", "2026-12-12", "2026-12-19", "2026-12-26"];

async function setup() {
  const s = await seedDuties();
  const own = SATURDAYS.find((d) => s.holders(s.duty(d)).includes(s.m0))!;
  const [overlap] = overlapsOf(db, s.m0, { from: own, to: own }, "2026-10-22");
  const pick = overlapOptions(db, s.m0, overlap, { from: own, to: own }, sentKeys(db)).suggestion!;
  return { s, own, assignment: { shiftId: overlap.shiftId, ...pick } };
}

describe("applyAssignments", () => {
  it("moves exactly the two Plätze and nothing else", async () => {
    const { s, own, assignment } = await setup();
    const before = SATURDAYS.map((d) => [d, s.holders(s.duty(d))] as const);
    db.transaction((tx) => applyAssignments(tx, s.m0, [assignment], s.team.ownerId, now));
    for (const [d, holders] of before) {
      const after = s.holders(s.duty(d));
      if (s.duty(d) === assignment.shiftId) expect(after).toContain(assignment.substituteId);
      else if (s.duty(d) === assignment.counterShiftId) expect(after).toContain(s.m0);
      else expect(after).toEqual(holders);
    }
    expect(s.holders(s.duty(own))).not.toContain(s.m0);
  });
});

describe("sentAffectedBy", () => {
  it("names the Ersatz when their Rücktausch duty was already sent, never the requester", async () => {
    const { s, assignment } = await setup();
    db.insert(outlookEvents).values({ eventKey: placeKey(assignment.counterShiftId, assignment.substituteId), shiftId: assignment.counterShiftId, userId: assignment.substituteId, eventId: "dry-1", state: "active", startsAt: new Date() }).run();
    db.insert(outlookEvents).values({ eventKey: placeKey(assignment.shiftId, s.m0), shiftId: assignment.shiftId, userId: s.m0, eventId: "dry-2", state: "active", startsAt: new Date() }).run();
    const affected = simulate((tx) => sentAffectedBy(tx, s.m0, (t) => void applyAssignments(t, s.m0, [assignment], s.team.ownerId, now), "2026-10-22"));
    expect(affected.map((a) => a.userId)).toEqual([assignment.substituteId]);
    expect(s.holders(assignment.shiftId)).toContain(s.m0); // rolled back
  });

  it("is empty when nothing was sent", async () => {
    const { s, assignment } = await setup();
    expect(simulate((tx) => sentAffectedBy(tx, s.m0, (t) => void applyAssignments(t, s.m0, [assignment], s.team.ownerId, now), "2026-10-22"))).toEqual([]);
  });
});
