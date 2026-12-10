import { describe, expect, it } from "vitest";
import { callName, cleanName, comparePeople, fullName, personLabel, splitName, validateNames } from "@/lib/people/names";

describe("splitName", () => {
  it("splits at the first space after collapsing whitespace", () => {
    expect(splitName("Anna Maria Huber")).toEqual({ firstName: "Anna", lastName: "Maria Huber" });
    expect(splitName("  Max\tMuster ")).toEqual({ firstName: "Max", lastName: "Muster" });
    expect(splitName("Günther")).toEqual({ firstName: "Günther", lastName: "" });
    expect(splitName(null)).toEqual({ firstName: "", lastName: "" });
  });
});

describe("callName", () => {
  it("prefers the nickname, then the first name", () => {
    expect(callName({ name: "Thomas Maier", firstName: "Thomas", nickname: "Tom" })).toBe("Tom");
    expect(callName({ name: "Anna Maria Huber", firstName: "Anna Maria", nickname: null })).toBe("Anna Maria");
  });

  it("falls back to the first word of the name, then the e-mail local part (legacy behaviour)", () => {
    expect(callName({ name: "  Günther   Maier " })).toBe("Günther");
    expect(callName({ name: "", email: "g.maier@example.at" })).toBe("g.maier");
    expect(callName({ name: null, email: null })).toBe("");
    expect(callName({ name: "Günther Maier", firstName: "", nickname: "  " })).toBe("Günther");
  });
});

describe("personLabel", () => {
  it("adds the nickname in brackets", () => {
    expect(personLabel({ name: "Thomas Maier", nickname: "Tom" })).toBe("Thomas Maier (Tom)");
    expect(personLabel({ name: "Thomas Maier", nickname: null })).toBe("Thomas Maier");
    expect(personLabel({ name: "", email: "x@y.at", nickname: "X" })).toBe("x@y.at (X)");
  });
});

describe("comparePeople", () => {
  it("sorts by first name, then last name", () => {
    const people = [
      { name: "Thomas Maier", firstName: "Thomas", lastName: "Maier" },
      { name: "Anna Zeller", firstName: "Anna", lastName: "Zeller" },
      { name: "Thomas Huber", firstName: "Thomas", lastName: "Huber" },
      { name: "Bernd Ast" },
    ];
    expect(people.sort(comparePeople).map((p) => p.name)).toEqual(["Anna Zeller", "Bernd Ast", "Thomas Huber", "Thomas Maier"]);
  });
});

describe("fullName and cleanName", () => {
  it("joins and collapses", () => {
    expect(fullName(" Anna  Maria ", "Huber")).toBe("Anna Maria Huber");
    expect(fullName("Günther", "")).toBe("Günther");
    expect(cleanName(undefined)).toBe("");
  });
});

describe("validateNames", () => {
  it("accepts and cleans valid input, empty nickname becomes null", () => {
    expect(validateNames({ firstName: " Anna ", lastName: "Huber", nickname: " " })).toEqual({
      ok: true,
      value: { firstName: "Anna", lastName: "Huber", nickname: null },
    });
    expect(validateNames({ firstName: "Thomas", lastName: "Maier", nickname: "Tom" })).toEqual({
      ok: true,
      value: { firstName: "Thomas", lastName: "Maier", nickname: "Tom" },
    });
  });

  it("names the first invalid field", () => {
    expect(validateNames({ firstName: "", lastName: "Huber" })).toEqual({ ok: false, field: "firstName" });
    expect(validateNames({ firstName: "Anna", lastName: "  " })).toEqual({ ok: false, field: "lastName" });
    expect(validateNames({ firstName: "Anna", lastName: "Huber", nickname: "x".repeat(31) })).toEqual({ ok: false, field: "nickname" });
    expect(validateNames({ firstName: "x".repeat(51), lastName: "Huber" })).toEqual({ ok: false, field: "firstName" });
    expect(validateNames({ firstName: 1, lastName: "Huber" })).toEqual({ ok: false, field: "firstName" });
    expect(validateNames(null)).toEqual({ ok: false, field: "firstName" });
  });
});
