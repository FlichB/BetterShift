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
  showAs: "free" | "busy" | "oof"; // [fork] oof = Dienstfrei, Urlaub
  reminder: boolean; // [fork] SPEC 12.52/12.53: false only for team events; not part of the fingerprint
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
    return { subject: duty.title, start: at(duty.date, "00:00"), end: at(addDays(duty.date, 1), "00:00"), isAllDay: true, showAs: "busy", reminder: true, attendees: [], details };
  }
  // Spec 12.3: an end at or before the start means the entry runs past midnight.
  const endDate = duty.endTime <= duty.startTime ? addDays(duty.date, 1) : duty.date;
  return { subject: duty.title, start: at(duty.date, duty.startTime), end: at(endDate, duty.endTime), isAllDay: false, showAs: "busy", reminder: true, attendees: [], details };
}

/** Spec 12.32: one all-day, free event per Platz with only its holder invited; a Schließeintrag stays one event. */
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
      reminder: true,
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

/** One all-day out-of-office event per Dienstfrei with only the holder invited. */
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
      showAs: "oof",
      reminder: true,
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

/** One out-of-office event over the whole vacation (all-day, or timed on one day for an absence with a time of day), only the person invited. */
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
      showAs: "oof",
      reminder: true,
      attendees: [{ address, name: v.holder.name }],
      // details.time is labelled "Dienstzeit" in the body; an absence is no duty, so the time stays in start/end only.
      details: { time: null, partners: [] },
    },
  };
}

/** [fork] SPEC 12.52: key of the team's event of a vacation, beside the person's own `vacation:<id>`. */
export const vacationTeamKey = (id: string): string => `vacation-team:${id}`;

/**
 * [fork] SPEC 12.52: the team's event of an approved vacation or timed absence – same span and "begun" rule as the
 * person's own event, but free, without reminder, titled "{Nickname} frei" and with the colleagues invited.
 * Attendees are sorted so the fingerprint does not depend on the order they were collected in.
 */
export function desiredVacationTeamEvent(v: VacationForSync, attendees: Attendee[], title: string): PlaceEvent {
  const copy = teamCopy(desiredVacationEvent(v), vacationTeamKey(v.id), attendees);
  return { ...copy, event: { ...copy.event, subject: title } };
}

// [fork] SPEC 12.53: keys of the team's copies, beside the holder's own events.
export const dutyTeamKey = (shiftId: string, userId: string): string => `duty-team:${shiftId}:${userId}`;
export const dayOffTeamKey = (id: string, userId: string): string => `dayoff-team:${id}:${userId}`;
export const closedTeamKey = (shiftId: string): string => `closed-team:${shiftId}`;
const TEAM_KEY = /^(duty|dayoff|closed|vacation)-team:/;
export const isTeamKey = (key: string): boolean => TEAM_KEY.test(key);

/** The team copy's key for a holder event's key (Platz `s:u`, Schließeintrag `s`, Dienstfrei `dayoff:d:u`). */
export function teamKeyOf(ownKey: string): string {
  if (ownKey.startsWith("dayoff:")) return `dayoff-team:${ownKey.slice("dayoff:".length)}`;
  return ownKey.includes(":") ? `duty-team:${ownKey}` : `closed-team:${ownKey}`;
}

/** [fork] SPEC 12.52/12.53: the team's copy of an office@ event – same span and "begun" rule, free, no reminder. */
export function teamCopy(place: PlaceEvent, key: string, attendees: Attendee[]): PlaceEvent {
  return {
    ...place,
    key,
    event: { ...place.event, showAs: "free", reminder: false, attendees: [...attendees].sort((a, b) => plainCompare(a.address, b.address)) },
  };
}

/** calendarId → userId → invitee: who may get team events of a calendar (SPEC 12.52/12.53). */
export type TeamAudience = Map<string, Map<string, Attendee>>;

/**
 * [fork] SPEC 12.53: the team's copies of the duties (one per holder), Schließtage and Dienstfreie of rotations whose
 * calendar is in `calendarOf` (rotationId → calendarId); the holder of an entry is never invited to its copy.
 */
export function buildRotationTeamEvents(duties: DutyForSync[], dayOffs: PlaceEvent[], calendarOf: Map<string, string>, audience: TeamAudience): PlaceEvent[] {
  const others = (rotationId: string | null, holderId: string | null): Attendee[] => {
    const calendarId = rotationId ? calendarOf.get(rotationId) : undefined;
    const people = calendarId ? audience.get(calendarId) : undefined;
    if (!people) return [];
    const byAddress = new Map<string, Attendee>(); // one invitation per mailbox
    for (const [userId, attendee] of people) if (userId !== holderId) byAddress.set(attendee.address, attendee);
    return [...byAddress.values()];
  };
  const result: PlaceEvent[] = [];
  for (const duty of duties) {
    if (duty.kind === "closed") {
      const attendees = others(duty.rotationId, null);
      if (attendees.length > 0) result.push(teamCopy(desiredEvents(duty)[0], closedTeamKey(duty.shiftId), attendees));
      continue;
    }
    const seen = new Set<string>();
    for (const holder of duty.holders) {
      if (seen.has(holder.userId)) continue;
      seen.add(holder.userId);
      const attendees = others(duty.rotationId, holder.userId);
      if (attendees.length > 0) result.push(teamCopy(holderEvent(duty, holder, ""), dutyTeamKey(duty.shiftId, holder.userId), attendees));
    }
  }
  for (const own of dayOffs) {
    const attendees = others(own.rotationId, own.userId);
    if (attendees.length > 0) result.push(teamCopy(own, teamKeyOf(own.key), attendees));
  }
  return result;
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
