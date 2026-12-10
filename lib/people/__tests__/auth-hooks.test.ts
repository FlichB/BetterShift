// [fork] SPEC 12.49: helpers behind the better-auth hooks in lib/auth.ts.
import { describe, expect, it } from "vitest";
import { changesName, namesFromSignUp, rememberProfileNames, signUpNamesMissing, takeProfileNames } from "@/lib/people/auth-hooks";

describe("auth hooks helpers", () => {
  it("reads the names typed at sign-up, else splits the name", () => {
    expect(namesFromSignUp({ firstName: " Anna Maria ", lastName: "Huber" }, "Anna Maria Huber")).toEqual({ firstName: "Anna Maria", lastName: "Huber" });
    expect(namesFromSignUp({}, "Max Muster")).toEqual({ firstName: "Max", lastName: "Muster" });
    expect(namesFromSignUp(undefined, null)).toEqual({ firstName: "", lastName: "" });
  });

  it("flags a sign-up without both names", () => {
    expect(signUpNamesMissing({ firstName: "Anna", lastName: "Huber" })).toBe(false);
    expect(signUpNamesMissing({ firstName: "Anna", lastName: " " })).toBe(true);
    expect(signUpNamesMissing({ name: "Anna Huber" })).toBe(true);
  });

  it("keeps provider names for one sign-in, keyed by e-mail, for at most ten minutes", () => {
    rememberProfileNames("Anna@Example.at", "Anna Maria", "Huber", 1_000);
    expect(takeProfileNames("anna@example.at", 2_000)).toEqual({ firstName: "Anna Maria", lastName: "Huber" });
    expect(takeProfileNames("anna@example.at", 2_000)).toBeNull(); // taken once
    rememberProfileNames("b@example.at", "B", "C", 0);
    expect(takeProfileNames("b@example.at", 10 * 60_000 + 1)).toBeNull(); // expired
    rememberProfileNames("c@example.at", undefined, undefined, 0);
    expect(takeProfileNames("c@example.at", 1)).toBeNull(); // nothing usable
  });

  it("detects a name change in a better-auth update", () => {
    expect(changesName({ name: "X" })).toBe(true);
    expect(changesName({ image: "a.png" })).toBe(false);
    expect(changesName({ name: undefined, image: "a.png" })).toBe(false);
  });
});
