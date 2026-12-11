"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { Loader2, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmNameDeleteDialog } from "@/components/admin/confirm-name-delete-dialog";
import { PanelDialog } from "@/components/panel-dialog";
import { StatusBanner } from "@/components/status-banner";
import { fetchAdminUserDetails, type AdminUser } from "@/hooks/useAdminUsers";
import { calendarList, hasRemovalBlockers, rotationList } from "@/lib/people/removal-types"; // [fork] SPEC 12.50
import { queryKeys } from "@/lib/query-keys";

interface UserDeleteDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: AdminUser;
  onConfirm: () => Promise<void>;
}

export function UserDeleteDialog({ open, onOpenChange, user, onConfirm }: UserDeleteDialogProps) {
  const t = useTranslations();
  // [fork] SPEC 12.50: the blockers come with the user details (same cache entry as the details sheet)
  const { data: details, isPending } = useQuery({
    queryKey: queryKeys.admin.users.detail(user.id),
    queryFn: () => fetchAdminUserDetails(user.id),
    enabled: open,
    retry: false,
  });
  const blockers = details?.removalBlockers;

  if (open && isPending) {
    return (
      <PanelDialog open onOpenChange={onOpenChange} title={t("admin.deleteUser")} width="sm">
        <p className="flex items-center gap-2 text-[13px] text-fg-secondary">
          <Loader2 className="size-4 animate-spin" aria-hidden="true" />
          {t("common.loading")}
        </p>
      </PanelDialog>
    );
  }

  if (open && blockers && hasRemovalBlockers(blockers)) {
    return (
      <PanelDialog
        open
        onOpenChange={onOpenChange}
        title={t("admin.deleteUser")}
        description={t("admin.removalBlocked", { name: user.name || user.email })}
        width="sm"
        bodyClassName="flex flex-col gap-3"
        footer={
          <Button variant="outline" onClick={() => onOpenChange(false)} className="h-10 flex-1 font-semibold">
            {t("common.close")}
          </Button>
        }
      >
        <StatusBanner tone="warning" icon={TriangleAlert}>
          <ul className="list-disc space-y-1 pl-4">
            {blockers.rotations.length > 0 && (
              <li>{t("admin.removalRotations", { rotations: rotationList(blockers) })}</li>
            )}
            {blockers.calendars.length > 0 && (
              <li>{t("admin.removalCalendars", { calendars: calendarList(blockers) })}</li>
            )}
          </ul>
        </StatusBanner>
        <p className="text-[13px] text-fg-secondary">{t("admin.removalAdvice")}</p>
      </PanelDialog>
    );
  }

  // Without blockers (or if loading them failed: the server still answers 409) the usual confirmation
  return (
    <ConfirmNameDeleteDialog
      open={open}
      onOpenChange={onOpenChange}
      name={user.name}
      idPrefix="delete-user"
      title={t("admin.deleteUser")}
      description={t("admin.deleteUserConfirm", { name: user.name || user.email })}
      warning={t("admin.deleteWarning")}
      understoodLabel={t("admin.deleteUnderstood")}
      confirmationLabel={t("admin.deleteConfirmation", { name: user.name })}
      confirmationHint={t("admin.deleteConfirmationHint")}
      confirmLabel={t("admin.confirmDelete")}
      onConfirm={onConfirm}
    />
  );
}
