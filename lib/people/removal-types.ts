// [fork] SPEC 12.50: what keeps an account from being deleted. Database-free so client components can import it.

export const ACCOUNT_IN_USE = "accountInUse";
export const SHARE_IN_ROTATION = "shareInRotation";

export interface RemovalBlockers {
  /** Rotations the person is a Teilnehmer of ("erst austragen und neu generieren"). */
  rotations: { id: string; name: string; calendarId: string; calendarName: string }[];
  /** Calendars the person owns ("erst übertragen"). */
  calendars: { id: string; name: string }[];
}

export function hasRemovalBlockers(blockers: RemovalBlockers): boolean {
  return blockers.rotations.length > 0 || blockers.calendars.length > 0;
}

/** "Samstagsdienst (Team), …" for hints and toasts. */
export function rotationList(blockers: RemovalBlockers): string {
  return blockers.rotations.map((r) => `${r.name} (${r.calendarName})`).join(", ");
}

export function calendarList(blockers: RemovalBlockers): string {
  return blockers.calendars.map((c) => c.name).join(", ");
}
