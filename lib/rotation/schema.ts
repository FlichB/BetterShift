// [fork] Rotation tables. Kept out of lib/db/schema.ts and migrated through
// their own track (drizzle/fork), see docs/adr/0002-eigene-migrationsspur-fuer-fork.md.
// Uses only the core query API — these tables are not part of db.query.
import { sql } from "drizzle-orm";
import { index, integer, primaryKey, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import { calendars, shiftPresets, shifts, user } from "@/lib/db/schema";
import type { DayOffTiming } from "@/lib/dayoff/types"; // [fork]
import type { HorizonCadence } from "@/lib/outlook/horizon"; // [fork] SPEC 12.47
import type { ReinforcedDate, RotationDutyKind, RotationPeriod, SkipDate } from "@/lib/rotation/types";

export const rotations = sqliteTable(
  "rotations",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    calendarId: text("calendar_id")
      .notNull()
      .references(() => calendars.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // null once the preset is deleted; generating then fails until a new one is picked
    presetId: text("preset_id").references(() => shiftPresets.id, { onDelete: "set null" }),
    perShift: integer("per_shift").notNull(),
    period: text("period").$type<RotationPeriod>().notNull(),
    periodDays: integer("period_days"),
    startDate: text("start_date").notNull(),
    startOffset: integer("start_offset").notNull().default(0),
    weekdays: text("weekdays", { mode: "json" }).$type<number[]>().notNull().default(sql`'[]'`),
    skipDates: text("skip_dates", { mode: "json" }).$type<SkipDate[]>().notNull().default(sql`'[]'`),
    // [fork] Schließtage (spec 2026-10-27): Feiertagskalender, Text bei Schließung, geöffnete Feiertage.
    holidayCalendarId: text("holiday_calendar_id").references(() => calendars.id, { onDelete: "set null" }),
    closedTitle: text("closed_title").notNull().default("Geschlossen"),
    holidayOpenDates: text("holiday_open_dates", { mode: "json" }).$type<string[]>().notNull().default(sql`'[]'`),
    // [fork] Verstärkte Tage (spec 2026-10-27): more Plätze on single dates.
    reinforcedDates: text("reinforced_dates", { mode: "json" }).$type<ReinforcedDate[]>().notNull().default(sql`'[]'`),
    // [fork] Eintragsvorlage (spec 2026-10-27 "Ein Eintrag pro Person").
    // [fork] SPEC 12.49: stored values use {Nickname} (migration 0021); the service always writes the value, so this old default is never used.
    entryTitle: text("entry_title").notNull().default("{Vorname} Dienst"),
    // [fork] Dienstfrei (SPEC 12.34): one free weekday per Platz after the duty.
    dayOffEnabled: integer("day_off_enabled", { mode: "boolean" }).notNull().default(false),
    // [fork] SPEC 12.49: stored values use {Nickname} (migration 0021); the service always writes the value, so this old default is never used.
    dayOffTitle: text("day_off_title").notNull().default("{Vorname} dienstfrei"),
    dayOffTiming: text("day_off_timing").$type<DayOffTiming>().notNull().default("after"), // [fork] SPEC 12.42
    // [fork] Jahresausgleich (SPEC 12.41): cut rounds at year ends and settle the previous year's Delta.
    yearlyFairness: integer("yearly_fairness", { mode: "boolean" }).notNull().default(false),
    minPresent: integer("min_present"), // [fork] Mindestbesetzung an Werktagen, null = off (SPEC 12.44)
    // [fork phase 3] Mirror this rotation's duties into the office@ calendar (spec 12.24).
    outlookEnabled: integer("outlook_enabled", { mode: "boolean" }).notNull().default(false),
    // [fork] Outlook-Horizont (SPEC 12.47): months ahead office@ sends events (null = unlimited) and when the limit moves on.
    outlookHorizonMonths: integer("outlook_horizon_months").default(3),
    outlookHorizonCadence: text("outlook_horizon_cadence").$type<HorizonCadence>().notNull().default("daily"),
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: integer("created_at", { mode: "timestamp" })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
    updatedAt: integer("updated_at", { mode: "timestamp" })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [index("rotations_calendarId_idx").on(table.calendarId)]
);

export const rotationMembers = sqliteTable(
  "rotation_members",
  {
    rotationId: text("rotation_id")
      .notNull()
      .references(() => rotations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    // [fork] Dienstfrei per Teilnehmer (SPEC 12.40): false = no Dienstfrei, e.g. an all-in contract.
    dayOff: integer("day_off", { mode: "boolean" }).notNull().default(true),
    // [fork] Jahresausgleich (SPEC 12.41): since when this person is a Teilnehmer (local YYYY-MM-DD).
    // Always written by writeMembers; the empty default only exists for the migration backfill.
    joinedOn: text("joined_on").notNull().default(""),
  },
  (table) => [primaryKey({ columns: [table.rotationId, table.userId] })]
);

/** Links a generated shift to its rotation; (rotation, date) is the idempotency key. */
export const rotationDuties = sqliteTable(
  "rotation_duties",
  {
    shiftId: text("shift_id")
      .primaryKey()
      .references(() => shifts.id, { onDelete: "cascade" }),
    rotationId: text("rotation_id")
      .notNull()
      .references(() => rotations.id, { onDelete: "cascade" }),
    date: text("date").notNull(),
    kind: text("kind").$type<RotationDutyKind>().notNull().default("duty"),
  },
  (table) => [uniqueIndex("rotation_duties_rotationId_date_idx").on(table.rotationId, table.date)]
);

/** A Gesperrter Platz: written by a swap (phase 2), never overwritten by generation. */
export const rotationSlotLocks = sqliteTable(
  "rotation_slot_locks",
  {
    shiftId: text("shift_id")
      .notNull()
      .references(() => shifts.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    replacesUserId: text("replaces_user_id").references(() => user.id, { onDelete: "set null" }),
    lockedAt: integer("locked_at", { mode: "timestamp" })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [primaryKey({ columns: [table.shiftId, table.userId] })]
);

/** [fork] Jahresausgleich (SPEC 12.41): a manager's Delta for `year` (the year that settles it). Automatic values are never stored. */
export const rotationYearDeltas = sqliteTable(
  "rotation_year_deltas",
  {
    rotationId: text("rotation_id")
      .notNull()
      .references(() => rotations.id, { onDelete: "cascade" }),
    year: integer("year").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    delta: integer("delta").notNull(),
    setBy: text("set_by").references(() => user.id, { onDelete: "set null" }),
    setAt: integer("set_at", { mode: "timestamp" })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP`),
  },
  (table) => [primaryKey({ columns: [table.rotationId, table.year, table.userId] })]
);

export type Rotation = typeof rotations.$inferSelect;
export type NewRotation = typeof rotations.$inferInsert;
