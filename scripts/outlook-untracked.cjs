// [fork] Read-only: office@ events office@ organizes that BetterShift does not track, from today on (default 18 months).
// Shows how each was made so the cleanup can tell old BetterShift events from manual ones. Only SELECTs and GETs.
//   docker exec -i bettershift node - < scripts/outlook-untracked.cjs
// eslint-disable-next-line @typescript-eslint/no-require-imports -- piped into `node -`, which runs CommonJS
const Database = require("better-sqlite3");

const env = (name) => (process.env[name] || "").trim();
const GRAPH = "https://graph.microsoft.com/v1.0";
const MARKER = "String {6c1f5d1e-2b0a-4c0e-9a57-3e9b1f0b5e21} Name BetterShift";
const text = (html) =>
  (html || "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

async function main() {
  const months = Number(env("MONTHS") || 18);
  const from = new Date();
  const file = (process.env.DATABASE_URL || "file:./data/sqlite.db").replace(/^file:/, "");
  const db = new Database(file, { readonly: true, fileMustExist: true });
  const tracked = new Set(db.prepare("select event_id from outlook_events where event_id is not null").all().map((r) => r.event_id));

  const tokenResponse = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(env("OUTLOOK_TENANT_ID"))}/oauth2/v2.0/token`, {
    method: "POST",
    body: new URLSearchParams({
      client_id: env("OUTLOOK_CLIENT_ID"),
      client_secret: env("OUTLOOK_CLIENT_SECRET"),
      scope: "https://graph.microsoft.com/.default",
      grant_type: "client_credentials",
    }),
  });
  if (!tokenResponse.ok) return console.log("Token request failed:", tokenResponse.status);
  const { access_token: token } = await tokenResponse.json();
  const mailbox = `${GRAPH}/users/${encodeURIComponent(env("OUTLOOK_ORGANIZER"))}`;
  const select = "id,subject,start,isAllDay,isCancelled,isOrganizer,transactionId,createdDateTime,attendees,body,showAs,categories";
  const expand = encodeURIComponent(`singleValueExtendedProperties($filter=id eq '${MARKER}')`);

  const events = [];
  for (let m = 0; m < months; m += 12) {
    const start = new Date(from);
    start.setMonth(start.getMonth() + m);
    const end = new Date(from);
    end.setMonth(end.getMonth() + Math.min(m + 12, months));
    let next = `${mailbox}/calendarView?startDateTime=${encodeURIComponent(start.toISOString())}&endDateTime=${encodeURIComponent(end.toISOString())}&$select=${select}&$expand=${expand}&$top=100`;
    while (next) {
      const response = await fetch(next, { headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="W. Europe Standard Time"' } });
      const data = await response.json();
      if (!response.ok) return console.log("calendarView failed:", response.status, JSON.stringify(data.error || {}).slice(0, 200));
      events.push(...(data.value || []));
      next = data["@odata.nextLink"];
    }
  }
  const seen = new Set();
  const untracked = events.filter((e) => {
    if (seen.has(e.id)) return false;
    seen.add(e.id);
    return e.isOrganizer && !e.isCancelled && !tracked.has(e.id) && (e.singleValueExtendedProperties || []).length === 0;
  });

  console.log(`\n${events.length} office@ events read, ${untracked.length} organized by office@ and unknown to BetterShift.`);
  const byCreated = new Map();
  for (const e of untracked) {
    const day = (e.createdDateTime || "").slice(0, 10);
    byCreated.set(day, (byCreated.get(day) || 0) + 1);
  }
  console.log("\nCreated on (count):");
  console.table([...byCreated].sort().map(([day, n]) => ({ day, n })));
  console.log("\nEvents:");
  console.table(
    untracked.map((e) => ({
      subject: e.subject,
      start: ((e.start && e.start.dateTime) || "").slice(0, 10),
      allDay: e.isAllDay,
      showAs: e.showAs,
      tx: e.transactionId ? "yes" : "",
      attendees: (e.attendees || []).length,
      created: (e.createdDateTime || "").slice(0, 16),
    }))
  );
  // One body per creation day is enough to see the template and any link it carries.
  console.log("\nBody of the first event per creation day:");
  const shown = new Set();
  for (const e of untracked) {
    const day = (e.createdDateTime || "").slice(0, 10);
    if (shown.has(day)) continue;
    shown.add(day);
    const links = [...new Set(((e.body && e.body.content) || "").match(/https?:\/\/[^"'<>\s]+/g) || [])];
    console.log(`\n[${day}] ${e.subject}\n  text:  ${text(e.body && e.body.content).slice(0, 300)}\n  links: ${links.join(" ") || "-"}`);
  }
}

main().catch((error) => console.error(error));
