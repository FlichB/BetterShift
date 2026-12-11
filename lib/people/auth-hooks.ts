// [fork] SPEC 12.49: small pure helpers for the better-auth hooks in lib/auth.ts.
import { cleanName, splitName, validateNames } from "@/lib/people/names";

const PROFILE_TTL_MS = 10 * 60_000;
const pending = new Map<string, { firstName: string; lastName: string; at: number }>();

function field(body: unknown, key: string): string {
  const value = (body as Record<string, unknown> | null | undefined)?.[key];
  return typeof value === "string" ? cleanName(value) : "";
}

/** Names typed at sign-up; a client that sent only `name` gets it split at the first space. */
export function namesFromSignUp(body: unknown, fallbackName: string | null): { firstName: string; lastName: string } {
  const firstName = field(body, "firstName");
  return firstName ? { firstName, lastName: field(body, "lastName") } : splitName(fallbackName);
}

/** The names of an email sign-up within the 1–50 limits, else null; a nickname is never taken from sign-up. */
export function signUpNames(body: unknown): { firstName: string; lastName: string } | null {
  const check = validateNames({ firstName: field(body, "firstName"), lastName: field(body, "lastName") });
  return check.ok ? { firstName: check.value.firstName, lastName: check.value.lastName } : null;
}

/**
 * Endpoints that create an account from a provider profile. better-auth puts the route
 * template into the hook context ("/callback/:id"); the concrete form is accepted too.
 */
export function isOAuthCallbackPath(path: string | null | undefined): boolean {
  if (!path) return false;
  return path.startsWith("/callback/") || path.startsWith("/oauth2/callback/") || path === "/sign-in/social";
}

/** Called from mapProfileToUser: the provider's given/family name, used once by the user-create hook. */
export function rememberProfileNames(email: string | null | undefined, given: unknown, family: unknown, now = Date.now()): void {
  // mapProfileToUser also runs for every sign-in of an existing account, whose entry is never taken
  for (const [key, entry] of pending) if (now - entry.at > PROFILE_TTL_MS) pending.delete(key);
  const key = email?.trim().toLowerCase();
  const firstName = typeof given === "string" ? cleanName(given) : "";
  if (!key || !firstName) return;
  pending.set(key, { firstName, lastName: typeof family === "string" ? cleanName(family) : "", at: now });
}

export function takeProfileNames(email: string | null | undefined, now = Date.now()): { firstName: string; lastName: string } | null {
  const key = email?.trim().toLowerCase();
  if (!key) return null;
  const entry = pending.get(key);
  pending.delete(key);
  if (!entry || now - entry.at > PROFILE_TTL_MS) return null;
  return { firstName: entry.firstName, lastName: entry.lastName };
}

/** Names change only through the admin routes, never through better-auth's update endpoints. */
export function changesName(data: Record<string, unknown>): boolean {
  return data.name !== undefined;
}
