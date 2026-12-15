// [fork] SPEC 12.57: mail to the Verwaltung when a swap leaves a duty without an experienced person.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { dispatchNotifications } from "@/lib/notify/dispatch";
import { DEFAULT_PREFERENCES, setPreferences } from "@/lib/notify/preferences";
import { notificationOutbox } from "@/lib/notify/schema";
import { getOutlookConfig } from "@/lib/outlook/config";
import { acceptOffer, createOffer } from "@/lib/swap/service";
import { markExperienced, now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";

let s: Awaited<ReturnType<typeof seedDuties>>;
let graph: FakeGraph;
const offer = (shiftId: string) => ({ shiftId, type: "exchange" as const, targetUserId: null, requestedShiftId: null, note: null });
const kinds = (swapId: string) =>
  db.select({ kind: notificationOutbox.kind, status: notificationOutbox.status }).from(notificationOutbox).where(eq(notificationOutbox.swapId, swapId)).all();
const emailOf = (id: string) => db.select({ email: user.email }).from(user).where(eq(user.id, id)).get()!.email;
const dispatch = () => dispatchNotifications(graph, getOutlookConfig()!, now);
const noExperiencedMails = () => graph.mails.filter((m) => m.subject.includes("ohne erfahrene Person"));

beforeEach(async () => {
  vi.stubEnv("OUTLOOK_ORGANIZER", "office@firma.at");
  vi.stubEnv("OUTLOOK_DRY_RUN", "true");
  db.delete(notificationOutbox).run();
  s = await seedDuties();
  graph = new FakeGraph();
});
afterEach(() => vi.unstubAllEnvs());

// m0 (experienced) offers 11-07 [m0,m1]; m2 (not experienced) takes it for 11-14 [m2,m3].
const loseExperience = () => {
  const swap = createOffer(offer(s.duty("2026-11-07")), s.m0, now);
  acceptOffer(swap.id, s.m2, s.duty("2026-11-14"), now);
  return swap;
};

describe("no_experienced", () => {
  it("is queued when a duty loses its only experienced person", () => {
    markExperienced(s, [s.m0]);
    const swap = loseExperience();
    expect(kinds(swap.id).map((r) => r.kind)).toEqual(["offer_to_all", "offer_accepted", "no_experienced"]);
  });

  it("is not queued when every duty keeps an experienced person", () => {
    markExperienced(s, [s.m0, s.m2]);
    expect(kinds(loseExperience().id).map((r) => r.kind)).not.toContain("no_experienced");
  });

  it("is not queued without the rule", () => {
    markExperienced(s, [s.m0], false);
    expect(kinds(loseExperience().id).map((r) => r.kind)).not.toContain("no_experienced");
  });

  it("mails the calendar's Verwaltung, not the actor", async () => {
    markExperienced(s, [s.m0]);
    const swap = loseExperience();
    await dispatch();
    const [mail] = noExperiencedMails();
    expect(noExperiencedMails()).toHaveLength(1);
    expect(mail.to).toEqual([emailOf(s.team.ownerId)]);
    expect(kinds(swap.id)).toContainEqual({ kind: "no_experienced", status: "sent" });
  });

  it("is skipped when the duty has an experienced person again before sending", async () => {
    markExperienced(s, [s.m0]);
    const swap = loseExperience();
    markExperienced(s, [s.m1]); // m1 still holds 11-07
    await dispatch();
    expect(noExperiencedMails()).toHaveLength(0);
    expect(kinds(swap.id)).toContainEqual({ kind: "no_experienced", status: "skipped" });
  });

  it("respects the Verwaltung's switch", async () => {
    markExperienced(s, [s.m0]);
    setPreferences(s.team.ownerId, { ...DEFAULT_PREFERENCES, noExperienced: false });
    loseExperience();
    await dispatch();
    expect(noExperiencedMails()).toHaveLength(0);
  });
});
