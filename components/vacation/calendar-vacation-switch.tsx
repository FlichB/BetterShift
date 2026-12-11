"use client";

// [fork] SPEC 12.45: the Urlaub switch in the calendar's general settings; saves at once.
// SPEC 12.52: below it, "Urlaub in Outlook ans Team schicken".
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { useCalendarVacationSetting, useSetCalendarVacation, useSetCalendarVacationTeamOutlook } from "@/hooks/useVacations";

export function CalendarVacationSwitch({ calendarId }: { calendarId: string }) {
  const t = useTranslations();
  const setting = useCalendarVacationSetting(calendarId);
  const update = useSetCalendarVacation(calendarId);
  const updateTeam = useSetCalendarVacationTeamOutlook(calendarId); // [fork] SPEC 12.52
  if (!setting.data) return null;
  const { enabled, hasRotation, canToggle, teamOutlook } = setting.data;
  const noEffect = !enabled && !hasRotation; // the team switch does nothing in a calendar without Urlaub
  const failed = () => toast.error(t("vacation.calendarSetting.failed"));
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <label htmlFor="calendar-vacation" className="text-sm font-medium text-fg-strong">
            {t("vacation.calendarSetting.title")}
          </label>
          <p className="text-xs text-fg-tertiary">
            {hasRotation ? t("vacation.calendarSetting.withRotation") : t("vacation.calendarSetting.hint")}
          </p>
          {/* [fork] SPEC 12.48 */}
          {!canToggle && <p className="text-xs text-fg-tertiary">{t("vacation.calendarSetting.adminOnly")}</p>}
        </div>
        <Switch
          id="calendar-vacation"
          checked={enabled}
          disabled={!canToggle || update.isPending}
          onCheckedChange={(checked) => update.mutate(checked, { onError: failed })}
        />
      </div>
      {/* [fork] SPEC 12.52 */}
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <label htmlFor="calendar-vacation-team-outlook" className="text-sm font-medium text-fg-strong">
            {t("vacation.calendarSetting.teamTitle")}
          </label>
          <p className="text-xs text-fg-tertiary">{t("vacation.calendarSetting.teamHint")}</p>
          {noEffect && <p className="text-xs text-fg-tertiary">{t("vacation.calendarSetting.teamNeedsVacation")}</p>}
        </div>
        <Switch
          id="calendar-vacation-team-outlook"
          checked={teamOutlook}
          disabled={!canToggle || updateTeam.isPending || (noEffect && !teamOutlook)}
          onCheckedChange={(checked) => updateTeam.mutate(checked, { onError: failed })}
        />
      </div>
    </div>
  );
}
