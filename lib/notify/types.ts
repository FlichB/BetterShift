// [fork] Client-safe notification types (no database imports).
export interface NotificationPreferences {
  offersToAll: boolean;
  offersToMe: boolean;
  myOffers: boolean;
  myDayOffs: boolean;
  dayOffRequests: boolean;
  myVacations: boolean; // [fork] Urlaub
  vacationRequests: boolean; // [fork] Urlaub
  othersVacations: boolean; // [fork] SPEC 12.52: team events of others' vacations in Outlook
  noExperienced: boolean; // [fork] SPEC 12.57: mail to the Verwaltung
}

export interface NotificationSettings {
  /** false when no Outlook/Graph mailbox is configured: switches are shown but nothing is sent. */
  configured: boolean;
  preferences: NotificationPreferences;
  /** [fork] SPEC 12.57: the caller manages rotations in some calendar (the Verwaltung); gates Verwaltung-only switches. */
  managesRotations: boolean;
}
