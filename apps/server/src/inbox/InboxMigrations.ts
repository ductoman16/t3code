import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

// This fork never adds to the server's migration list: its ids would collide with a later
// upstream migration. Inbox keeps its own ledger, ids from 1, and `inbox_` tables.
const INBOX_MIGRATIONS_TABLE = "inbox_migrations";

const migration0001 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE inbox_requests (
 request_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('open','answered','withdrawn')),
 content_json TEXT NOT NULL, created_at TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0,
 answer TEXT, answered_at TEXT, delivery_id TEXT, delivered_at TEXT,
 CHECK ((status='answered') = (answer IS NOT NULL AND answered_at IS NOT NULL)),
 CHECK (delivery_id IS NULL OR status='answered'),
 CHECK (delivered_at IS NULL OR delivery_id IS NOT NULL)
 )`;
  yield* sql`CREATE UNIQUE INDEX inbox_open ON inbox_requests(thread_id,content_json) WHERE status='open'`;
  yield* sql`CREATE INDEX inbox_pending ON inbox_requests(thread_id) WHERE status='answered' AND delivered_at IS NULL`;
});
const run = Migrator.make({});

export const runInboxMigrations = run({
  loader: Migrator.fromRecord({ "1_InboxRequests": migration0001 }),
  table: INBOX_MIGRATIONS_TABLE,
});
