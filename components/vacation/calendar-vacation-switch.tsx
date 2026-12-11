"use client";

// [fork] SPEC 12.45: the Urlaub switch in the calendar's general settings; saves at once.
// SPEC 12.52/12.53: below it, "Termine in Outlook ans Team schicken", confirmed with a preview when office@ really sends.
import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { Switch } from "@/components/ui/switch";
import { fetchTeamPreview, useCalendarVacationSetting, useSetCalendarVacation, useSetCalendarVacationTeamOutlook } from "@/hooks/useVacations";
import type { TeamPreview } from "@/lib/vacation/types";

export function CalendarVacationSwitch({ calendarId }: { calendarId: string }) {
  const t = useTranslations();
  const setting = useCalendarVacationSetting(calendarId);
  const update = useSetCalendarVacation(calendarId);
  const updateTeam = useSetCalendarVacationTeamOutlook(calendarId); // [fork] SPEC 12.52
  const [confirm, setConfirm] = useState<TeamPreview | null>(null); // [fork] SPEC 12.53
  const [shown, setShown] = useState<TeamPreview | null>(null); // [fork] SPEC 12.53: keep the texts during the close animation
  const [checking, setChecking] = useState(false);
  if (!setting.data) return null;
  const { enabled, hasRotation, canToggle, teamOutlook, outlookConfigured } = setting.data;
  const noEffect = !enabled && !hasRotation; // the team switch does nothing in a calendar without Urlaub
  const failed = () => toast.error(t("vacation.calendarSetting.failed"));
  const switchTeam = async (checked: boolean) => {
    if (!checked || !outlookConfigured) return updateTeam.mutate(checked, { onError: failed });
    setChecking(true);
    try {
      const preview = await fetchTeamPreview(calendarId);
      if (preview.events > 0) {
        setConfirm(preview);
        setShown(preview); // [fork] SPEC 12.53: keep the texts during the close animation
      }
      else updateTeam.mutate(true, { onError: failed });
    } catch {
      failed();
    } finally {
      setChecking(false);
    }
  };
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
          disabled={!canToggle || updateTeam.isPending || checking || (noEffect && !teamOutlook)}
          onCheckedChange={(checked) => void switchTeam(checked)}
        />
      </div>
      <ConfirmationDialog
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t("vacation.calendarSetting.teamConfirmTitle")}
        description={shown ? t("vacation.calendarSetting.teamConfirm", { events: shown.events, people: shown.people, invitations: shown.invitations }) : undefined} // [fork] SPEC 12.53: keep the texts during the close animation
        confirmText={t("vacation.calendarSetting.teamConfirmAction")}
        onConfirm={() => {
          updateTeam.mutate(true, { onError: failed });
          setConfirm(null);
        }}
      />
    </div>
  );
}
