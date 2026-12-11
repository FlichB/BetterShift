// [fork] Typed audit metadata for rotation events. Passed as the generic of
// logUserAction<T>() so lib/audit-log.ts's union stays untouched.
export interface RotationAuditBase {
  rotationName: string;
  calendarId: string;
  calendarName: string;
}

// [fork] SPEC 12.48: who joined or left, so membership changes can be traced.
export type RotationCreatedMetadata = RotationAuditBase & { memberCount: number; perShift: number; memberIds: string[] };
export type RotationUpdatedMetadata = RotationAuditBase & {
  memberCount: number;
  startDate: string;
  addedMemberIds: string[];
  removedMemberIds: string[];
};
export type RotationDeletedMetadata = RotationAuditBase & { deletedDuties: number };
export type RotationGeneratedMetadata = RotationAuditBase & {
  from: string;
  to: string;
  created: number;
  updated: number;
  deleted: number;
};
export type RotationLockRemovedMetadata = RotationAuditBase & { shiftId: string; userId: string };
export type RotationYearDeltaSetMetadata = RotationAuditBase & { year: number; userId: string; delta: number | null };

// [fork] SPEC 12.51: an automatic extension (action "rotation.auto_extended"), same fields as a manual generation.
export type RotationAutoExtendedMetadata = RotationGeneratedMetadata;
