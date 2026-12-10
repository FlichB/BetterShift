import fs from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { callName } from "@/lib/people/names";
import { userNames } from "@/lib/people/schema";
import { createUser } from "@/tests/helpers/seed";

const dir = path.join(process.cwd(), "drizzle", "fork");
const statements = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith(".sql"))
  .flatMap((f) => fs.readFileSync(path.join(dir, f), "utf8").split("--> statement-breakpoint"))
  .map((s) => s.trim());
const backfill = statements.find((s) => s.startsWith("INSERT OR IGNORE INTO `user_names`"))!;

describe("user_names backfill", () => {
  it("exists and rewrites both templates", () => {
    expect(backfill).toBeTruthy();
    expect(statements.some((s) => s.includes("replace(`entry_title`, '{Vorname}', '{Nickname}')") && s.includes("`day_off_title`"))).toBe(true);
  });

  it("splits at the first space and keeps every call name equal to the old first word", () => {
    const cases: [string, string, string, string][] = [
      // name, firstName, lastName, old {Vorname}
      ["Anna Maria Huber", "Anna", "Maria Huber", "Anna"],
      ["  Günther  ", "Günther", "", "Günther"],
      ["Max\tMuster", "Max", "Muster", "Max"],
      ["Eva  Lang", "Eva", "Lang", "Eva"],
    ];
    const ids = cases.map(([name]) => {
      const id = createUser("seed");
      db.update(user).set({ name }).where(eq(user.id, id)).run();
      return id;
    });
    db.run(sql.raw(backfill));
    cases.forEach(([name, firstName, lastName, old], i) => {
      const row = db.select().from(userNames).where(eq(userNames.userId, ids[i])).get()!;
      expect([row.firstName, row.lastName, row.nickname]).toEqual([firstName, lastName, null]);
      expect(callName({ name, firstName: row.firstName, nickname: row.nickname })).toBe(old);
    });
  });

  it("gives an empty name an empty first name, so the call name stays the e-mail local part", () => {
    const id = createUser("leer");
    db.update(user).set({ name: "", email: "leer.person@example.test" }).where(eq(user.id, id)).run();
    db.run(sql.raw(backfill));
    const row = db.select().from(userNames).where(eq(userNames.userId, id)).get()!;
    expect(row.firstName).toBe("");
    expect(callName({ name: "", email: "leer.person@example.test", firstName: row.firstName })).toBe("leer.person");
  });

  it("leaves existing rows alone", () => {
    const id = createUser("Thomas Maier");
    db.insert(userNames).values({ userId: id, firstName: "Thomas", lastName: "Maier", nickname: "Tom" }).run();
    db.run(sql.raw(backfill));
    expect(db.select().from(userNames).where(eq(userNames.userId, id)).get()!.nickname).toBe("Tom");
  });
});

describe("backfill whitespace handling", () => {
  const jsWhitespace = Array.from({ length: 0x10000 }, (_, i) => i).filter((i) => /\s/.test(String.fromCharCode(i)));

  it("replaces exactly the characters JS \s matches (parsed from the migration SQL)", () => {
    const listed = [...backfill.matchAll(/char\((\d+)\)/g)].map((m) => Number(m[1]));
    // U+0020 needs no replacement, everything else must be listed
    expect([...new Set([...listed, 32])].sort((a, b) => a - b)).toEqual(jsWhitespace);
  });

  it("keeps the call name equal to the old first word for every whitespace character", () => {
    const oldRule = (name: string) => name.trim().replace(/\s+/g, " ").split(" ")[0];
    const names: string[] = [];
    for (const code of jsWhitespace) {
      const c = String.fromCharCode(code);
      names.push(`Anna${c}Maria Huber`, `${c}Anna Huber${c}`, `Anna${c}${c}Huber`);
    }
    const ids = names.map((name) => {
      const id = createUser("seed");
      db.update(user).set({ name }).where(eq(user.id, id)).run();
      return id;
    });
    db.run(sql.raw(backfill));
    names.forEach((name, i) => {
      const row = db.select().from(userNames).where(eq(userNames.userId, ids[i])).get()!;
      expect(callName({ name, firstName: row.firstName, nickname: row.nickname }), JSON.stringify(name)).toBe(oldRule(name));
    });
  });
});
