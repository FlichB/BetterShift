// [fork] Sollzustand of the office@ events: one per Platz, one per Schließeintrag (spec 12.32). Pure: no database, no Graph.
import { createHash } from "node:crypto";
import { addDays } from "@/lib/rotation/dates";
import { entryTitle, holderDisplayName } from "@/lib/rotation/entry-title";
import type { RotationDutyKind } from "@/lib/rotation/types";

/** Windows zone name Graph expects for Europe/Vienna; Exchange applies DST itself. */
export const GRAPH_TIME_ZONE = "W. Europe Standard Time";

export interface PlaceHolder {
  userId: string;
  email: string | null;
  name: string | null;
  firstName: string | null; // [fork] SPEC 12.49
  nickname: string | null;
}

export interface DutyForSync {
  shiftId: string;
  rotationId: string;
  kind: RotationDutyKind;
  date: string;
  startTime: string;
  endTime: string;
  isAllDay: boolean;
  title: string;
  /** Eintragsvorlage of the rotation. */
  entryTitle: string;
  holders: PlaceHolder[];
}

export interface GraphDateTime {
  dateTime: string;
  timeZone: string;
}

export interface Attendee {
  address: string;
  name: string | null;
}

/** Lines of the event body besides the fixed text; part of the fingerprint. */
export interface EventDetails {
  time: string | null;
  partners: string[];
}

export interface DesiredEvent {
  subject: string;
  start: GraphDateTime;
  end: GraphDateTime;
  isAllDay: boolean;
  showAs: "free" | "busy" | "oof"; // [fork] SPEC 12.54: every event is "free" now; the type keeps the Graph values
  reminder: boolean; // [fork] SPEC 12.54: off for every event; only office@'s own copy, so not part of the fingerprint
  attendees: Attendee[];
  details: EventDetails;
}

/** One office@ event: a Platz of a duty, or a whole Schließeintrag (userId null). */
export interface PlaceEvent {
  key: string;
  shiftId: string;
  userId: string | null;
  rotationId: string | null;
  date: string;
  startTime: string;
  event: DesiredEvent;
}

const at = (date: string, time: string): GraphDateTime => ({ dateTime: `${date}T${time}:00`, timeZone: GRAPH_TIME_ZONE });

export const placeKey = (shiftId: string, userId: string | null): string => (userId ? `${shiftId}:${userId}` : shiftId);

const plainCompare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0); // fingerprints must not depend on ICU

function closureEvent(duty: DutyForSync): DesiredEvent {
  const details: EventDetails = { time: null, partners: [] };
  if (duty.isAllDay) {
    return { subject: duty.title, start: at(duty.date, "00:00"), end: at(addDays(duty.date, 1), "00:00"), isAllDay: true, showAs: "free", reminder: false, attendees: [], details };
  }
  // Spec 12.3: an end at or before the start means the entry runs past midnight.
  const endDate = duty.endTime <= duty.startTime ? addDays(duty.date, 1) : duty.date;
  return { subject: duty.title, start: at(duty.date, duty.startTime), end: at(endDate, duty.endTime), isAllDay: false, showAs: "free", reminder: false, attendees: [], details };
}

/** Spec 12.32: one all-day, free event per Platz with its holder invited (the team is added by the sync, SPEC 12.54); a Schließeintrag stays one event. */
export function desiredEvents(duty: DutyForSync): PlaceEvent[] {
  const base = { shiftId: duty.shiftId, rotationId: duty.rotationId, date: duty.date, startTime: duty.startTime };
  if (duty.kind === "closed") return [{ ...base, key: placeKey(duty.shiftId, null), userId: null, event: closureEvent(duty) }];

  const seen = new Set<string>();
  const result: PlaceEvent[] = [];
  for (const holder of duty.holders) {
    const address = holder.email?.trim().toLowerCase();
    if (!address || seen.has(address)) continue;
    seen.add(address);
    result.push(holderEvent(duty, holder, address));
  }
  return result;
}

/** One holder's all-day, free Platz event; attendees empty when the holder has no address. */
function holderEvent(duty: DutyForSync, holder: PlaceHolder, address: string): PlaceEvent {
  const time = duty.isAllDay ? null : `${duty.startTime}–${duty.endTime}`;
  const partners = duty.holders
    .filter((h) => h.userId !== holder.userId)
    .map((h) => holderDisplayName(h))
    .filter(Boolean)
    .sort(plainCompare);
  return {
    shiftId: duty.shiftId,
    rotationId: duty.rotationId,
    date: duty.date,
    startTime: duty.startTime,
    key: placeKey(duty.shiftId, holder.userId),
    userId: holder.userId,
    event: {
      subject: entryTitle(duty.entryTitle, holder, duty.title),
      start: at(duty.date, "00:00"),
      end: at(addDays(duty.date, 1), "00:00"),
      isAllDay: true,
      showAs: "free",
      reminder: false,
      attendees: address ? [{ address, name: holder.name }] : [],
      details: { time, partners },
    },
  };
}

/** A dated Dienstfrei of one holder, as the Outlook sync sees it. */
export interface DayOffForSync {
  id: string;
  shiftId: string;
  rotationId: string;
  userId: string;
  date: string;
  title: string;
  holder: PlaceHolder;
}

export const dayOffKey = (id: string, userId: string): string => `dayoff:${id}:${userId}`;

/** One all-day event per Dienstfrei with the holder invited (and the team, SPEC 12.54). */
export function desiredDayOffEvent(d: DayOffForSync): PlaceEvent {
  const address = d.holder.email?.trim().toLowerCase() ?? "";
  return {
    key: dayOffKey(d.id, d.userId),
    shiftId: d.shiftId,
    userId: d.userId,
    rotationId: d.rotationId,
    date: d.date,
    startTime: "00:00",
    event: {
      subject: d.title,
      start: at(d.date, "00:00"),
      end: at(addDays(d.date, 1), "00:00"),
      isAllDay: true,
      showAs: "free", // [fork] SPEC 12.54: one event for holder and team, so one status for all
      reminder: false,
      attendees: [{ address, name: d.holder.name }],
      details: { time: null, partners: [] },
    },
  };
}

/** [fork] Urlaub (SPEC 12.43): an approved vacation as the Outlook sync sees it. */
export interface VacationForSync {
  id: string;
  userId: string;
  startDate: string;
  endDate: string;
  startTime: string | null; // [fork] SPEC 12.46: a timed absence
  endTime: string | null;
  title: string;
  holder: PlaceHolder;
}

export const vacationKey = (id: string): string => `vacation:${id}`;

/** One event over the whole vacation (all-day, or timed on one day for an absence with a time of day) with the person invited (and the team, SPEC 12.54). */
export function desiredVacationEvent(v: VacationForSync): PlaceEvent {
  const address = v.holder.email?.trim().toLowerCase() ?? "";
  const timed = Boolean(v.startTime && v.endTime); // SPEC 12.46
  return {
    key: vacationKey(v.id),
    shiftId: v.id,
    userId: v.userId,
    rotationId: null,
    // The sync treats an event as begun from date/startTime on and never cancels it after that:
    // a vacation counts as begun on its last day, so a running one can still be changed or cancelled.
    date: v.endDate,
    startTime: "00:00",
    event: {
      subject: v.title,
      start: at(v.startDate, timed ? v.startTime! : "00:00"),
      end: timed ? at(v.startDate, v.endTime!) : at(addDays(v.endDate, 1), "00:00"),
      isAllDay: !timed,
      showAs: "free", // [fork] SPEC 12.54: one event for holder and team, so one status for all
      reminder: false,
      attendees: [{ address, name: v.holder.name }],
      // details.time is labelled "Dienstzeit" in the body; an absence is no duty, so the time stays in start/end only.
      details: { time: null, partners: [] },
    },
  };
}

/**
 * [fork] SPEC 12.53 legacy: keys of the former team copies (`duty-team:`, `dayoff-team:`, `closed-team:`, `vacation-team:`).
 * SPEC 12.54 dropped the copies; the sync only still cancels existing rows of them once, with the team text.
 */
const TEAM_KEY = /^(duty|dayoff|closed|vacation)-team:/;
export const isTeamKey = (key: string): boolean => TEAM_KEY.test(key);

/** calendarId → userId → invitee: who may get the team's invitations of a calendar (SPEC 12.52–12.54). */
export type TeamAudience = Map<string, Map<string, Attendee>>;

/**
 * [fork] SPEC 12.54: the team's invitees of one event – everyone of the given calendars' audience except the holder
 * (by account and by address), one invitation per mailbox, sorted so the fingerprint does not depend on the order.
 */
export function teamInvitees(place: PlaceEvent, calendarIds: string[], audience: TeamAudience): Attendee[] {
  const own = new Set(place.event.attendees.map((a) => a.address));
  const byAddress = new Map<string, Attendee>();
  for (const calendarId of calendarIds) {
    for (const [userId, attendee] of audience.get(calendarId) ?? []) {
      if (userId !== place.userId && !own.has(attendee.address)) byAddress.set(attendee.address, attendee);
    }
  }
  return [...byAddress.values()].sort((a, b) => plainCompare(a.address, b.address));
}

/** [fork] SPEC 12.54: one event per entry for everybody – the holder first, then the team. */
export function withTeam(place: PlaceEvent, team: Attendee[]): PlaceEvent {
  if (team.length === 0) return place;
  return { ...place, event: { ...place.event, attendees: [...place.event.attendees, ...team] } };
}

/** Covers what Outlook shows; the invitee's own name is left out so renaming them does not re-send the invitation. */
export function fingerprint(event: DesiredEvent): string {
  const canonical = JSON.stringify([
    event.subject,
    event.start.dateTime,
    event.end.dateTime,
    event.isAllDay,
    event.showAs,
    event.attendees.map((a) => a.address),
    event.details.time,
    event.details.partners,
  ]);
  return createHash("sha256").update(canonical).digest("hex");
}

/** Local start of a duty (the server runs in TZ=Europe/Vienna). */
export function dutyStartsAt(date: string, startTime: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = startTime.split(":").map(Number);
  return new Date(y, m - 1, d, hh, mm);
}
