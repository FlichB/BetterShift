"use client";

// [fork] SPEC 12.55: Outlook area of the admin panel with "office@ abgleichen".
import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { format } from "date-fns";
import { CalendarSync } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { Pill } from "@/components/form-kit";
import { FullscreenLoader } from "@/components/fullscreen-loader";
import { AdminPageHeader, AdminTableCard, AdminTableHead } from "@/components/admin/admin-kit";
import {
  OutlookCleanupError,
  useOutlookCleanupPreview,
  useOutlookCleanupStatus,
  useStartOutlookCleanup,
} from "@/hooks/useOutlookCleanup";
import { parseLocalDate } from "@/lib/date-utils";
import { getDateLocale } from "@/lib/locales";

const TEMPLATE = "110px minmax(0,1fr) 110px";

export default function AdminOutlookPage() {
  const t = useTranslations();
  const dateLocale = getDateLocale(useLocale());
  const status = useOutlookCleanupStatus();
  const preview = useOutlookCleanupPreview();
  const start = useStartOutlookCleanup();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const errorText = (error: unknown): string => {
    const code = error instanceof OutlookCleanupError ? (error.status === 429 && error.code !== "outlookThrottled" ? "rateLimited" : error.code) : "generic";
    const texts: Record<string, string> = {
      rateLimited: t("admin.outlook.cleanup.errors.rateLimited"),
      outlookAuth: t("admin.outlook.cleanup.errors.outlookAuth"),
      outlookThrottled: t("admin.outlook.cleanup.errors.outlookThrottled"),
      cleanupRunning: t("admin.outlook.cleanup.errors.cleanupRunning"),
      nothingToCancel: t("admin.outlook.cleanup.errors.nothingToCancel"),
      outlookNotConfigured: t("admin.outlook.notConfigured"),
    };
    return texts[code] ?? t("admin.outlook.cleanup.errors.generic");
  };

  if (status.isLoading) return <FullscreenLoader />;

  const notConfigured = status.error?.code === "outlookNotConfigured";
  const progress = status.data?.progress ?? null;
  const running = Boolean(progress && !progress.finishedAt);
  const found = preview.data?.events ?? [];
  const attendees = found.reduce((sum, e) => sum + e.attendees, 0);

  const scan = () => preview.mutate(undefined, { onError: (error) => toast.error(errorText(error)) });
  const confirm = () => {
    setConfirmOpen(false);
    start.mutate(
      found.map((e) => e.id),
      {
        onSuccess: () => {
          toast.success(t("admin.outlook.cleanup.started"));
          preview.reset();
        },
        onError: (error) => toast.error(errorText(error)),
      }
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <AdminPageHeader title={t("admin.outlook.title")} subtitle={t("admin.outlook.description")} />

      {notConfigured ? (
        <div className="rounded-[11px] border border-line bg-surface-card px-4 py-6 text-[13.5px] text-fg-secondary">
          {t("admin.outlook.notConfigured")}
        </div>
      ) : status.isError || !status.data ? (
        <p className="text-[13px] text-danger">{t("admin.outlook.loadFailed")}</p>
      ) : (
        <section className="flex flex-col gap-3 rounded-[12px] border border-line bg-surface-card px-4 py-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="flex items-center gap-2 text-[15px] font-semibold text-fg-strong">
                {t("admin.outlook.cleanup.title")}
                {status.data.dryRun && <Pill tone="warning">{t("admin.outlook.dryRun")}</Pill>}
              </h2>
              <p className="mt-1 max-w-[720px] text-[13px] text-fg-secondary">{t("admin.outlook.cleanup.description")}</p>
              {status.data.dryRun && <p className="mt-1 max-w-[720px] text-[12.5px] text-fg-tertiary">{t("admin.outlook.dryRunHint")}</p>}
            </div>
            <Button variant="outline" onClick={scan} disabled={preview.isPending || running || start.isPending} className="gap-2">
              <CalendarSync className="size-4" />
              {preview.isPending ? t("admin.outlook.cleanup.scanning") : t("admin.outlook.cleanup.scan")}
            </Button>
          </div>

          {progress && (
            <p className="text-[13px] text-fg-secondary" aria-live="polite">
              {running
                ? t("admin.outlook.cleanup.running", { done: progress.total - progress.pending, total: progress.total, pending: progress.pending })
                : t("admin.outlook.cleanup.finished", {
                    date: format(new Date(progress.finishedAt!), "Pp", { locale: dateLocale }),
                    cancelled: progress.cancelled,
                    skipped: progress.skipped,
                    failed: progress.failed,
                  })}
            </p>
          )}

          {preview.data && (
            <div className="flex flex-col gap-3">
              <p className="text-[13.5px] font-semibold text-fg-strong">
                {found.length === 0
                  ? t("admin.outlook.cleanup.none", { scanned: preview.data.scanned })
                  : t("admin.outlook.cleanup.found", { count: found.length, scanned: preview.data.scanned })}
              </p>
              {preview.data.pendingSyncCancels > 0 && (
                <p className="text-[12.5px] text-fg-secondary">{t("admin.outlook.cleanup.pendingSync", { count: preview.data.pendingSyncCancels })}</p>
              )}
              {found.length > 0 && (
                <>
                  <AdminTableCard>
                    <AdminTableHead
                      template={TEMPLATE}
                      columns={[t("admin.outlook.cleanup.date"), t("admin.outlook.cleanup.subject"), t("admin.outlook.cleanup.attendees")]}
                    />
                    <ul className="max-h-[420px] divide-y divide-line overflow-y-auto">
                      {found.map((e) => (
                        <li key={e.id} className="grid gap-1 px-4 py-2 text-[13px] lg:gap-3.5" style={{ gridTemplateColumns: TEMPLATE }}>
                          <span className="font-mono text-fg-secondary">{format(parseLocalDate(e.date), "P", { locale: dateLocale })}</span>
                          <span className="truncate text-fg-strong">{e.subject}</span>
                          <span className="text-fg-secondary">{e.attendees > 0 ? e.attendees : t("admin.outlook.cleanup.noAttendees")}</span>
                        </li>
                      ))}
                    </ul>
                  </AdminTableCard>
                  <div>
                    <Button variant="destructive" onClick={() => setConfirmOpen(true)} disabled={running || start.isPending}>
                      {t("admin.outlook.cleanup.cancelAll", { count: found.length })}
                    </Button>
                  </div>
                </>
              )}
            </div>
          )}
        </section>
      )}

      <ConfirmationDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t("admin.outlook.cleanup.confirmTitle")}
        description={t("admin.outlook.cleanup.confirmDescription", { count: found.length, attendees })}
        confirmText={t("admin.outlook.cleanup.confirm")}
        confirmVariant="destructive"
        onConfirm={confirm}
      />
    </div>
  );
}
