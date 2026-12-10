"use client";

// [fork] SPEC 12.45: the Urlaub switch in the calendar's general settings; saves at once.
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { useCalendarVacationSetting, useSetCalendarVacation } from "@/hooks/useVacations";

export function CalendarVacationSwitch({ calendarId }: { calendarId: string }) {
  const t = useTranslations();
  const setting = useCalendarVacationSetting(calendarId);
  const update = useSetCalendarVacation(calendarId);
  if (!setting.data) return null;
  const { enabled, hasRotation, canToggle } = setting.data;
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="space-y-1">
        <label htmlFor="calendar-vacation" className="text-sm font-medium text-fg-strong">
          {t("vacation.calendarSetting.title")}
        </label>
        <p className="text-xs text-fg-tertiary">
          {hasRotation ? t("vacation.calendarSetting.forced") : t("vacation.calendarSetting.hint")}
        </p>
        {/* [fork] SPEC 12.48 */}
        {!hasRotation && !canToggle && <p className="text-xs text-fg-tertiary">{t("vacation.calendarSetting.adminOnly")}</p>}
      </div>
      <Switch
        id="calendar-vacation"
        checked={enabled}
        disabled={hasRotation || !canToggle || update.isPending}
        onCheckedChange={(checked) => update.mutate(checked, { onError: () => toast.error(t("vacation.calendarSetting.failed")) })}
      />
    </div>
  );
}
