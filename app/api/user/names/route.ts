// [fork] SPEC 12.49: the signed-in user's names (read-only for them)
import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/sessions";
import { splitName } from "@/lib/people/names";
import { namesOf } from "@/lib/people/service";

export async function GET(request: NextRequest) {
  const user = await getSessionUser(request.headers);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const names = namesOf(user.id) ?? { ...splitName(user.name), nickname: null };
  return NextResponse.json(names);
}
