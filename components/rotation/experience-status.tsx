"use client";

// [fork] SPEC 12.57: upcoming duties without an experienced person on the rotation card (Verwaltung only).
import { useLocale, useTranslations } from "next-intl";
import { format } from "date-fns";
import { useRotationExperience } from "@/hooks/useRotations";
import { parseLocalDate } from "@/lib/date-utils";
import { getDateLocale } from "@/lib/locales";
import type { CalendarMember } from "@/lib/types";

export function ExperienceStatusPanel({ rotationId, members }: { rotationId: string; members: CalendarMember[] }) {
  const t = useTranslations();
  const dateLocale = getDateLocale(useLocale());
  const { data } = useRotationExperience(rotationId);
  if (!data?.required) return null;

  const day = (date: string) => format(parseLocalDate(date), "EEE, P", { locale: dateLocale });
  const name = (id: string) => members.find((m) => m.id === id)?.name ?? id;

  return (
    <div className="space-y-1 rounded-[11px] border border-control px-3.5 py-2.5 text-[13px]">
      <p className="font-semibold text-fg-strong">{t("rotation.experience.title")}</p>
      {data.marked === 0 ? (
        <p className="text-warning">{t("rotation.fields.experiencedNone")}</p>
      ) : data.duties.length === 0 ? (
        <p className="text-fg-secondary">{t("rotation.experience.none")}</p>
      ) : (
        data.duties.map((d) => (
          <p key={d.shiftId} className="text-fg-body">
            {t("rotation.experience.duty", { date: day(d.date), names: d.holderIds.map(name).join(", ") || "–" })}
          </p>
        ))
      )}
    </div>
  );
}
