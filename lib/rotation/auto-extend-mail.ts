// [fork] SPEC 12.51: mails of "Automatisch fortschreiben" to the calendar owner; queue and send loop
// as in lib/vacation/enqueue.ts and lib/vacation/dispatch.ts. Texts in DEFAULT_LOCALE (no per-user language).
// Translation keys stay literal (or template-prefix) arguments of t() so scripts/i18n-checks.ts can see them.
// Must not import lib/rotation/auto-extend.ts: that module imports the Outlook worker, which imports this one.
import { and, asc, eq, isNull, lte, or } from "drizzle-orm";
import { logSystemEvent } from "@/lib/audit-log";
import { db } from "@/lib/db";
import { calendars, user } from "@/lib/db/schema";
import { handleSendFailure, type DispatchResult } from "@/lib/notify/dispatch";
import { escapeHtml } from "@/lib/notify/render";
import { getMailTranslator, type MailTranslator } from "@/lib/notify/translator";
import { isOutlookConfigured, type OutlookConfig } from "@/lib/outlook/config";
import type { GraphClient } from "@/lib/outlook/graph-client";
import type { RotationAutoExtendMailFailedMetadata } from "@/lib/rotation/audit";
import type { AutoExtendErrorCode } from "@/lib/rotation/auto-extend-types";
import { rotationAutoExtend, rotationAutoOutbox, rotations } from "@/lib/rotation/schema";
import type { Tx } from "@/lib/rotation/service";

const MAILS_PER_RUN = 20;

export type AutoExtendMail =
  | { kind: "auto_extend_failed"; errorCode: AutoExtendErrorCode }
  | { kind: "auto_extend_holidays_missing"; year: number };

export type AutoExtendMailContext = AutoExtendMail & { rotationName: string; calendarName: string; appUrl: string };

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

const link = (href: string, text: string, style: string) => `<a href="${escapeHtml(href)}" style="${style}">${escapeHtml(text)}</a>`;

export function renderAutoExtendMail(ctx: AutoExtendMailContext, t: MailTranslator): { subject: string; html: string } {
  const rotation = ctx.rotationName;
  const calendar = ctx.calendarName;
  let subject: string;
  let lines: string[];
  if (ctx.kind === "auto_extend_failed") {
    subject = t("notifications.mail.subject.autoExtendFailed", { rotation });
    lines = [
      t("notifications.mail.lead.autoExtendFailed", { rotation, calendar }),
      t(`rotation.autoExtend.errors.${ctx.errorCode}`),
      t("notifications.mail.autoExtendFailedHint"),
    ];
  } else {
    // A string, so the year is not formatted as a number ("2.027").
    const year = String(ctx.year);
    subject = t("notifications.mail.subject.autoExtendHolidaysMissing", { rotation, year });
    lines = [
      t("notifications.mail.lead.autoExtendHolidaysMissing", { rotation, calendar, year }),
      t("notifications.mail.autoExtendHolidaysHint", { year }),
    ];
  }
  const html = [
    `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.5;color:#1f2937">`,
    `<p style="font-size:16px;font-weight:600;margin:0 0 12px">${escapeHtml(subject)}</p>`,
    ...lines.map((line) => `<p style="margin:0 0 8px">${escapeHtml(line)}</p>`),
    `<p style="margin:20px 0">${link(
      `${ctx.appUrl}/rotations`,
      t("notifications.mail.rotationsButton"),
      "background:#2563eb;color:#ffffff;padding:10px 16px;border-radius:8px;text-decoration:none;display:inline-block"
    )}</p>`,
    `</div>`,
  ].join("");
  return { subject, html };
}

/** The owner of the rotation's calendar, unless there is none, the account is banned or has no address. */
export function autoExtendRecipient(rotationId: string): { id: string; email: string } | null {
  const row = db
    .select({ id: user.id, email: user.email, banned: user.banned })
    .from(rotations)
    .innerJoin(calendars, eq(calendars.id, rotations.calendarId))
    .innerJoin(user, eq(user.id, calendars.ownerId))
    .where(eq(rotations.id, rotationId))
    .get();
  return row && !row.banned && row.email ? { id: row.id, email: row.email } : null;
}

export async function dispatchAutoExtendNotifications(client: GraphClient, config: OutlookConfig, now: Date): Promise<DispatchResult> {
  const result: DispatchResult = { sent: 0, skipped: 0, failed: 0, authError: null };
  const rows = db
    .select()
    .from(rotationAutoOutbox)
    .where(
      and(
        eq(rotationAutoOutbox.status, "pending"),
        or(isNull(rotationAutoOutbox.nextAttemptAt), lte(rotationAutoOutbox.nextAttemptAt, now))
      )
    )
    .orderBy(asc(rotationAutoOutbox.createdAt))
    .limit(MAILS_PER_RUN)
    .all();
  if (rows.length === 0) return result;
  const { t } = await getMailTranslator();

  for (const row of rows) {
    const finish = (status: "sent" | "skipped") => {
      db.update(rotationAutoOutbox)
        .set({ status, sentAt: status === "sent" ? now : null, lastError: null })
        .where(eq(rotationAutoOutbox.id, row.id))
        .run();
      result[status]++;
    };

    try {
      const rotation = db
        .select({ name: rotations.name, calendarName: calendars.name })
        .from(rotations)
        .innerJoin(calendars, eq(calendars.id, rotations.calendarId))
        .where(eq(rotations.id, row.rotationId))
        .get();
      const currentError = db
        .select({ error: rotationAutoExtend.error })
        .from(rotationAutoExtend)
        .where(eq(rotationAutoExtend.rotationId, row.rotationId))
        .get()?.error;
      const mail: AutoExtendMail | null =
        row.kind === "auto_extend_failed"
          ? row.errorCode && row.errorCode === currentError // a failure fixed before sending is no longer news
            ? { kind: row.kind, errorCode: row.errorCode }
            : null
          : row.year !== null
            ? { kind: row.kind, year: row.year }
            : null;
      const recipient = rotation && mail ? autoExtendRecipient(row.rotationId) : null;
      if (!rotation || !mail || !recipient) {
        finish("skipped");
        continue;
      }
      const rendered = renderAutoExtendMail(
        { ...mail, rotationName: rotation.name, calendarName: rotation.calendarName, appUrl: config.appUrl },
        t
      );
      await client.sendMail({ ...rendered, to: [recipient.email], bcc: [] });
      finish("sent");
    } catch (error) {
      const stop = await handleSendFailure(error, row, now, result, {
        markFailed: (attempts, message) =>
          db.update(rotationAutoOutbox).set({ status: "failed", attempts, lastError: message }).where(eq(rotationAutoOutbox.id, row.id)).run(),
        scheduleRetry: (attempts, nextAttemptAt, message) =>
          db.update(rotationAutoOutbox).set({ attempts, nextAttemptAt, lastError: message }).where(eq(rotationAutoOutbox.id, row.id)).run(),
        logFailed: (message) =>
          logSystemEvent<RotationAutoExtendMailFailedMetadata>({
            action: "rotation.auto_extend_notification_failed",
            resourceType: "rotation",
            resourceId: row.rotationId,
            metadata: { kind: row.kind, rotationId: row.rotationId, attempts: row.attempts + 1, message },
          }),
      });
      if (stop) return result;
    }
  }
  return result;
}
