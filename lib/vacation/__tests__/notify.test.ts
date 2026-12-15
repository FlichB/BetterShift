// [fork] Urlaub mails (SPEC 12.43 point 10).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { shiftSignups } from "@/lib/db/schema";
import { setPreferences, getPreferences } from "@/lib/notify/preferences";
import { getMailTranslator } from "@/lib/notify/translator";
import { getOutlookConfig } from "@/lib/outlook/config";
import { dispatchVacationNotifications, enqueueResolvedSwapRequests } from "@/lib/vacation/dispatch";
import { renderVacationMail } from "@/lib/vacation/render";
import { resolveVacationRecipients } from "@/lib/vacation/recipients";
import { vacationOutbox } from "@/lib/vacation/schema";
import { enterVacation, requestSwap, requestVacation } from "@/lib/vacation/service";
import { now, seedDuties } from "@/lib/swap/__tests__/fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

beforeEach(() => {
  vi.stubEnv("OUTLOOK_ORGANIZER", "office@firma.at");
  vi.stubEnv("OUTLOOK_DRY_RUN", "true");
  db.delete(vacationOutbox).run();
});

describe("recipients", () => {
  it("sends requests to the Verwaltung and decisions to the person, honouring switches", async () => {
    const s = await seedDuties();
    const v = await requestVacation(s.m1, { startDate: "2026-12-01", endDate: "2026-12-02", startTime: null, endTime: null, note: null }, now);
    expect((await resolveVacationRecipients("vacation_requested", v, s.m1)).map((r) => r.id)).toEqual([s.team.ownerId]);
    expect((await resolveVacationRecipients("vacation_approved", v, s.team.ownerId)).map((r) => r.id)).toEqual([s.m1]);
    setPreferences(s.m1, { ...getPreferences(s.m1), myVacations: false });
    expect(await resolveVacationRecipients("vacation_approved", v, s.team.ownerId)).toEqual([]);
    expect(await resolveVacationRecipients("vacation_approved", v, s.m1)).toEqual([]); // never about one's own action
  });
});

describe("render", () => {
  it("names the range and the previous range", async () => {
    const { t, locale } = await getMailTranslator();
    const mail = renderVacationMail(
      { kind: "vacation_changed", holderName: "Mia", startDate: "2026-12-07", endDate: "2026-12-11", startTime: null, endTime: null, previousStart: "2026-12-01", previousEnd: "2026-12-04", note: null, appUrl: "https://app", dates: [] },
      t,
      locale
    );
    expect(mail.subject).toBe("Urlaub geändert");
    expect(mail.html).toContain("07.12.2026");
    expect(mail.html).toContain("01.12.2026");
    expect(mail.html).toContain("https://app/swaps?tab=vacation");
  });

  it("names a single-day previous period once", async () => {
    const { t, locale } = await getMailTranslator();
    const mail = renderVacationMail(
      { kind: "vacation_changed", holderName: "Mia", startDate: "2027-01-14", endDate: "2027-01-14", startTime: "08:00", endTime: "10:00", previousStart: "2027-01-13", previousEnd: "2027-01-13", note: null, appUrl: "https://app", dates: [] },
      t,
      locale
    );
    expect(mail.html).toContain("13.01.2027");
    expect(mail.html).not.toContain(" bis ");
  });

  it("names the time of day once for a timed absence", async () => {
    const { t, locale } = await getMailTranslator();
    const mail = renderVacationMail(
      { kind: "vacation_approved", holderName: "Mia", startDate: "2027-01-13", endDate: "2027-01-13", startTime: "08:00", endTime: "10:00", previousStart: null, previousEnd: null, note: null, appUrl: "https://app", dates: [] },
      t,
      locale
    );
    expect(mail.html).toContain("08:00–10:00");
    expect(mail.html).toContain("13.01.2027");
    expect(mail.html).not.toContain(" bis ");
    // SPEC 12.46: a timed absence is "Zeitausgleich/Dienstfreistellung", never "Urlaub".
    expect(mail.subject).toBe("Zeitausgleich/Dienstfreistellung genehmigt");
    expect(mail.html).toContain("Zeitausgleich/Dienstfreistellung am");
    expect(mail.html).not.toContain("Urlaub");
  });
});

describe("dispatch", () => {
  it("sends pending rows and skips decided requests", async () => {
    const s = await seedDuties();
    await enterVacation(s.m2, { startDate: "2026-12-01", endDate: "2026-12-02", startTime: null, endTime: null, note: null }, s.team.ownerId, now);
    const graph = new FakeGraph();
    const result = await dispatchVacationNotifications(graph, getOutlookConfig()!, now);
    expect(result.sent).toBe(1);
    expect(db.select().from(vacationOutbox).all().every((r) => r.status === "sent")).toBe(true);
  });
});

describe("Diensttausch mails (SPEC 12.56)", () => {
  it("mails the person on a request and the Verwaltung once the duty is gone", async () => {
    const s = await seedDuties();
    const own = ["2026-11-07", "2026-11-14", "2026-11-21"].find((d) => s.holders(s.duty(d)).includes(s.m0))!;
    const v = await requestVacation(s.m0, { startDate: own, endDate: own, startTime: null, endTime: null, note: null }, now);
    requestSwap(v.id, s.team.ownerId, now);
    expect((await resolveVacationRecipients("vacation_swap_requested", v, s.team.ownerId)).map((r) => r.id)).toEqual([s.m0]);
    expect(enqueueResolvedSwapRequests(now)).toBe(0);
    // the person swaps the duty away
    const other = [s.m1, s.m2, s.m3, s.m4, s.m5].find((u) => !s.holders(s.duty(own)).includes(u))!;
    db.update(shiftSignups).set({ userId: other }).where(and(eq(shiftSignups.shiftId, s.duty(own)), eq(shiftSignups.userId, s.m0))).run();
    expect(enqueueResolvedSwapRequests(now)).toBe(1);
    expect(enqueueResolvedSwapRequests(now)).toBe(0);
    const kinds = db.select({ kind: vacationOutbox.kind }).from(vacationOutbox).all().map((r) => r.kind);
    expect(kinds).toContain("vacation_swap_requested");
    expect(kinds.filter((k) => k === "vacation_swap_resolved")).toHaveLength(1);
  });

  it("does not report a request as resolved when the duty date merely passed (F8)", async () => {
    const s = await seedDuties();
    const v = await requestVacation(s.m0, { startDate: "2026-11-07", endDate: "2026-11-07", startTime: null, endTime: null, note: null }, now);
    requestSwap(v.id, s.team.ownerId, now);
    // m0 still holds 2026-11-07; the day (and the vacation start) passed without a swap.
    expect(enqueueResolvedSwapRequests(new Date(2026, 10, 8, 12, 0))).toBe(0);
    expect(enqueueResolvedSwapRequests(new Date(2026, 10, 7, 12, 0))).toBe(0);
  });

  it("renders the swap request with the duty dates", async () => {
    const { t, locale } = await getMailTranslator();
    const mail = renderVacationMail(
      { kind: "vacation_swap_requested", holderName: "M1", startDate: "2026-11-07", endDate: "2026-11-08", startTime: null, endTime: null, previousStart: null, previousEnd: null, note: null, appUrl: "https://x", dates: ["2026-11-07"] },
      t,
      locale
    );
    expect(mail.subject).toBe("Bitte zuerst deinen Dienst tauschen");
    expect(mail.html).toContain('https://x/swaps"');
  });
});
