import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser } from "@/lib/auth/sessions";
import { hasCapability } from "@/lib/auth/permissions";
import { or, and, ne, sql } from "drizzle-orm";
import { user as userTable } from "@/lib/db/schema";
import { rateLimit } from "@/lib/rate-limiter";
import { comparePeople } from "@/lib/people/names"; // [fork] SPEC 12.49
import { loadNames, nicknameMatches } from "@/lib/people/service"; // [fork] SPEC 12.49

// `%` and `_` are LIKE wildcards, and without escaping them a query such as
// "%%" passes the length check and turns into a match-all pattern that dumps
// the user directory. Backslash is escaped too because it is the escape
// character declared in the ESCAPE clause below.
function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export async function GET(request: NextRequest) {
  try {
    const currentUser = await getSessionUser(request.headers);

    if (!currentUser) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rateLimitResponse = rateLimit(request, currentUser.id, "user-search");
    if (rateLimitResponse) return rateLimitResponse;

    const { searchParams } = new URL(request.url);
    const query = searchParams.get("q") || "";
    const calendarId = searchParams.get("calendarId");

    if (!calendarId) {
      return NextResponse.json(
        { error: "calendarId is required" },
        { status: 400 }
      );
    }

    // Require a real search term so this endpoint cannot be used as a
    // directory dump of every account's name and email
    if (query.length < 2) {
      return NextResponse.json(
        { error: "Query must be at least 2 characters" },
        { status: 400 }
      );
    }

    // Only calendar admins/owners may search for users to share the calendar with
    const hasPermission = await hasCapability(
      currentUser.id,
      calendarId,
      "manageShares"
    );
    if (!hasPermission) {
      return NextResponse.json(
        { error: "Insufficient permissions" },
        { status: 403 }
      );
    }

    // Search users by name or email (case-insensitive)
    const pattern = `%${escapeLikePattern(query)}%`;
    // [fork] SPEC 12.49: a query builder, not the relational one, because the nickname subquery names user_names columns
    let users = db
      .select({ id: userTable.id, name: userTable.name, email: userTable.email, image: userTable.image })
      .from(userTable)
      .where(
        and(
          or(
            sql`${userTable.name} LIKE ${pattern} ESCAPE '\\'`,
            nicknameMatches(userTable.id, pattern), // [fork] SPEC 12.49
            sql`${userTable.email} LIKE ${pattern} ESCAPE '\\'`
          ),
          ne(userTable.id, currentUser.id) // Exclude current user
        )
      )
      .limit(10)
      .all();

    // Exclude users who already have access to this calendar
    const existingShares = await db.query.calendarShares.findMany({
      where: (shares, { eq }) => eq(shares.calendarId, calendarId),
      columns: {
        userId: true,
      },
    });

    const sharedUserIds = new Set(existingShares.map((s) => s.userId));
    users = users.filter((u) => !sharedUserIds.has(u.id));

    // [fork] SPEC 12.49: nicknames for the result list, sorted by first then last name
    const names = loadNames(users.map((u) => u.id));
    return NextResponse.json(
      users
        .map((u) => ({
          ...u,
          firstName: names.get(u.id)?.firstName ?? null,
          lastName: names.get(u.id)?.lastName ?? null,
          nickname: names.get(u.id)?.nickname ?? null,
        }))
        .sort(comparePeople)
    );
  } catch (error) {
    console.error("Failed to search users:", error);
    return NextResponse.json(
      { error: "Failed to search users" },
      { status: 500 }
    );
  }
}
