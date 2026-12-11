import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { ensureNames, holderOf, loadNames, namesOf, nicknameMatches, setNames } from "@/lib/people/service";
import { createUser } from "@/tests/helpers/seed";

describe("people service", () => {
  it("setNames writes the names and user.name", () => {
    const id = createUser("Alt Name");
    setNames(id, { firstName: "Anna Maria", lastName: "Huber", nickname: "Mia" });
    expect(namesOf(id)).toEqual({ firstName: "Anna Maria", lastName: "Huber", nickname: "Mia" });
    expect(db.select({ name: user.name }).from(user).where(eq(user.id, id)).get()!.name).toBe("Anna Maria Huber");
    setNames(id, { firstName: "Anna", lastName: "Huber", nickname: null });
    expect(namesOf(id)!.nickname).toBeNull();
  });

  it("ensureNames never overwrites", () => {
    const id = createUser("Thomas Maier");
    ensureNames(id, { firstName: "Thomas", lastName: "Maier" });
    setNames(id, { firstName: "Thomas", lastName: "Maier", nickname: "Tom" });
    ensureNames(id, { firstName: "X", lastName: "Y" });
    expect(namesOf(id)).toEqual({ firstName: "Thomas", lastName: "Maier", nickname: "Tom" });
  });

  it("loadNames returns only users with a row; holderOf falls back without one", () => {
    const a = createUser("Anna Huber");
    const b = createUser("Bernd Ast");
    setNames(a, { firstName: "Anna", lastName: "Huber", nickname: null });
    const map = loadNames([a, b]);
    expect(map.get(a)?.firstName).toBe("Anna");
    expect(map.has(b)).toBe(false);
    expect(loadNames([]).size).toBe(0);
    expect(holderOf(b)).toMatchObject({ name: "Bernd Ast", firstName: null, nickname: null });
    expect(holderOf("missing")).toEqual({ name: null, email: null, firstName: null, nickname: null });
  });

  it("nicknameMatches finds users by nickname", () => {
    const id = createUser("Thomas Maier");
    setNames(id, { firstName: "Thomas", lastName: "Maier", nickname: "Tommy" });
    const noNickname = createUser("Anna Huber");
    setNames(noNickname, { firstName: "Anna", lastName: "Huber", nickname: null });
    const noRow = createUser("Bernd Ast");
    const hits = db.select({ id: user.id }).from(user).where(nicknameMatches(user.id, "%tomm%", true)).all();
    expect(hits.map((h) => h.id)).toContain(id);
    expect(hits.map((h) => h.id)).not.toContain(noNickname);
    expect(hits.map((h) => h.id)).not.toContain(noRow);
    expect(db.select({ n: sql<number>`count(*)` }).from(user).where(nicknameMatches(user.id, "%zzz%", true)).get()!.n).toBe(0);
  });
});
