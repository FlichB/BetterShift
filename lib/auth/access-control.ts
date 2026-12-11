/**
 * Better Auth Access Control Configuration
 *
 * This file defines custom roles and permissions for Better Auth's Admin Plugin.
 * Required ONLY for Better Auth admin operations (ban, unban, password reset, removeUser).
 *
 * NOTE: This is NOT used for our custom permission checks (canEditUser, canDeleteUser, etc).
 * Those are in lib/auth/admin.ts and work independently.
 *
 * Why we need this:
 * - Better Auth doesn't recognize "admin" and "superadmin" by default
 * - Without this, Better Auth admin APIs (banUser, setUserPassword) throw permission errors
 * - This tells Better Auth: "superadmin" and "admin" are admin roles with full admin permissions
 */

import { createAccessControl } from "better-auth/plugins/access";

/**
 * Access control configuration for Better Auth
 *
 * Lists every Better Auth admin statement; the roles below grant a subset.
 * Fine-grained permission control (e.g., only superadmin can ban) is handled
 * by our custom permission functions in lib/auth/admin.ts
 */
export const ac = createAccessControl({
  user: [
    "create",
    "list",
    "set-role",
    "ban",
    "impersonate",
    "delete",
    "set-password",
  ],
  session: ["list", "delete"],
});

/**
 * Define custom roles with their permissions
 *
 * Strategy:
 * - Give "admin" and "superadmin" the same Better Auth permissions
 * - lib/auth/admin.ts decides what each role may actually do; adminGuardPlugin
 *   (lib/auth/admin-guard-plugin.ts) enforces those rules on /api/auth/admin/* too
 * - [fork] No "impersonate" and no session "list": the fork has no impersonation and no
 *   admin view of other users' sessions, so neither endpoint is open to anyone
 */
const ADMIN_PLUGIN_PERMISSIONS = {
  user: ["create", "list", "set-role", "ban", "delete", "set-password"],
  session: ["delete"],
} as const;

export const roles = {
  superadmin: ac.newRole({
    user: [...ADMIN_PLUGIN_PERMISSIONS.user],
    session: [...ADMIN_PLUGIN_PERMISSIONS.session],
  }),
  admin: ac.newRole({
    user: [...ADMIN_PLUGIN_PERMISSIONS.user],
    session: [...ADMIN_PLUGIN_PERMISSIONS.session],
  }),
};
