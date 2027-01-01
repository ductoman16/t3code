import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { InboxError } from "@t3tools/contracts/inbox";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { JWT } from "google-auth-library";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { SessionStore, isSessionCredentialInvalidError } from "../auth/SessionStore.ts";
import { Scheduler } from "../scheduling/Scheduler.ts";
import { InboxService } from "./InboxService.ts";

const deviceKey = "inbox-fcm-device";
const Device = Schema.Struct({ token: Schema.String, sessionId: AuthSessionId });
const Account = Schema.Struct({
  project_id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]+$/)),
  client_email: Schema.String,
  private_key: Schema.String,
});

const isHttpFailure = Schema.is(
  Schema.Struct({ response: Schema.Struct({ status: Schema.Number }) }),
);
const isInboxError = Schema.is(InboxError);
const encodeDevice = Schema.encodeEffect(Schema.fromJsonString(Device));
const storageError = () =>
  new InboxError({
    reason: "storage",
    message: "Check the server's inbox push credentials and secret store permissions.",
  });
const decode = <S extends Schema.Top>(schema: S, bytes: Uint8Array) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(new TextDecoder().decode(bytes)).pipe(
    Effect.mapError(storageError),
  );

// A personal server has one target. Re-pairing or FCM token rotation replaces it atomically.
export const makeRegistration = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore;
  return (sessionId: AuthSessionId, token: string) =>
    Effect.gen(function* () {
      if (Option.isNone(yield* secrets.get("inbox-fcm-account"))) {
        return yield* new InboxError({
          reason: "refused",
          message: "Inbox push is not configured on this server.",
        });
      }
      const encoded = yield* encodeDevice({ sessionId, token });
      yield* secrets.set(deviceKey, new TextEncoder().encode(encoded));
    }).pipe(Effect.mapError((error) => (isInboxError(error) ? error : storageError())));
});

export const message = (token: string, id: string) => ({
  token,
  data: { t3_kind: "inbox", request_id: id },
  android: { priority: "HIGH", ttl: "300s", restricted_package_name: "com.t3tools.t3code.dev" },
});

const sender = (account: typeof Account.Type) => {
  const client = new JWT({
    email: account.client_email,
    key: account.private_key,
    scopes: ["https://www.googleapis.com/auth/firebase.messaging"],
  });
  return (token: string, id: string) =>
    Effect.tryPromise({
      try: (signal) =>
        client.request({
          url: `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`,
          method: "POST",
          data: { message: message(token, id) },
          signal,
          timeout: 10000,
          retry: false,
        }),
      // A Google error can carry the full request, including credentials.
      catch: (error) => (isHttpFailure(error) ? error.response.status : "network"),
    }).pipe(Effect.timeout("20 seconds"), Effect.asVoid);
};

export const deliver = Effect.fn("InboxPush.deliver")(function* <E, R>(
  send: (id: string) => Effect.Effect<void, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* DateTime.now;
  const at = DateTime.formatIso(now);
  const oldest = DateTime.formatIso(DateTime.subtract(now, { minutes: 5 }));
  const retry = DateTime.formatIso(DateTime.add(now, { minutes: 1 }));
  const due = yield* sql<{ readonly request_id: string }>`SELECT request_id FROM inbox_requests
    WHERE status='open' AND read=0 AND push_after <= ${at} AND created_at >= ${oldest}
    ORDER BY push_after`.pipe(NodeSqliteClient.readOnly);
  for (const { request_id: id } of due) {
    // Recheck after earlier network calls. A crash leaves a retry, never a lost claim.
    const rows = yield* sql`UPDATE inbox_requests SET push_after=${retry}
      WHERE request_id=${id} AND status='open' AND read=0 AND push_after <= ${at} RETURNING request_id`;
    if (!rows.length) continue;
    yield* send(id).pipe(
      Effect.matchEffect({
        onSuccess: () =>
          sql`UPDATE inbox_requests SET push_after=NULL WHERE request_id=${id}`.pipe(Effect.asVoid),
        onFailure: (error) =>
          Effect.logWarning("Inbox push failed. Check the paired phone and Firebase sender.", {
            status: typeof error === "number" ? error : "unavailable",
          }),
      }),
    );
  }
});

export const activeDeviceToken = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore;
  const stored = yield* secrets.get(deviceKey);
  if (Option.isNone(stored)) return Option.none<string>();
  const device = yield* decode(Device, stored.value);
  const sessions = yield* SessionStore;
  return yield* sessions.verifyActive(device.sessionId).pipe(
    Effect.as(Option.some(device.token)),
    Effect.catchIf(isSessionCredentialInvalidError, () => Effect.succeed(Option.none<string>())),
  );
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* InboxService; // Runs the inbox migrations before the first tick.
    const secrets = yield* ServerSecretStore;
    const account = yield* secrets.get("inbox-fcm-account");
    if (Option.isNone(account)) return;
    const send = sender(yield* decode(Account, account.value));
    const scheduler = yield* Scheduler;
    yield* scheduler.register(
      "inbox-push",
      deliver((id) =>
        Effect.gen(function* () {
          const token = yield* activeDeviceToken;
          if (Option.isSome(token)) yield* send(token.value, id);
        }),
      ),
    );
  }),
);
