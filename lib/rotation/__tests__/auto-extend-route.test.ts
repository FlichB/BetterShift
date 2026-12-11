// [fork] SPEC 12.51: switch and lead of "Automatisch fortschreiben" through the rotation API.
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { POST } from "@/app/api/rotations/route";
import { PUT } from "@/app/api/rotations/[id]/route";
import { GET } from "@/app/api/rotations/[id]/auto-extend/route";
import { inputFromRotation } from "@/lib/rotation/input";
import { rotationAutoExtend } from "@/lib/rotation/schema";
import { createRotation, getRotation } from "@/lib/rotation/service";
import { at, seedGenerated, statusOf } from "@/lib/rotation/__tests__/auto-extend-fixtures";
import { createUser, rotationInputFor, seedTeam, setRole } from "@/tests/helpers/seed";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/auth/sessions", () => ({ getSessionUser: async () => (session.userId ? { id: session.userId } : null) }));

const post = (body: unknown) =>
  POST(new NextRequest("http://localhost/api/rotations", { method: "POST", body: JSON.stringify(body) }));
const put = (id: string, body: unknown) =>
  PUT(new NextRequest(`http://localhost/api/rotations/${id}`, { method: "PUT", body: JSON.stringify(body) }), {
    params: Promise.resolve({ id }),
  });
const get = (id: string) =>
  GET(new NextRequest(`http://localhost/api/rotations/${id}/auto-extend`), { params: Promise.resolve({ id }) });
/** The stored rotation as a save body; inputFromRotation carries no auto-extend fields. */
const bodyOf = (id: string, patch: Record<string, unknown> = {}) => ({ ...inputFromRotation(getRotation(id)!), ...patch });

describe("PUT /api/rotations/[id] (SPEC 12.51)", () => {
  it("refuses to switch on without a plan end", async () => {
    const team = seedTeam({ members: 4 });
    const rotation = createRotation(rotationInputFor(team, team.memberIds), team.ownerId, at("2026-10-21"));
    setRole(team.ownerId, "admin");
    session.userId = team.ownerId;
    const res = await put(rotation.id, bodyOf(rotation.id, { autoExtendEnabled: true }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "autoExtendNoPlan" });
    expect(getRotation(rotation.id)?.autoExtendEnabled).toBe(false);
  });

  it("switches on with a plan end, rechecks today, and keeps the values when the fields are left out", async () => {
    const { team, rotation } = await seedGenerated();
    setRole(team.ownerId, "admin");
    session.userId = team.ownerId;
    db.insert(rotationAutoExtend).values({ rotationId: rotation.id, checkedOn: "2026-11-10" }).run();

    expect((await put(rotation.id, bodyOf(rotation.id, { autoExtendEnabled: true, autoExtendMonths: 3 }))).status).toBe(200);
    expect(getRotation(rotation.id)).toMatchObject({ autoExtendEnabled: true, autoExtendMonths: 3 });
    expect(statusOf(rotation.id)?.checkedOn).toBeNull();

    db.update(rotationAutoExtend).set({ checkedOn: "2026-11-10" }).where(eq(rotationAutoExtend.rotationId, rotation.id)).run();
    expect((await put(rotation.id, bodyOf(rotation.id))).status).toBe(200);
    expect(getRotation(rotation.id)).toMatchObject({ autoExtendEnabled: true, autoExtendMonths: 3 });
    expect(statusOf(rotation.id)?.checkedOn).toBeNull(); // every save of a switched-on rotation rechecks

    db.update(rotationAutoExtend).set({ checkedOn: "2026-11-10" }).where(eq(rotationAutoExtend.rotationId, rotation.id)).run();
    expect((await put(rotation.id, bodyOf(rotation.id, { autoExtendMonths: 12 }))).status).toBe(200);
    expect(statusOf(rotation.id)?.checkedOn).toBeNull(); // a new lead is checked again today
  });

  it("rechecks a switched-on rotation after any save, and leaves checkedOn alone when the switch is off", async () => {
    const { team, rotation } = await seedGenerated();
    setRole(team.ownerId, "admin");
    session.userId = team.ownerId;
    const setChecked = () =>
      db.insert(rotationAutoExtend).values({ rotationId: rotation.id, checkedOn: "2026-11-10" }).onConflictDoUpdate({
        target: rotationAutoExtend.rotationId,
        set: { checkedOn: "2026-11-10" },
      }).run();

    setChecked();
    expect((await put(rotation.id, bodyOf(rotation.id, { name: "Nur Name" }))).status).toBe(200);
    expect(statusOf(rotation.id)?.checkedOn).toBe("2026-11-10"); // switch off: untouched

    expect((await put(rotation.id, bodyOf(rotation.id, { autoExtendEnabled: true }))).status).toBe(200);
    setChecked();
    expect((await put(rotation.id, bodyOf(rotation.id, { name: "Anderer Name" }))).status).toBe(200);
    expect(statusOf(rotation.id)?.checkedOn).toBeNull(); // switch on: a name-only save clears the check
  });

  it("rejects a lead outside 1–24 months", async () => {
    const { team, rotation } = await seedGenerated();
    setRole(team.ownerId, "admin");
    session.userId = team.ownerId;
    const res = await put(rotation.id, bodyOf(rotation.id, { autoExtendEnabled: true, autoExtendMonths: 25 }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "autoExtendMonths" });
  });

  it("refuses switch and lead to a Verwaltung without the admin role", async () => {
    const { team, rotation } = await seedGenerated(); // the owner has canManageRotations but no admin role
    session.userId = team.ownerId;

    const on = await put(rotation.id, bodyOf(rotation.id, { autoExtendEnabled: true }));
    expect(on.status).toBe(403);
    expect(await on.json()).toEqual({ error: "adminOnly" });
    const lead = await put(rotation.id, bodyOf(rotation.id, { autoExtendMonths: 3 }));
    expect(lead.status).toBe(403);
    expect(await lead.json()).toEqual({ error: "adminOnly" });
    expect(getRotation(rotation.id)).toMatchObject({ autoExtendEnabled: false, autoExtendMonths: 6 });
  });

  it("lets a Verwaltung without the admin role edit other fields and keeps switch and lead", async () => {
    const { team, rotation } = await seedGenerated();
    setRole(team.ownerId, "admin");
    session.userId = team.ownerId;
    expect((await put(rotation.id, bodyOf(rotation.id, { autoExtendEnabled: true, autoExtendMonths: 3 }))).status).toBe(200);
    setRole(team.ownerId, null);

    // Left out entirely (as inputFromRotation does) and sent unchanged (as the form does).
    expect((await put(rotation.id, bodyOf(rotation.id, { name: "Umbenannt" }))).status).toBe(200);
    expect(
      (await put(rotation.id, bodyOf(rotation.id, { name: "Nochmals", autoExtendEnabled: true, autoExtendMonths: 3 }))).status,
    ).toBe(200);
    expect(getRotation(rotation.id)).toMatchObject({ name: "Nochmals", autoExtendEnabled: true, autoExtendMonths: 3 });
  });
});

describe("POST /api/rotations (SPEC 12.51)", () => {
  it("refuses a new rotation switched on: it has no plan end yet", async () => {
    const team = seedTeam({ members: 4 });
    setRole(team.ownerId, "admin");
    session.userId = team.ownerId;
    const res = await post({ ...rotationInputFor(team, team.memberIds), autoExtendEnabled: true });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "autoExtendNoPlan" });
  });
});

describe("GET /api/rotations/[id]/auto-extend (SPEC 12.51)", () => {
  it("answers the Verwaltung with switch, lead, plan end and status, others with 403", async () => {
    const { team, rotation } = await seedGenerated();
    session.userId = team.ownerId;
    const res = await get(rotation.id);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      enabled: false,
      months: 6,
      planEnd: "2026-11-28",
      target: null,
      status: { error: null, extendedTo: null, warnings: [] },
    });
    session.userId = createUser("Fremd");
    expect((await get(rotation.id)).status).toBe(403);
    expect((await get("missing")).status).toBe(404);
  });
});
