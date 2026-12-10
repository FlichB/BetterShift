// [fork] SPEC 12.49: helpers behind the better-auth hooks in lib/auth.ts.
import { describe, expect, it } from "vitest";
import { changesName, isOAuthCallbackPath, namesFromSignUp, rememberProfileNames, signUpNames, takeProfileNames } from "@/lib/people/auth-hooks";

describe("auth hooks helpers", () => {
  it("reads the names typed at sign-up, else splits the name", () => {
    expect(namesFromSignUp({ firstName: " Anna Maria ", lastName: "Huber" }, "Anna Maria Huber")).toEqual({ firstName: "Anna Maria", lastName: "Huber" });
    expect(namesFromSignUp({}, "Max Muster")).toEqual({ firstName: "Max", lastName: "Muster" });
    expect(namesFromSignUp(undefined, null)).toEqual({ firstName: "", lastName: "" });
  });

  it("accepts a sign-up only with both names within the limits", () => {
    expect(signUpNames({ firstName: " Anna ", lastName: "Huber", nickname: "ignored" })).toEqual({ firstName: "Anna", lastName: "Huber" });
    expect(signUpNames({ firstName: "Anna", lastName: " " })).toBeNull();
    expect(signUpNames({ name: "Anna Huber" })).toBeNull();
    expect(signUpNames({ firstName: "A".repeat(51), lastName: "Huber" })).toBeNull();
    expect(signUpNames({ firstName: "A".repeat(50), lastName: "B".repeat(50) })).not.toBeNull();
    expect(signUpNames({ firstName: 5, lastName: "Huber" })).toBeNull();
  });

  it("recognises the endpoints that create an account from a provider profile", () => {
    for (const path of ["/callback/:id", "/callback/google", "/oauth2/callback/:providerId", "/oauth2/callback/custom-oidc", "/sign-in/social"]) {
      expect(isOAuthCallbackPath(path)).toBe(true);
    }
    for (const path of ["/sign-up/email", "/admin/create-user", "/callback", "", null, undefined]) {
      expect(isOAuthCallbackPath(path)).toBe(false);
    }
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
