"use client";

// [fork] SPEC 12.51: last run of "Automatisch fortschreiben" on the rotation card: extended until, error, hints.
import { useLocale, useTranslations } from "next-intl";
import { format } from "date-fns";
import { useRotationAutoExtend } from "@/hooks/useRotations";
import { parseLocalDate } from "@/lib/date-utils";
import { getDateLocale } from "@/lib/locales";
import type { CalendarMember } from "@/lib/types";

export function AutoExtendStatusPanel({ rotationId, members }: { rotationId: string; members: CalendarMember[] }) {
  const t = useTranslations();
  const dateLocale = getDateLocale(useLocale());
  const { data } = useRotationAutoExtend(rotationId);
  if (!data?.enabled) return null;

  const day = (date: string) => format(parseLocalDate(date), "P", { locale: dateLocale });
  const name = (id: string) => members.find((m) => m.id === id)?.name ?? id;
  const { status } = data;
  const hasHints = status.warnings.length > 0 || status.bannedMembers.length > 0;

  return (
    <div className="space-y-1 rounded-[11px] border border-control px-3.5 py-2.5 text-[13px]">
      <p className="font-semibold text-fg-strong">{t("rotation.autoExtend.title")}</p>
      {status.extendedTo && status.extendedOn ? (
        <p className="text-fg-secondary">{t("rotation.autoExtend.extended", { to: day(status.extendedTo), on: day(status.extendedOn) })}</p>
      ) : (
        data.target && <p className="text-fg-secondary">{t("rotation.autoExtend.waiting", { target: day(data.target) })}</p>
      )}
      {status.error && (
        <p className="text-danger">
          {t("rotation.autoExtend.failed", { reason: t(`rotation.autoExtend.errors.${status.error}`) })}
        </p>
      )}
      {status.holidayGapYears.map((year) => (
        <p key={`holiday-${year}`} className="text-fg-body">
          {t("rotation.autoExtend.holidayGap", { year: String(year) })}
        </p>
      ))}
      {hasHints && (
        <div className="space-y-1 pt-1">
          <p className="font-medium text-fg-body">{t("rotation.autoExtend.warnings")}</p>
          {status.bannedMembers.map((b) => (
            <p key={`banned-${b.userId}`} className="text-fg-secondary">
              {b.until
                ? t("rotation.autoExtend.bannedUntil", { name: name(b.userId), date: day(b.until) })
                : t("rotation.autoExtend.banned", { name: name(b.userId) })}
            </p>
          ))}
          {status.warnings.map((w) => (
            <p
              key={`${w.kind}-${w.date}-${w.shiftId ?? ""}-${w.kind === "lockedNonMember" ? w.userId : ""}`}
              className="text-fg-secondary"
            >
              {t(`rotation.generator.warning.${w.kind}`, {
                date: day(w.date),
                user: w.kind === "lockedNonMember" ? name(w.userId) : "",
                count: "userIds" in w ? w.userIds.length : 0,
                filled: w.kind === "understaffed" ? w.filled : 0,
                capacity: w.kind === "understaffed" ? w.capacity : 0,
              })}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
