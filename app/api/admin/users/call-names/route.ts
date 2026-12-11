// [fork] SPEC 12.49: other users with the same call name, for the hint in the admin user forms.
import { NextRequest, NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth/admin";
import { getValidatedAdminUser, isErrorResponse } from "@/lib/auth/admin-helpers";
import { sameCallName } from "@/lib/people/admin";

export async function GET(request: NextRequest) {
  try {
    const currentUser = await getValidatedAdminUser(request);
    if (isErrorResponse(currentUser)) return currentUser;
    if (!isAdmin(currentUser)) return NextResponse.json({ error: "Admin access required" }, { status: 403 });

    const { searchParams } = request.nextUrl;
    return NextResponse.json({ users: sameCallName(searchParams.get("name") ?? "", searchParams.get("exclude")) });
  } catch (error) {
    console.error("Failed to look up call names:", error);
    return NextResponse.json({ error: "Failed to look up call names" }, { status: 500 });
  }
}
