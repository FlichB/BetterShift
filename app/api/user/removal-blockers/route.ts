// [fork] SPEC 12.50: what keeps the signed-in user's account from being deleted (profile danger zone)
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/sessions";
import { accountRemovalBlockers } from "@/lib/people/removal";

export async function GET(request: NextRequest) {
  const user = await getSessionUser(request.headers);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return NextResponse.json(accountRemovalBlockers(user.id));
}
