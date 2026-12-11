"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { Field, inputClass } from "@/components/form-kit";
import { AdminFormPanel } from "@/components/admin/admin-form-panel";
import { RoleSelect } from "@/components/admin/role-select";
import { useAdminUserActions, useSameCallNameHint, type AdminUser } from "@/hooks/useAdminUsers";
import { NAME_MAX, NICKNAME_MAX, cleanName, splitName, validateNames } from "@/lib/people/names"; // [fork] SPEC 12.49
import { useCanEditUser, useCanChangeUserRole } from "@/hooks/useAdminAccess";

interface UserEditSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: AdminUser;
}

export function UserEditSheet({ open, onOpenChange, user }: UserEditSheetProps) {
  const t = useTranslations();
  const { updateUser, isUpdating } = useAdminUserActions();
  const canEdit = useCanEditUser(user);
  const canChangeRole = useCanChangeUserRole(user);

  // Resets when the parent remounts this component via its key
  // [fork] SPEC 12.49: accounts without a names row start from the split of their name
  const initial = {
    firstName: cleanName(user.firstName ?? splitName(user.name).firstName),
    lastName: cleanName(user.lastName ?? splitName(user.name).lastName),
    nickname: cleanName(user.nickname ?? ""),
  };
  const [firstName, setFirstName] = useState(initial.firstName);
  const [lastName, setLastName] = useState(initial.lastName);
  const [nickname, setNickname] = useState(initial.nickname);
  const [email, setEmail] = useState(user.email);
  const [role, setRole] = useState(user.role || "user");

  const sameCallName = useSameCallNameHint(nickname, firstName, user.id);
  const namesValid = validateNames({ firstName, lastName, nickname }).ok;
  const namesChanged =
    cleanName(firstName) !== initial.firstName ||
    cleanName(lastName) !== initial.lastName ||
    cleanName(nickname) !== initial.nickname;
  const hasChanges = namesChanged || email !== user.email || role !== user.role;

  if (!canEdit) {
    return null;
  }

  const handleSave = async () => {
    const updates: {
      firstName?: string;
      lastName?: string;
      nickname?: string | null;
      email?: string;
      role?: string;
    } = {};

    if (namesChanged) {
      updates.firstName = firstName;
      updates.lastName = lastName;
      updates.nickname = nickname || null;
    }
    if (email !== user.email) updates.email = email;
    if (canChangeRole && role !== user.role) updates.role = role;

    const success = await updateUser(user.id, updates);
    if (success) onOpenChange(false);
  };

  return (
    <AdminFormPanel
      open={open}
      onOpenChange={onOpenChange}
      title={t("admin.editUser")}
      subtitle={user.name || user.email}
      onSave={handleSave}
      isSaving={isUpdating}
      saveDisabled={!hasChanges || (namesChanged && !namesValid)}
      hasUnsavedChanges={hasChanges}
    >
      <Field label={t("common.labels.firstName")} htmlFor="admin-user-first-name">
        <Input
          id="admin-user-first-name"
          value={firstName}
          onChange={(e) => setFirstName(e.target.value)}
          maxLength={NAME_MAX}
          className={inputClass}
        />
      </Field>

      <Field label={t("common.labels.lastName")} htmlFor="admin-user-last-name">
        <Input
          id="admin-user-last-name"
          value={lastName}
          onChange={(e) => setLastName(e.target.value)}
          maxLength={NAME_MAX}
          className={inputClass}
        />
      </Field>

      <Field
        label={t("common.labels.nickname")}
        htmlFor="admin-user-nickname"
        optional
        hint={sameCallName}
      >
        <Input
          id="admin-user-nickname"
          value={nickname}
          onChange={(e) => setNickname(e.target.value)}
          maxLength={NICKNAME_MAX}
          className={inputClass}
        />
      </Field>

      <Field label={t("common.labels.email")} htmlFor="admin-user-email">
        <Input
          id="admin-user-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder={t("admin.emailPlaceholder")}
          className={inputClass}
        />
      </Field>

      {canChangeRole && (
        <Field label={t("admin.role")} htmlFor="admin-user-role" hint={t("admin.roleChangeWarning")}>
          <RoleSelect id="admin-user-role" value={role} onValueChange={setRole} />
        </Field>
      )}
    </AdminFormPanel>
  );
}
