// [fork] SPEC 12.51: mails of "Automatisch fortschreiben" to the calendar owner.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { shiftPresets, user } from "@/lib/db/schema";
import { getMailTranslator } from "@/lib/notify/translator";
import { getOutlookConfig } from "@/lib/outlook/config";
import { autoExtendRotation } from "@/lib/rotation/auto-extend";
import { dispatchAutoExtendNotifications, renderAutoExtendMail } from "@/lib/rotation/auto-extend-mail";
import { rotationAutoOutbox } from "@/lib/rotation/schema";
import { at, enableAutoExtend, mailsOf, seedGenerated } from "@/lib/rotation/__tests__/auto-extend-fixtures";
import { FakeGraph } from "@/tests/helpers/fake-graph";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));

beforeEach(() => {
  vi.stubEnv("OUTLOOK_ORGANIZER", "office@firma.at");
  vi.stubEnv("OUTLOOK_DRY_RUN", "true");
  db.delete(rotationAutoOutbox).run();
});
afterEach(() => vi.unstubAllEnvs());

const archive = (presetId: string, archivedAt: Date | null) =>
  db.update(shiftPresets).set({ archivedAt }).where(eq(shiftPresets.id, presetId)).run();

describe("renderAutoExtendMail", () => {
  it("names rotation, calendar and reason and links to the rotations page", async () => {
    const { t } = await getMailTranslator();
    const mail = renderAutoExtendMail(
      { kind: "auto_extend_failed", errorCode: "presetArchived", rotationName: "Samstagsdienst", calendarName: "Team", appUrl: "https://app" },
      t
    );
    expect(mail.subject).toBe("Rotation „Samstagsdienst“ nicht automatisch verlängert");
    expect(mail.html).toContain("„Team“");
    expect(mail.html).toContain("Das Preset der Rotation ist archiviert.");
    expect(mail.html).toContain("https://app/rotations");
  });

  it("writes the year without a thousands separator", async () => {
    const { t } = await getMailTranslator();
    const mail = renderAutoExtendMail(
      { kind: "auto_extend_holidays_missing", year: 2027, rotationName: "Samstagsdienst", calendarName: "Team", appUrl: "https://app" },
      t
    );
    expect(mail.subject).toBe("Feiertage 2027 fehlen: Rotation „Samstagsdienst“");
    expect(mail.html).not.toContain("2.027");
  });
});

describe("dispatchAutoExtendNotifications", () => {
  it("sends a failure to the calendar owner only", async () => {
    const { team, rotation } = await seedGenerated();
    enableAutoExtend(rotation.id);
    archive(team.presetId, new Date());
    await autoExtendRotation(rotation.id, at("2026-11-10"));

    const graph = new FakeGraph();
    const result = await dispatchAutoExtendNotifications(graph, getOutlookConfig()!, at("2026-11-10"));
    expect(result).toMatchObject({ sent: 1, skipped: 0, failed: 0, authError: null });
    const owner = db.select({ email: user.email }).from(user).where(eq(user.id, team.ownerId)).get()!;
    expect(graph.mails).toHaveLength(1);
    expect(graph.mails[0]).toMatchObject({ to: [owner.email], bcc: [] });
    expect(mailsOf(rotation.id).map((m) => m.status)).toEqual(["sent"]);
  });

  it("skips a failure fixed before sending and a banned owner", async () => {
    const fixed = await seedGenerated();
    enableAutoExtend(fixed.rotation.id);
    archive(fixed.team.presetId, new Date());
    await autoExtendRotation(fixed.rotation.id, at("2026-11-10"));
    archive(fixed.team.presetId, null);
    expect((await autoExtendRotation(fixed.rotation.id, at("2026-11-11"))).kind).toBe("extended");

    const banned = await seedGenerated();
    enableAutoExtend(banned.rotation.id);
    archive(banned.team.presetId, new Date());
    await autoExtendRotation(banned.rotation.id, at("2026-11-10"));
    db.update(user).set({ banned: true }).where(eq(user.id, banned.team.ownerId)).run();

    const graph = new FakeGraph();
    const result = await dispatchAutoExtendNotifications(graph, getOutlookConfig()!, at("2026-11-11"));
    expect(result).toMatchObject({ sent: 0, skipped: 2 });
    expect(graph.mails).toEqual([]);
  });
});
