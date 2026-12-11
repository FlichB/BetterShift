"use client";

// [fork] Outlook-Horizont of one rotation (SPEC 12.47): months ahead and when the limit moves on.
// Saves at once like the Outlook switch; a change that cancels sent invitations asks first.
import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Field, inputClass } from "@/components/form-kit";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { fetchHorizonPreview, useSetOutlookHorizon } from "@/hooks/useRotationOutlook";
import { HORIZON_CADENCES, HORIZON_MAX_MONTHS, type HorizonCadence, type OutlookHorizon } from "@/lib/outlook/horizon";
import { cn } from "@/lib/utils";

const MONTH_OPTIONS = Array.from({ length: HORIZON_MAX_MONTHS }, (_, i) => i + 1);
const UNLIMITED = "unlimited";

export function OutlookHorizonFields({
  rotationId,
  months,
  cadence,
  disabled,
  onError,
}: {
  rotationId: string;
  months: number | null;
  cadence: HorizonCadence;
  disabled: boolean;
  onError: (error: unknown) => void;
}) {
  const t = useTranslations();
  const save = useSetOutlookHorizon(rotationId);
  const [checking, setChecking] = useState(false);
  const [confirm, setConfirm] = useState<{ next: OutlookHorizon; count: number } | null>(null);

  const apply = (next: OutlookHorizon) =>
    save.mutate(next, { onSuccess: () => toast.success(t("rotation.outlook.horizonSaved")), onError });

  const change = async (next: OutlookHorizon) => {
    if (next.months === months && next.cadence === cadence) return;
    setChecking(true);
    try {
      const { cancelCount } = await fetchHorizonPreview(rotationId, next);
      if (cancelCount > 0) setConfirm({ next, count: cancelCount });
      else apply(next);
    } catch (error) {
      onError(error);
    } finally {
      setChecking(false);
    }
  };
  const busy = disabled || checking || save.isPending;

  return (
    <div className="space-y-1.5">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("rotation.outlook.horizon")} htmlFor={`outlook-horizon-${rotationId}`}>
          <Select
            value={months === null ? UNLIMITED : String(months)}
            onValueChange={(v) => void change({ months: v === UNLIMITED ? null : Number(v), cadence })}
            disabled={busy}
          >
            <SelectTrigger id={`outlook-horizon-${rotationId}`} className={cn(inputClass, "w-full")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MONTH_OPTIONS.map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {t("rotation.outlook.horizonMonths", { count: n })}
                </SelectItem>
              ))}
              <SelectItem value={UNLIMITED}>{t("rotation.outlook.horizonUnlimited")}</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label={t("rotation.outlook.cadenceLabel")} htmlFor={`outlook-cadence-${rotationId}`}>
          <Select
            value={cadence}
            onValueChange={(v) => void change({ months, cadence: v as HorizonCadence })}
            disabled={busy || months === null}
          >
            <SelectTrigger id={`outlook-cadence-${rotationId}`} className={cn(inputClass, "w-full")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {HORIZON_CADENCES.map((c) => (
                <SelectItem key={c} value={c}>
                  {t(`rotation.outlook.cadence.${c}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </div>
      <p className="text-[12px] text-fg-tertiary">{t("rotation.outlook.horizonHint")}</p>
      <ConfirmationDialog
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={t("rotation.outlook.shrinkTitle")}
        description={confirm ? t("rotation.outlook.shrinkConfirm", { count: confirm.count }) : undefined}
        confirmText={t("rotation.outlook.shrink")}
        confirmVariant="destructive"
        onConfirm={() => {
          if (confirm) apply(confirm.next);
          setConfirm(null);
        }}
      />
    </div>
  );
}
