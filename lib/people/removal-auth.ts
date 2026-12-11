// lib/people/removal-auth.ts
// [fork] SPEC 12.50: the removal rule inside better-auth's own delete endpoints.
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { eq } from "drizzle-orm";
import { canDeleteUser } from "@/lib/auth/admin";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema";
import { accountRemovalBlockers } from "@/lib/people/removal";
import { ACCOUNT_IN_USE, hasRemovalBlockers } from "@/lib/people/removal-types";

type AdminUser = Parameters<typeof canDeleteUser>[0];

/** Throws 409 while the user takes part in a rotation or owns calendars. */
export function assertAccountRemovable(userId: string): void {
  if (hasRemovalBlockers(accountRemovalBlockers(userId))) {
    throw new APIError("CONFLICT", { message: ACCOUNT_IN_USE });
  }
}

/**
 * /admin/remove-user never calls user.deleteUser.beforeDelete, and databaseHooks.user.delete.before runs
 * only after accounts and sessions are gone, so the check sits in a before hook (HTTP and auth.api.*).
 * better-auth itself lets every admin-plugin role delete; the app reserves deleting for superadmins
 * (canDeleteUser), and that check comes first so a refused caller learns no rotation names.
 */
export const accountRemovalPlugin = () => {
  return {
    id: "account-removal",
    hooks: {
      before: [
        {
          matcher: (context) => context.path === "/admin/remove-user",
          handler: createAuthMiddleware(async (ctx) => {
            const userId = (ctx.body as { userId?: unknown } | undefined)?.userId;
            if (userId == null) return; // better-auth rejects the missing field itself
            const session = await getSessionFromCtx(ctx);
            if (!session) return; // unauthenticated: better-auth answers 401, no 403 that would reveal the id exists
            const target = db.select().from(user).where(eq(user.id, String(userId))).get();
            if (target && !canDeleteUser(session.user as AdminUser, target as AdminUser)) {
              throw new APIError("FORBIDDEN", { message: "Only superadmins can delete users" });
            }
            assertAccountRemovable(String(userId));
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
};
