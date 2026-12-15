// [fork] Per-user switches for swap notification mails (spec 12.27). A missing row means everything on.
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { notificationPreferences, type NotificationKind } from "@/lib/notify/schema";
import type { NotificationPreferences } from "@/lib/notify/types";

export const DEFAULT_PREFERENCES: NotificationPreferences = {
  offersToAll: true,
  offersToMe: true,
  myOffers: true,
  myDayOffs: true,
  dayOffRequests: true,
  myVacations: true,
  vacationRequests: true,
  // [fork] SPEC 12.53: covers all team events ("Termine der anderen in Outlook"); the name stays from 12.52.
  othersVacations: true,
  noExperienced: true, // [fork] SPEC 12.57
};

export function preferenceFor(kind: NotificationKind): keyof NotificationPreferences {
  switch (kind) {
    case "offer_to_all":
    case "forced_to_all":
      return "offersToAll";
    case "offer_to_me":
    case "forced_to_me":
      return "offersToMe";
    case "offer_accepted":
    case "offer_declined":
    case "duty_transferred":
    case "counter_chosen":
      return "myOffers";
    case "no_experienced":
      return "noExperienced"; // [fork] SPEC 12.57
  }
}

export function getPreferences(userId: string): NotificationPreferences {
  const row = db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId)).get();
  return row
    ? {
        offersToAll: row.offersToAll,
        offersToMe: row.offersToMe,
        myOffers: row.myOffers,
        myDayOffs: row.myDayOffs,
        dayOffRequests: row.dayOffRequests,
        myVacations: row.myVacations,
        vacationRequests: row.vacationRequests,
        othersVacations: row.othersVacations, // [fork] SPEC 12.52
        noExperienced: row.noExperienced, // [fork] SPEC 12.57
      }
    : { ...DEFAULT_PREFERENCES };
}

export function setPreferences(userId: string, prefs: NotificationPreferences): NotificationPreferences {
  db.insert(notificationPreferences)
    .values({ userId, ...prefs })
    .onConflictDoUpdate({ target: notificationPreferences.userId, set: prefs })
    .run();
  return prefs;
}

/** A request body: like NotificationPreferences, but an older client may omit othersVacations (SPEC 12.52) and noExperienced (SPEC 12.57). */
export type NotificationPreferencesInput = Omit<NotificationPreferences, "othersVacations" | "noExperienced"> & {
  othersVacations?: boolean;
  noExperienced?: boolean;
};

/** The seven classic boolean switches plus optional newer ones; anything else is rejected. */
export function validatePreferences(body: unknown): NotificationPreferencesInput | null {
  if (typeof body !== "object" || body === null) return null;
  const { offersToAll, offersToMe, myOffers, myDayOffs, dayOffRequests, myVacations, vacationRequests, othersVacations, noExperienced } =
    body as Record<string, unknown>;
  const flags = [offersToAll, offersToMe, myOffers, myDayOffs, dayOffRequests, myVacations, vacationRequests];
  if (!flags.every((flag) => typeof flag === "boolean")) return null;
  if (othersVacations !== undefined && typeof othersVacations !== "boolean") return null;
  if (noExperienced !== undefined && typeof noExperienced !== "boolean") return null; // [fork] SPEC 12.57
  return {
    ...({ offersToAll, offersToMe, myOffers, myDayOffs, dayOffRequests, myVacations, vacationRequests } as Omit<
      NotificationPreferences,
      "othersVacations" | "noExperienced"
    >),
    ...(othersVacations !== undefined ? { othersVacations } : {}),
    ...(noExperienced !== undefined ? { noExperienced } : {}),
  };
}
