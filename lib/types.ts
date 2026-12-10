import type { CalendarViewSettings } from "./view-settings";
import type { BundleRef, Capability } from "./permission-bundles";
import type { CustomFieldInputValue } from "./custom-fields";

// Re-export types from Drizzle schema
export type { Calendar, Shift, ExternalSync } from "./db/schema";

/** The bundle identity behind a caller's effective access — null for the owner. */
export type CalendarBundleRef = BundleRef;

export interface CalendarWithCount {
  id: string;
  name: string;
  color: string;
  ownerId?: string | null;
  guestBundleId?: string | null;
  signupsEnabled?: boolean;
  splitShiftsEnabled?: boolean;
  /** The calendar's own view; null means everyone sees their personal view */
  viewSettings?: CalendarViewSettings | null;
  createdAt: Date | null;
  updatedAt: Date | null;
  _count?: number;
  // Effective access for the current caller (Stufe 2) — replaces the old
  // sharePermission/tokenPermission/guestPermission enum fields.
  capabilities?: Capability[];
  bundle?: CalendarBundleRef | null;
  isSubscribed?: boolean;
  subscriptionSource?: "guest" | "shared" | "token";
  canSignUpSelf?: boolean;
  canSignUpOthers?: boolean;
}

export interface ShiftWithCalendar {
  id: string;
  calendarId: string;
  presetId?: string | null;
  calendar?: {
    id: string;
    name: string;
    color: string;
  };
  date: Date | null;
  startTime: string;
  endTime: string;
  title: string;
  color: string;
  notes?: string | null;
  isAllDay?: boolean;
  syncedFromExternal?: boolean;
  externalSyncId?: string | null;
  signupCapacity?: number | null;
  signups?: ShiftSignupUser[];
  /** [fork] Set only on a rendering copy of a duty: the Platz it stands for (null userId = open Platz). */
  dutyPlace?: { shiftId: string; userId: string | null };
  /** [fork] Set only on a rendering entry of a Dienstfrei; never a stored shift. */
  dayOff?: { id: string };
  /** [fork] Urlaub: set only on a rendering entry of a vacation day; never a stored shift. */
  vacation?: { id: string };
  /** Additional time ranges beyond startTime/endTime (split shifts). Empty/undefined for a normal shift. */
  segments?: { startTime: string; endTime: string }[];
  /** Values for this calendar's custom fields, keyed by the definition's `key`. Absent when the calendar defines none. */
  customFields?: Record<string, CustomFieldInputValue>;
  // Optional (not just nullable): the create-mutation's optimistic shift in
  // useShifts.ts predates the server response and has no value for it yet.
  createdBy?: string | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface ShiftSignupUser {
  id: string;
  name: string | null;
  email: string;
  image?: string | null;
  firstName?: string | null; // [fork] SPEC 12.49
  nickname?: string | null; // [fork]
}

export interface CalendarMember {
  id: string;
  name: string | null;
  image?: string | null;
  firstName?: string | null; // [fork] SPEC 12.49
  nickname?: string | null; // [fork]
}
