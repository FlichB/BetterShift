// [fork] Urlaub: service error with a code the routes map to HTTP statuses.
import type { VacationErrorCode } from "@/lib/vacation/types";

export class VacationServiceError extends Error {
  /** [fork] SPEC 12.56: `details` travel to the client, e.g. who is affected for `sentAffected`. */
  constructor(
    public readonly code: VacationErrorCode,
    public readonly details?: unknown
  ) {
    super(code);
  }
}
