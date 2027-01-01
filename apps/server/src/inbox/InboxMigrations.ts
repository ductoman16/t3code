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
const migration0002 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE inbox_requests ADD COLUMN push_after TEXT`;
  yield* sql`CREATE INDEX inbox_push ON inbox_requests(push_after) WHERE status='open' AND read=0 AND push_after IS NOT NULL`;
});
const migration0003 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE inbox_requests ADD COLUMN notification_id TEXT`;
  yield* sql`ALTER TABLE inbox_requests ADD COLUMN revision INTEGER NOT NULL DEFAULT 0
    CHECK (typeof(revision) = 'integer' AND (
      (notification_id IS NULL AND revision = 0) OR
      (notification_id IS NOT NULL AND revision > 0)
    ))`;
});
const migration0004 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Keep just the IDs of alerts the phone may have received, even after a thread is deleted.
  yield* sql`CREATE TABLE inbox_notifications (
    notification_id TEXT PRIMARY KEY NOT NULL,
    retry_after TEXT NOT NULL DEFAULT ''
  )`;
  yield* sql`CREATE INDEX inbox_open_notification ON inbox_requests(COALESCE(notification_id,request_id))
    WHERE status='open'`;
  // Include earlier revisions whose alert may still be showing at upgrade.
  yield* sql`INSERT INTO inbox_notifications(notification_id)
    SELECT COALESCE(notification_id,request_id) FROM inbox_requests
    WHERE status='open' AND (push_after IS NOT created_at OR notification_id IS NOT NULL)`;
});
const run = Migrator.make({});

export const runInboxMigrations = run({
  loader: Migrator.fromRecord({
    "1_InboxRequests": migration0001,
    "2_InboxPush": migration0002,
    "3_InboxRevisions": migration0003,
    "4_InboxNotifications": migration0004,
  }),
  table: INBOX_MIGRATIONS_TABLE,
});
