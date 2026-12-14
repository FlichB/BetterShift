// [fork] Read-only: one week side by side – BetterShift's outlook_events rows and the office@ events Graph has.
// Only SELECTs and GET requests. Pick the week with FROM (default 2027-01-11):
//   docker exec -i -e FROM=2027-01-11 bettershift node - < scripts/outlook-week.cjs
// eslint-disable-next-line @typescript-eslint/no-require-imports -- piped into `node -`, which runs CommonJS
const Database = require("better-sqlite3");

const env = (name) => (process.env[name] || "").trim();
const GRAPH = "https://graph.microsoft.com/v1.0";
const MARKER = "String {6c1f5d1e-2b0a-4c0e-9a57-3e9b1f0b5e21} Name BetterShift";
const short = (id) => (id ? `…${id.slice(-10)}` : "-");
const local = (seconds) => (seconds ? new Date(seconds * 1000).toLocaleString("de-AT", { timeZone: "Europe/Vienna" }) : "-");

async function main() {
  const from = new Date(`${env("FROM") || "2027-01-11"}T00:00:00`);
  const to = new Date(from.getTime() + 7 * 86_400_000);
  const file = (process.env.DATABASE_URL || "file:./data/sqlite.db").replace(/^file:/, "");
  const db = new Database(file, { readonly: true, fileMustExist: true });

  console.log(`\nWeek ${from.toISOString().slice(0, 10)} – ${to.toISOString().slice(0, 10)}`);
  const rows = db
    .prepare(
      `select event_key, user_id, state, event_id, transaction_id, starts_at, synced_at, attempts, next_attempt_at, last_error
       from outlook_events where starts_at >= ? and starts_at < ? order by starts_at, event_key`
    )
    .all(Math.floor(from.getTime() / 1000) - 86_400, Math.floor(to.getTime() / 1000));
  const names = new Map(db.prepare("select id, name from user").all().map((u) => [u.id, u.name]));
  console.log("\nBetterShift outlook_events:");
  console.table(
    rows.map((r) => ({
      key: r.event_key.replace(/[0-9a-f-]{36}/g, (id) => (names.has(id) ? names.get(id) : id.slice(0, 6))),
      state: r.state,
      event: short(r.event_id),
      tx: r.transaction_id ? "yes" : "",
      day: local(r.starts_at),
      synced: local(r.synced_at),
      attempts: r.attempts,
      waiting: r.next_attempt_at ? local(r.next_attempt_at) : "",
      error: (r.last_error || "").slice(0, 60),
    }))
  );
  const known = new Map(rows.filter((r) => r.event_id).map((r) => [r.event_id, r]));
  const allIds = new Map(db.prepare("select event_id, event_key, state from outlook_events where event_id is not null").all().map((r) => [r.event_id, r]));

  console.log("\nRotations:");
  console.table(db.prepare("select name, outlook_enabled, outlook_horizon_months, outlook_horizon_cadence from rotations").all());
  console.log("\nCleanup runs:");
  console.table(db.prepare("select started_at, finished_at, total from outlook_cleanup_runs order by started_at").all().map((r) => ({ started: local(r.started_at), finished: local(r.finished_at), total: r.total })));
  console.table(
    db
      .prepare("select state, count(*) n, sum(last_error is not null) failing from outlook_cleanup_events group by state")
      .all()
  );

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
  const select = "id,subject,start,isCancelled,isOrganizer,transactionId,createdDateTime,lastModifiedDateTime,attendees,body";
  const expand = encodeURIComponent(`singleValueExtendedProperties($filter=id eq '${MARKER}')`);
  let next = `${mailbox}/calendarView?startDateTime=${encodeURIComponent(from.toISOString())}&endDateTime=${encodeURIComponent(to.toISOString())}&$select=${select}&$expand=${expand}&$top=100`;
  const events = [];
  while (next) {
    const response = await fetch(next, { headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="W. Europe Standard Time"' } });
    const data = await response.json();
    if (!response.ok) return console.log("calendarView failed:", response.status, JSON.stringify(data.error || {}).slice(0, 200));
    events.push(...(data.value || []));
    next = data["@odata.nextLink"];
  }
  const appUrl = env("BETTER_AUTH_URL").replace(/\/+$/, "");
  console.log(`\noffice@ events (${events.length}):`);
  console.table(
    events.map((e) => {
      const row = known.get(e.id) || allIds.get(e.id);
      return {
        subject: e.subject,
        start: (e.start && e.start.dateTime || "").slice(0, 16),
        id: short(e.id),
        cancelled: e.isCancelled,
        organizer: e.isOrganizer,
        marker: (e.singleValueExtendedProperties || []).length > 0,
        tx: e.transactionId ? "yes" : "",
        link: appUrl && ((e.body && e.body.content) || "").includes(`${appUrl}/swaps`),
        attendees: (e.attendees || []).length,
        created: (e.createdDateTime || "").slice(0, 16),
        modified: (e.lastModifiedDateTime || "").slice(0, 16),
        bettershift: row ? `${row.state} ${row.event_key.replace(/[0-9a-f-]{36}/g, (id) => (names.has(id) ? names.get(id) : id.slice(0, 6)))}` : "NOT TRACKED",
      };
    })
  );
}

main().catch((error) => console.error(error));
