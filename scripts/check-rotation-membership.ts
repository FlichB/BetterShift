/**
 * SPEC 12.48: lists existing data that the admin-only rule leaves untouched, so an admin can
 * review it: Teilnehmer who neither own the rotation's calendar nor have a share in it, and
 * calendars with a rotation or the Urlaub switch on whose owner is neither admin nor superadmin.
 * Read-only — run it against a copy of the database (the Docker image has no tsx).
 *
 * Usage (from the repo root):
 *   DATABASE_URL=file:data/prod-copy.db npx tsx scripts/check-rotation-membership.ts
 */
import { checkRotationMembership } from "@/lib/rotation/membership-check";

const { membersWithoutShare, calendarsWithoutAdminOwner } = checkRotationMembership();

console.log("Teilnehmer ohne Besitz oder Freigabe im Kalender der Rotation:");
if (membersWithoutShare.length === 0) console.log("  keine");
for (const m of membersWithoutShare) {
  console.log(`  ${m.userName.padEnd(28)} ${m.rotationName} · ${m.calendarName}  (${m.userId})`);
}

console.log("\nRotationen und Urlaubsschalter in Kalendern ohne Admin als Owner:");
if (calendarsWithoutAdminOwner.length === 0) console.log("  keine");
for (const c of calendarsWithoutAdminOwner) {
  const parts = [
    c.rotationNames.length > 0 ? `Rotationen: ${c.rotationNames.join(", ")}` : "",
    c.vacationSwitchOn ? "Urlaubsschalter an" : "",
  ].filter(Boolean);
  console.log(`  ${c.calendarName} (Owner: ${c.ownerName ?? "ohne Owner"})  ${parts.join("; ")}  (${c.calendarId})`);
}
