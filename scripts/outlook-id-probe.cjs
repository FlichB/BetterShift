// [fork] Read-only probe: which spelling of a stored event id does Graph accept? Only GET requests.
//   docker exec -i bettershift node - < scripts/outlook-id-probe.cjs
// eslint-disable-next-line @typescript-eslint/no-require-imports -- piped into `node -`, which runs CommonJS
const Database = require("better-sqlite3");

const env = (name) => (process.env[name] || "").trim();
const GRAPH = "https://graph.microsoft.com/v1.0";

async function main() {
  const file = (process.env.DATABASE_URL || "file:./data/sqlite.db").replace(/^file:/, "");
  const db = new Database(file, { readonly: true, fileMustExist: true });
  const rows = db
    .prepare("select event_key, event_id from outlook_events where state = 'active' and event_id is not null and starts_at > unixepoch() order by starts_at limit 3")
    .all();
  if (rows.length === 0) return console.log("No active future events.");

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

  const spellings = {
    encodeURIComponent: (id) => encodeURIComponent(id),
    raw: (id) => id,
    urlSafe: (id) => id.replace(/\//g, "-").replace(/\+/g, "_"),
  };
  // The nightly verify sends exactly the last variant (full $select plus the time zone header).
  const prefer = { Prefer: 'outlook.timezone="W. Europe Standard Time"' };
  const fullSelect = "?$select=subject,start,end,isAllDay,isCancelled,attendees";
  const variants = [
    ["$select=subject", "?$select=subject", {}],
    ["full $select", fullSelect, {}],
    ["$select=subject + Prefer", "?$select=subject", prefer],
    ["full $select + Prefer", fullSelect, prefer],
    ["each field", null, prefer],
  ];
  for (const row of rows) {
    const id = row.event_id;
    console.log(`\n${row.event_key}: length ${id.length}, contains / ${id.includes("/")}, + ${id.includes("+")}, = ${id.includes("=")}, - ${id.includes("-")}, _ ${id.includes("_")}`);
    const probe = async (label, query, headers) => {
      const response = await fetch(`${mailbox}/events/${spellings.encodeURIComponent(id)}${query}`, { headers: { Authorization: `Bearer ${token}`, ...headers } });
      const body = await response.json().catch(() => ({}));
      const detail = response.ok ? `ok` : `${(body.error || {}).code || ""} ${((body.error || {}).message || "").slice(0, 80)}`;
      console.log(`  ${label.padEnd(30)}`, response.status, detail);
    };
    for (const [label, query, headers] of variants) {
      if (query !== null) await probe(label, query, headers);
      else for (const field of ["subject", "start", "end", "isAllDay", "isCancelled", "attendees"]) await probe(`  only ${field} + Prefer`, `?$select=${field}`, headers);
    }
  }
}

main().catch((error) => console.error("Probe failed:", error.message));
