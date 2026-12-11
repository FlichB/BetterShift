// [fork] SPEC 12.51: mails of "Automatisch fortschreiben" to the calendar owner.
import { isOutlookConfigured } from "@/lib/outlook/config";
import type { AutoExtendErrorCode } from "@/lib/rotation/auto-extend-types";
import { rotationAutoOutbox } from "@/lib/rotation/schema";
import type { Tx } from "@/lib/rotation/service";

export type AutoExtendMail =
  | { kind: "auto_extend_failed"; errorCode: AutoExtendErrorCode }
  | { kind: "auto_extend_holidays_missing"; year: number };

/** Queues a mail inside the caller's transaction; false (nothing queued) without mail setup, like enqueueVacation. */
export function enqueueAutoExtendMail(tx: Tx, rotationId: string, mail: AutoExtendMail, now: Date): boolean {
  if (!isOutlookConfigured()) return false;
  tx.insert(rotationAutoOutbox)
    .values({
      rotationId,
      kind: mail.kind,
      errorCode: mail.kind === "auto_extend_failed" ? mail.errorCode : null,
      year: mail.kind === "auto_extend_holidays_missing" ? mail.year : null,
      createdAt: now,
    })
    .run();
  return true;
}
