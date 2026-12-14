// [fork] SPEC 12.55: shared guard and error mapping of the "office@ abgleichen" admin routes.
import { NextRequest, NextResponse } from "next/server";
import { canManageSystemSettings } from "@/lib/auth/admin";
import { getValidatedAdminUser, isErrorResponse, type AdminUser } from "@/lib/auth/admin-helpers";
import { getOutlookConfig, type OutlookConfig } from "@/lib/outlook/config";
import { GraphError } from "@/lib/outlook/graph-client";

/** Site admins only; Outlook must be configured (dry-run included). */
export async function requireCleanupAccess(
  request: NextRequest
): Promise<{ error: NextResponse } | { error: null; user: AdminUser; config: OutlookConfig }> {
  const user = await getValidatedAdminUser(request);
  if (isErrorResponse(user)) return { error: user };
  if (!canManageSystemSettings(user)) return { error: NextResponse.json({ error: "forbidden" }, { status: 403 }) };
  const config = getOutlookConfig();
  if (!config) return { error: NextResponse.json({ error: "outlookNotConfigured" }, { status: 400 }) };
  return { error: null, user, config };
}

/** Graph failures of the scan as a response the page can name. */
export function graphErrorResponse(error: unknown): NextResponse {
  if (error instanceof GraphError && error.isAuth) return NextResponse.json({ error: "outlookAuth" }, { status: 502 });
  if (error instanceof GraphError && error.status === 429) return NextResponse.json({ error: "outlookThrottled" }, { status: 503 });
  console.error("[Outlook] office@ cleanup scan failed:", error);
  return NextResponse.json({ error: "outlookError" }, { status: 502 });
}
