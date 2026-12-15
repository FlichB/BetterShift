// [fork] Query keys for rotations; kept beside lib/query-keys.ts to avoid touching it.
export const rotationQueryKeys = {
  all: ["rotations"] as const,
  calendars: ["rotations", "calendars"] as const,
  byCalendar: (calendarId: string) => ["rotations", "calendar", calendarId] as const,
  outlook: (rotationId: string) => ["rotations", "outlook", rotationId] as const,
  yearDeltas: (rotationId: string) => ["rotations", "yearDeltas", rotationId] as const,
  autoExtend: (rotationId: string) => ["rotations", "autoExtend", rotationId] as const, // [fork] SPEC 12.51
  experience: (rotationId: string) => ["rotations", "experience", rotationId] as const, // [fork] SPEC 12.57
  dutyExperience: (shiftId: string) => ["rotations", "dutyExperience", shiftId] as const, // [fork] SPEC 12.57
};
