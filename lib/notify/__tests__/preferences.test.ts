import { describe, expect, it } from "vitest";
import { DEFAULT_PREFERENCES, getPreferences, preferenceFor, setPreferences, validatePreferences } from "@/lib/notify/preferences";
import { createUser } from "@/tests/helpers/seed";

describe("notification preferences", () => {
  it("defaults to everything on and stores changes", () => {
    const userId = createUser("Pref");
    expect(getPreferences(userId)).toEqual(DEFAULT_PREFERENCES);
    expect(getPreferences(userId).othersVacations).toBe(true); // [fork] SPEC 12.52
    setPreferences(userId, { offersToAll: false, offersToMe: true, myOffers: true, myDayOffs: true, dayOffRequests: false, myVacations: true, vacationRequests: true, othersVacations: false });
    expect(getPreferences(userId)).toEqual({ offersToAll: false, offersToMe: true, myOffers: true, myDayOffs: true, dayOffRequests: false, myVacations: true, vacationRequests: true, othersVacations: false });
    setPreferences(userId, { offersToAll: true, offersToMe: false, myOffers: false, myDayOffs: false, dayOffRequests: true, myVacations: true, vacationRequests: true, othersVacations: true });
    expect(getPreferences(userId)).toEqual({ offersToAll: true, offersToMe: false, myOffers: false, myDayOffs: false, dayOffRequests: true, myVacations: true, vacationRequests: true, othersVacations: true });
  });

  it("maps kinds to switches", () => {
    expect(preferenceFor("offer_to_all")).toBe("offersToAll");
    expect(preferenceFor("offer_to_me")).toBe("offersToMe");
    expect(preferenceFor("offer_accepted")).toBe("myOffers");
    expect(preferenceFor("offer_declined")).toBe("myOffers");
  });

  it("accepts seven or eight booleans (an older client omits othersVacations)", () => {
    const all = { offersToAll: true, offersToMe: false, myOffers: true, myDayOffs: false, dayOffRequests: true, myVacations: true, vacationRequests: true, othersVacations: false };
    expect(validatePreferences(all)).toEqual(all);
    const older: Record<string, boolean> = { ...all };
    delete older.othersVacations;
    expect(validatePreferences(older)).toEqual(older);
    expect(validatePreferences({ ...all, othersVacations: "no" })).toBeNull();
    expect(validatePreferences({ offersToAll: true, offersToMe: false, myOffers: true })).toBeNull();
    expect(validatePreferences({ ...all, offersToAll: "yes" })).toBeNull();
    expect(validatePreferences({ offersToAll: true })).toBeNull();
    expect(validatePreferences(null)).toBeNull();
  });
});
