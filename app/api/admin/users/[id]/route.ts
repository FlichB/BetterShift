import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import {
  user as userTable,
  account as accountTable,
  session as sessionTable,
  calendars as calendarsTable,
  calendarShares as calendarSharesTable,
  userCalendarSubscriptions as userCalendarSubscriptionsTable,
} from "@/lib/db/schema";
import { eq, sql } from "drizzle-orm";
import {
  requireAdmin,
  requireSuperAdmin,
  canEditUser,
  canDeleteUser,
  canChangeUserRole,
} from "@/lib/auth/admin";
import { logAuditEvent, type AdminUserDeleteMetadata } from "@/lib/audit-log";
import { accountRemovalBlockers, releaseAuthoredRows } from "@/lib/people/removal"; // [fork] SPEC 12.50
import { ACCOUNT_IN_USE, hasRemovalBlockers } from "@/lib/people/removal-types"; // [fork] SPEC 12.50
import { rateLimit } from "@/lib/rate-limiter";
import { auth } from "@/lib/auth";
import { changeNamesAsAdmin, changedNameFields, namesBefore } from "@/lib/people/admin"; // [fork] SPEC 12.49
import { validateNames } from "@/lib/people/names"; // [fork] SPEC 12.49
import {
  getValidatedAdminUser,
  getValidatedTargetUser,
  isErrorResponse,
} from "@/lib/auth/admin-helpers";

/**
 * Admin User Detail API
 *
 * GET /api/admin/users/[id]
 * Returns detailed information about a specific user.
 *
 * PATCH /api/admin/users/[id]
 * Updates user information (first name, last name, nickname, email, role).
 * [fork] A body `name` is ignored: user.name is derived from first and last name.
 * - Superadmin: Can update any user (including role)
 * - Admin: Can update regular users only (no role change)
 *
 * DELETE /api/admin/users/[id]
 * Deletes the user. [fork] SPEC 12.50: 409 while they are a rotation Teilnehmer or own calendars;
 * Plätze and shares they set up for others go to the calendar owner first.
 * - Superadmin only
 * - Cannot delete self
 *
 * Permission: Admin or Superadmin (role-based restrictions apply)
 */

interface RouteParams {
  params: Promise<{
    id: string;
  }>;
}

export async function GET(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id: targetUserId } = await params;
    const currentUser = await getValidatedAdminUser(request);
    if (isErrorResponse(currentUser)) return currentUser;

    requireAdmin(currentUser);

    const targetUser = await getValidatedTargetUser(targetUserId);
    if (isErrorResponse(targetUser)) return targetUser;

    // Get owned calendars
    const ownedCalendars = await db
      .select({
        id: calendarsTable.id,
        name: calendarsTable.name,
        color: calendarsTable.color,
        createdAt: calendarsTable.createdAt,
      })
      .from(calendarsTable)
      .where(eq(calendarsTable.ownerId, targetUserId));

    // Get shared calendars (with calendar name and bundle)
    const shareRows = await db.query.calendarShares.findMany({
      where: (shares, { eq: eqOp }) => eqOp(shares.userId, targetUserId),
      columns: { calendarId: true },
      with: {
        calendar: { columns: { name: true } },
        bundle: { columns: { id: true, name: true, seedKey: true } },
      },
    });
    const sharedCalendars = shareRows.map((share) => ({
      id: share.calendarId,
      name: share.calendar.name,
      bundle: share.bundle,
    }));

    const sharesCount = sharedCalendars.length;

    // Get linked accounts
    const accounts = await db
      .select({
        id: accountTable.id,
        providerId: accountTable.providerId,
        createdAt: accountTable.createdAt,
      })
      .from(accountTable)
      .where(eq(accountTable.userId, targetUserId));

    // Get active sessions count
    const [sessionsCount] = await db
      .select({
        count: sql<number>`COUNT(*)`,
      })
      .from(sessionTable)
      .where(eq(sessionTable.userId, targetUserId));

    return NextResponse.json({
      user: {
        id: targetUser.id,
        name: targetUser.name,
        ...namesBefore(targetUser.id), // [fork] SPEC 12.49: firstName, lastName, nickname
        email: targetUser.email,
        emailVerified: targetUser.emailVerified,
        image: targetUser.image,
        role: targetUser.role || "user",
        banned: targetUser.banned || false,
        banReason: targetUser.banReason,
        banExpires: targetUser.banExpires,
        createdAt: targetUser.createdAt,
        updatedAt: targetUser.updatedAt,
      },
      calendars: ownedCalendars,
      sharedCalendars,
      sharesCount: sharesCount,
      accounts,
      sessionsCount: Number(sessionsCount?.count || 0),
      removalBlockers: accountRemovalBlockers(targetUserId), // [fork] SPEC 12.50
    });
  } catch (error) {
    console.error("Failed to fetch user details:", error);
    return NextResponse.json(
      { error: "Failed to fetch user details" },
      { status: 500 }
    );
  }
}

// PATCH: Update user
export async function PATCH(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id: targetUserId } = await params;
    const currentUser = await getValidatedAdminUser(request);
    if (isErrorResponse(currentUser)) return currentUser;

    requireAdmin(currentUser);

    // Rate limiting: admin-user-mutations
    const rateLimitResponse = rateLimit(
      request,
      currentUser.id,
      "admin-user-mutations"
    );
    if (rateLimitResponse) return rateLimitResponse;

    const targetUser = await getValidatedTargetUser(targetUserId);
    if (isErrorResponse(targetUser)) return targetUser;

    if (!(await canEditUser(currentUser, targetUser))) {
      return NextResponse.json(
        { error: "Insufficient permissions to edit this user" },
        { status: 403 }
      );
    }

    const body = await request.json();
    const { email, role } = body; // [fork] a body name is ignored, see changeNamesAsAdmin

    // Track changes for audit log
    const changes: string[] = [];
    const oldValues: Record<string, unknown> = {};
    const newValues: Record<string, unknown> = {};

    // [fork] SPEC 12.49: names are validated before anything is written
    const hasNameInput =
      body.firstName !== undefined || body.lastName !== undefined || body.nickname !== undefined;
    let hasNameChange = false;
    if (hasNameInput) {
      const check = validateNames(body);
      if (!check.ok) {
        return NextResponse.json({ error: "invalidNames", field: check.field }, { status: 400 });
      }
      hasNameChange = changedNameFields(targetUserId, check.value).length > 0;
    }

    // Check what's changing
    const hasEmailChange = email !== undefined && email !== targetUser.email;
    const hasRoleChange =
      role !== undefined && role !== (targetUser.role || "user");

    if (hasRoleChange && !(await canChangeUserRole(currentUser, targetUser))) {
      return NextResponse.json(
        { error: "Insufficient permissions to change user role" },
        { status: 403 }
      );
    }

    // If no changes, return early
    if (!hasNameChange && !hasEmailChange && !hasRoleChange) {
      return NextResponse.json({
        success: true,
        message: "No changes to apply",
      });
    }

    if (hasEmailChange) {
      // Check if email is already taken (before any write)
      const [existingUser] = await db
        .select()
        .from(userTable)
        .where(eq(userTable.email, email))
        .limit(1);

      if (existingUser && existingUser.id !== targetUserId) {
        return NextResponse.json(
          { error: "Email already in use" },
          { status: 400 }
        );
      }
    }

    if (hasNameChange) {
      // [fork] writes user_names and user.name
      const names = changeNamesAsAdmin(targetUserId, body);
      if (names.ok) {
        for (const field of names.changed) {
          changes.push(field);
          oldValues[field] = names.oldValues[field];
          newValues[field] = names.newValues[field];
        }
      }
    }

    if (hasEmailChange) {
      await db
        .update(userTable)
        .set({ email, updatedAt: new Date() })
        .where(eq(userTable.id, targetUserId));

      changes.push("email");
      oldValues.email = targetUser.email;
      newValues.email = email;
    }

    if (hasRoleChange) {
      await db
        .update(userTable)
        .set({
          role: role,
          updatedAt: new Date(),
        })
        .where(eq(userTable.id, targetUserId));

      changes.push("role");
      oldValues.role = targetUser.role || "user";
      newValues.role = role;
    }

    // Audit log
    await logAuditEvent({
      action: "admin.user.update",
      userId: currentUser.id,
      resourceType: "user",
      resourceId: targetUserId,
      metadata: {
        targetUser: targetUser.email,
        changes,
        oldValues,
        newValues,
        updatedBy: currentUser.email,
      },
      request,
      severity: "info",
      isUserVisible: false,
    });

    return NextResponse.json({
      success: true,
      message: "User updated successfully",
      changes,
    });
  } catch (error) {
    console.error("Failed to update user:", error);
    return NextResponse.json(
      { error: "Failed to update user" },
      { status: 500 }
    );
  }
}

// DELETE: Delete user
export async function DELETE(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id: targetUserId } = await params;
    const currentUser = await getValidatedAdminUser(request);
    if (isErrorResponse(currentUser)) return currentUser;

    requireSuperAdmin(currentUser);

    // Rate limiting: admin-user-mutations
    const rateLimitResponse = rateLimit(
      request,
      currentUser.id,
      "admin-user-mutations"
    );
    if (rateLimitResponse) return rateLimitResponse;

    const targetUser = await getValidatedTargetUser(targetUserId);
    if (isErrorResponse(targetUser)) return targetUser;

    if (!(await canDeleteUser(currentUser, targetUser))) {
      return NextResponse.json(
        { error: "Cannot delete this user" },
        { status: 403 }
      );
    }

    // [fork] SPEC 12.50: never while the person is a Teilnehmer or owns calendars
    const blockers = accountRemovalBlockers(targetUserId);
    if (hasRemovalBlockers(blockers)) {
      return NextResponse.json({ error: ACCOUNT_IN_USE, ...blockers }, { status: 409 });
    }

    // [fork] SPEC 12.50: Plätze and shares this account set up for others go to the calendar owners
    const released = db.transaction((tx) => releaseAuthoredRows(tx, targetUserId));

    // Own shares and subscriptions; owned calendars cannot exist past the check above
    await db.delete(calendarSharesTable).where(eq(calendarSharesTable.userId, targetUserId));
    await db
      .delete(userCalendarSubscriptionsTable)
      .where(eq(userCalendarSubscriptionsTable.userId, targetUserId));

    // Audit log BEFORE deleting user
    await logAuditEvent<AdminUserDeleteMetadata>({
      action: "admin.user.delete",
      userId: currentUser.id,
      resourceType: "user",
      resourceId: targetUserId,
      metadata: {
        deletedUser: targetUser.email,
        deletedBy: currentUser.email,
        signupsReassigned: released.signups,
        sharesReassigned: released.shares,
        linksReassigned: released.links,
      },
      request,
      severity: "critical",
      isUserVisible: false,
    });

    await auth.api.removeUser({
      headers: request.headers,
      body: {
        userId: targetUserId,
      },
    });

    return NextResponse.json({
      success: true,
      message: "User deleted successfully",
    });
  } catch (error) {
    console.error("Failed to delete user:", error);
    return NextResponse.json(
      { error: "Failed to delete user" },
      { status: 500 }
    );
  }
}
