// [fork] better-auth's admin plugin only checks the actor's plugin permissions, which
// lib/auth/access-control.ts grants to admin and superadmin alike. This plugin applies the
// rules from lib/auth/admin.ts to the plugin's own endpoints as well, so /api/auth/admin/*
// over HTTP cannot do more than the fork's /api/admin/** routes. Before-hooks run for
// HTTP requests and auth.api.* calls alike; the fork routes already pass the same checks.
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getAuthoritativeSessionFromCtx } from "better-auth/api";
import type { User } from "@/lib/auth";
import { canBanUser, canChangeUserRole, canCreateUser, canDeleteUser, canResetPassword } from "@/lib/auth/admin";

type TargetRule = (actor: User, target: User) => boolean;

/** Endpoints acting on one target user, with the lib/auth/admin.ts rule that decides them. */
const TARGET_RULES: Record<string, TargetRule> = {
  "/admin/set-role": canChangeUserRole,
  "/admin/ban-user": canBanUser,
  "/admin/unban-user": canBanUser,
  "/admin/set-user-password": canResetPassword,
  "/admin/remove-user": canDeleteUser,
};

/** Plugin endpoints the fork has no feature for; refused for every role. */
const REFUSED = new Set([
  "/admin/impersonate-user",
  "/admin/list-user-sessions",
  "/admin/get-user",
  "/admin/update-user",
  "/admin/revoke-user-session",
  "/admin/revoke-user-sessions",
]);

const CREATE_USER = "/admin/create-user";

function forbidden(): never {
  throw new APIError("FORBIDDEN", { message: "Insufficient permissions" });
}

function requestedRoles(body: Record<string, unknown> | undefined): string[] {
  const data = body?.data as Record<string, unknown> | undefined;
  const role = body?.role ?? data?.role;
  if (role === undefined) return [];
  return (Array.isArray(role) ? role : [role]).map(String);
}

export const adminGuardPlugin = () =>
  ({
    id: "admin-guard",
    hooks: {
      before: [
        {
          matcher: (context) =>
            REFUSED.has(context.path ?? "") || context.path === CREATE_USER || (context.path ?? "") in TARGET_RULES,
          handler: createAuthMiddleware(async (ctx) => {
            if (REFUSED.has(ctx.path)) forbidden();

            const session = await getAuthoritativeSessionFromCtx(ctx);
            // Without a session the plugin route itself refuses, except a trusted server-side
            // auth.api.createUser call without headers, which no request can reach.
            if (!session) return;
            const actor = (await ctx.context.internalAdapter.findUserById(session.user.id)) as User | null;
            if (!actor) forbidden();

            const body = ctx.body as Record<string, unknown> | undefined;
            if (ctx.path === CREATE_USER) {
              const roles = requestedRoles(body);
              const allowed = roles.length === 0 ? canCreateUser(actor) : roles.every((role) => canCreateUser(actor, role));
              if (!allowed) forbidden();
              return;
            }

            const userId = body?.userId;
            // Leave a missing or unknown target to the plugin route (400 / 404)
            if (userId === undefined || userId === null) return;
            const target = (await ctx.context.internalAdapter.findUserById(String(userId))) as User | null;
            if (!target) return;
            if (!TARGET_RULES[ctx.path](actor, target)) forbidden();
          }),
        },
      ],
    },
  }) satisfies BetterAuthPlugin;
