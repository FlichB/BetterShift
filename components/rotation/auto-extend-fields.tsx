"use client";

// [fork] SPEC 12.51: "Automatisch fortschreiben" section of the rotation form (switch + lead in months).
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Field, ToggleRow, inputClass } from "@/components/form-kit";
import { AUTO_EXTEND_MAX_MONTHS, AUTO_EXTEND_MIN_MONTHS } from "@/lib/rotation/auto-extend-types";

export function AutoExtendFields({
  enabled,
  months,
  hasPlan,
  canEdit,
  onEnabledChange,
  onMonthsChange,
}: {
  enabled: boolean;
  months: number;
  /** A plan end exists; without it the switch can only be turned off. */
  hasPlan: boolean;
  /** Admin of the instance (SPEC 12.51); everyone else sees the section read-only. */
  canEdit: boolean;
  onEnabledChange: (on: boolean) => void;
  onMonthsChange: (months: number) => void;
}) {
  const t = useTranslations();
  return (
    <div className="space-y-3 rounded-[11px] border border-control px-3.5 py-2.5">
      <ToggleRow
        id="rotation-auto-extend"
        title={t("rotation.autoExtend.title")}
        description={hasPlan || enabled ? t("rotation.autoExtend.hint") : t("rotation.autoExtend.needsPlan")}
        checked={enabled}
        onCheckedChange={onEnabledChange}
        disabled={!canEdit || (!hasPlan && !enabled)}
      />
      {!canEdit && <p className="text-xs text-muted-foreground">{t("rotation.autoExtend.adminOnly")}</p>}
      {enabled && (
        <Field label={t("rotation.autoExtend.months")} hint={t("rotation.autoExtend.monthsHint")} htmlFor="rotation-auto-extend-months">
          <Input
            id="rotation-auto-extend-months"
            type="number"
            inputMode="numeric"
            min={AUTO_EXTEND_MIN_MONTHS}
            max={AUTO_EXTEND_MAX_MONTHS}
            value={months}
            onChange={(e) => onMonthsChange(e.target.value === "" ? AUTO_EXTEND_MIN_MONTHS : Number(e.target.value))}
            disabled={!canEdit}
            className={inputClass}
          />
        </Field>
      )}
    </div>
  );
}
