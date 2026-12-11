import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  user as userTable,
  account as accountTable,
  session as sessionTable,
  calendarShares as calendarSharesTable,
  userCalendarSubscriptions as userCalendarSubscriptionsTable,
} from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { verifyPassword } from "better-auth/crypto";
import { rateLimit } from "@/lib/rate-limiter";
import { logUserAction, type AccountDeletedMetadata } from "@/lib/audit-log";
import { accountRemovalBlockers, releaseAuthoredRows } from "@/lib/people/removal"; // [fork] SPEC 12.50
import { ACCOUNT_IN_USE, hasRemovalBlockers } from "@/lib/people/removal-types"; // [fork] SPEC 12.50

/**
 * Delete user account endpoint
 *
 * DELETE /api/auth/delete-account
 * Body: { password?: string } (required if user has password-based login)
 *
 * [fork] SPEC 12.50: 409 { error: "accountInUse", rotations, calendars } while the user is a rotation
 * Teilnehmer or owns calendars. Otherwise Plätze and shares the user set up for others go to the calendar
 * owner, then the user's own shares, subscriptions, sessions, accounts and the user row are deleted in one
 * transaction (swap history, Dienstfrei and vacations cascade with the user row).
 */
export async function DELETE(req: NextRequest) {
  try {
    // Get current session
    const session = await auth.api.getSession({
      headers: req.headers,
    });

    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Rate limiting check
    const rateLimitResponse = rateLimit(req, session.user.id, "account-delete");
    if (rateLimitResponse) return rateLimitResponse;

    const userId = session.user.id;

    // [fork] SPEC 12.50: never while the person is a Teilnehmer or owns calendars
    const blockers = accountRemovalBlockers(userId);
    if (hasRemovalBlockers(blockers)) {
      return NextResponse.json({ error: ACCOUNT_IN_USE, ...blockers }, { status: 409 });
    }

    // Check if user has password-based login
    const credentialAccounts = await db.query.account.findMany({
      where: (accounts, { eq, and }) =>
        and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")),
    });

    // If user has password, require password confirmation
    if (credentialAccounts.length > 0) {
      const body = await req.json();
      const { password } = body;

      if (!password) {
        return NextResponse.json(
          { error: "Password confirmation required" },
          { status: 400 }
        );
      }

      const account = credentialAccounts[0];

      // Verify password using Better Auth's password verification
      const isPasswordValid = await verifyPassword({
        password: password,
        hash: account.password!,
      });

      if (!isPasswordValid) {
        return NextResponse.json(
          { error: "Incorrect password" },
          { status: 401 }
        );
      }
    }

    // [fork] SPEC 12.50: Plätze and shares this account set up for others go to the calendar owners
    const released = db.transaction((tx) => releaseAuthoredRows(tx, userId));

    // Log account deletion event BEFORE deleting the user (audit_logs.user_id references it)
    await logUserAction<AccountDeletedMetadata>({
      action: "auth.account.deleted",
      userId: userId,
      resourceType: "user",
      resourceId: userId,
      metadata: {
        signupsReassigned: released.signups,
        sharesReassigned: released.shares,
        linksReassigned: released.links,
      },
      request: req,
    });

    // Owned calendars cannot exist past the check above
    db.transaction((tx) => {
      tx.delete(calendarSharesTable).where(eq(calendarSharesTable.userId, userId)).run();
      tx.delete(userCalendarSubscriptionsTable).where(eq(userCalendarSubscriptionsTable.userId, userId)).run();
      tx.delete(sessionTable).where(eq(sessionTable.userId, userId)).run();
      tx.delete(accountTable).where(eq(accountTable.userId, userId)).run();
      tx.delete(userTable).where(eq(userTable.id, userId)).run();
    });

    return NextResponse.json({
      success: true,
      message: "Account deleted successfully",
    });
  } catch (error) {
    console.error("Error deleting account:", error);
    return NextResponse.json(
      { error: "Failed to delete account" },
      { status: 500 }
    );
  }
}
