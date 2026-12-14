// [fork] Read-only overview of the Outlook sync state for support (run inside the container):
//   docker exec -i bettershift node - < scripts/outlook-status.cjs
// or, without the repo on the host, paste the file into `docker exec -i bettershift node -`.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- piped into `node -`, which runs CommonJS
const Database = require("better-sqlite3");

const file = (process.env.DATABASE_URL || "file:./data/sqlite.db").replace(/^file:/, "");
const db = new Database(file, { readonly: true, fileMustExist: true });

console.log("Future events by state, kind and id type:");
console.table(
  db
    .prepare(
      `select state,
              case when event_key like '%team:%' then 'team' else 'own' end as kind,
              case when event_id is null then 'none' when event_id like 'dry-%' then 'dry-run' else 'graph' end as id_type,
              count(*) as n,
              sum(last_error is not null) as failing,
              sum(next_attempt_at is not null) as waiting
         from outlook_events
        where starts_at > unixepoch()
        group by 1, 2, 3
        order by 1, 2, 3`
    )
    .all()
);

console.log("Active future events (synced = last successful Graph call, local time):");
console.table(
  db
    .prepare(
      `select event_key, date(starts_at, 'unixepoch', 'localtime') as day,
              datetime(synced_at, 'unixepoch', 'localtime') as synced, substr(event_id, 1, 12) as id_start
         from outlook_events
        where state = 'active' and starts_at > unixepoch()
        order by starts_at`
    )
    .all()
);

console.log("Latest errors:");
console.table(
  db
    .prepare(
      `select event_key, date(starts_at, 'unixepoch', 'localtime') as day, attempts, substr(last_error, 1, 80) as error
         from outlook_events
        where last_error is not null
        order by starts_at
        limit 20`
    )
    .all()
);
