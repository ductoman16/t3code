import { AuthSessionId } from "@t3tools/contracts/baseSchemas";
import { InboxError, InboxRegisterDeviceInput } from "@t3tools/contracts/inbox";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import { JWT } from "google-auth-library";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { SessionStore, isSessionCredentialInvalidError } from "../auth/SessionStore.ts";
import { Scheduler } from "../scheduling/Scheduler.ts";
import { readInboxAccount, type InboxAccount } from "./InboxAccount.ts";
import { InboxService } from "./InboxService.ts";

export class InboxPush extends Context.Service<
  InboxPush,
  {
    readonly registerDevice: (
      sessionId: AuthSessionId,
      device: InboxRegisterDeviceInput,
    ) => Effect.Effect<void, InboxError>;
  }
>()("t3/inbox/InboxPush") {}

const deviceKey = "inbox-fcm-device";
const Device = Schema.fromJsonString(
  Schema.Struct({ ...InboxRegisterDeviceInput.fields, sessionId: AuthSessionId }),
);
const encodeDevice = Schema.encodeEffect(Device);
const decodeDevice = Schema.decodeEffect(Device);
const isHttpFailure = Schema.is(
  Schema.Struct({ response: Schema.Struct({ status: Schema.Number }) }),
);

// A project or endpoint error can also be a 404. Only FCM's token error is terminal.
const isUnregistered = Schema.is(
  Schema.Struct({
    response: Schema.Struct({
      status: Schema.Literal(404),
      data: Schema.Struct({
        error: Schema.Struct({
          details: Schema.Array(Schema.Struct({ errorCode: Schema.optionalKey(Schema.String) })),
        }),
      }),
    }),
  }),
);

const actions = {
  device: "Open the updated app to register the phone’s inbox key and check its pairing.",
  authorize: "Check the Firebase sender key and access to Google authentication.",
  send: "Check FCM access, sender permissions and the registered device token.",
};
class PushFailure extends Schema.TaggedError<PushFailure>()("InboxPushFailure", {
  unregistered: Schema.Boolean,
  stage: Schema.Literals(["device", "authorize", "send"]),
  status: Schema.NullOr(Schema.Number),
}) {}

// Never retain a Google error. It can include the full request and credentials.
const failure = (stage: keyof typeof actions) => (cause: unknown) =>
  new PushFailure({
    stage,
    unregistered:
      stage === "send" &&
      isUnregistered(cause) &&
      cause.response.data.error.details.some((detail) => detail.errorCode === "UNREGISTERED"),
    status: isHttpFailure(cause) ? cause.response.status : null,
  });
const report = (error: PushFailure) =>
  Effect.logWarning("Inbox push failed. " + actions[error.stage], {
    stage: error.stage,
    status: error.status,
  });

const activeDevice = Effect.gen(function* () {
  const secrets = yield* ServerSecretStore;
  const stored = yield* secrets.get(deviceKey);
  if (Option.isNone(stored)) return Option.none<InboxRegisterDeviceInput>();
  const device = yield* decodeDevice(new TextDecoder().decode(stored.value));
  const sessions = yield* SessionStore;
  return yield* sessions.verifyActive(device.sessionId).pipe(
    Effect.as(Option.some(device)),
    Effect.catchIf(isSessionCredentialInvalidError, () =>
      Effect.succeed(Option.none<InboxRegisterDeviceInput>()),
    ),
  );
}).pipe(Effect.mapError(failure("device")));

// Registration can rotate while the network request is in flight.
const forgetToken = Effect.fnUntraced(function* (token: string) {
  const current = yield* activeDevice;
  if (Option.isSome(current) && current.value.token === token) {
    const secrets = yield* ServerSecretStore;
    yield* secrets.remove(deviceKey).pipe(Effect.mapError(failure("device")));
  }
});

// FCM gets a random request ID and a sealed title. Bind the title to its tap destination.
async function sealTitle(titleKey: string, id: string, title: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(atob(titleKey), (c) => c.charCodeAt(0)),
    "AES-GCM",
    false,
    ["encrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoder = new TextEncoder();
  const text = Array.from(title).slice(0, 512).join("");
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(id) },
    key,
    encoder.encode(text),
  );
  return btoa(String.fromCharCode(...iv, ...new Uint8Array(encrypted)));
}

interface PushRequest {
  readonly title: string;
  readonly notification_id: string | null;
  readonly revision: number;
}
interface InboxMessage {
  readonly t3_kind: "inbox";
  readonly request_id: string;
  readonly sealed_title: string;
  readonly notification_id?: string;
  readonly revision?: string;
}
interface InboxClear {
  readonly t3_kind: "inbox";
  readonly notification_id: string;
  readonly cleared: "true";
}
async function message(
  id: string,
  row: PushRequest | "clear",
  titleKey: string,
): Promise<InboxMessage | InboxClear> {
  if (row === "clear") return { t3_kind: "inbox", notification_id: id, cleared: "true" };
  return {
    t3_kind: "inbox",
    request_id: id,
    sealed_title: await sealTitle(titleKey, id, row.title),
    ...(row.notification_id
      ? { notification_id: row.notification_id, revision: String(row.revision) }
      : {}),
  };
}

const request = (project: string, token: string, data: InboxMessage | InboxClear) => ({
  url: `https://fcm.googleapis.com/v1/projects/${project}/messages:send`,
  method: "POST" as const,
  timeout: 10000,
  retry: false,
  data: {
    message: {
      token,
      data,
      android: {
        priority: "cleared" in data ? "NORMAL" : "HIGH",
        restricted_package_name: "com.t3tools.t3code.dev",
      },
    },
  },
});

interface FirebaseClient {
  getAccessToken(): Promise<unknown>;
  request(options: ReturnType<typeof request> & { signal: AbortSignal }): Promise<unknown>;
}

// Record a possible delivery before the network call, even if the response gets lost.
const claim = Effect.fnUntraced(function* ({
  id,
  clear,
  at,
  retry,
}: {
  id: string;
  clear: number;
  at: string;
  retry: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  if (clear) {
    const [claimed] = yield* sql`UPDATE inbox_notifications SET retry_after=${retry}
      WHERE notification_id=${id} AND retry_after <= ${at} RETURNING notification_id`;
    return claimed ? ("clear" as const) : undefined;
  }
  const [alert] = yield* sql<PushRequest>`UPDATE inbox_requests SET push_after=${retry}
      WHERE request_id=${id} AND status='open' AND read=0 AND push_after <= ${at}
      RETURNING notification_id,revision,json_extract(content_json, '$.title') AS title`;
  if (alert) {
    yield* sql`INSERT OR IGNORE INTO inbox_notifications(notification_id)
        VALUES (${alert.notification_id ?? id})`;
  }
  return alert;
});

const deliver = Effect.fn("InboxPush.deliver")(function* (
  client: FirebaseClient,
  project: string,
  deviceLock: Semaphore.Semaphore,
) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* DateTime.now;
  const at = DateTime.formatIso(now);
  const retry = DateTime.formatIso(DateTime.add(now, { minutes: 1 }));
  // A read or replaced request still has an open row under the same notification ID.
  const due = yield* sql<{ id: string; clear: number }>`
    SELECT request_id AS id, 0 AS clear, push_after AS due FROM inbox_requests
    WHERE status='open' AND read=0 AND push_after <= ${at}
    UNION ALL
    SELECT notification_id AS id, 1 AS clear, retry_after AS due FROM inbox_notifications n
    WHERE retry_after <= ${at} AND NOT EXISTS (
      SELECT 1 FROM inbox_requests r
      WHERE r.status='open' AND COALESCE(r.notification_id,r.request_id)=n.notification_id
    ) ORDER BY due`.pipe(NodeSqliteClient.readOnly);
  for (const { id, clear } of due) {
    const device = yield* activeDevice;
    if (Option.isNone(device)) return;
    const row = yield* claim({ id, clear, at, retry });
    if (!row) continue;
    const { token, titleKey } = device.value;
    yield* Effect.tryPromise({
      try: () => client.getAccessToken(),
      catch: failure("authorize"),
    }).pipe(
      Effect.timeout("10 seconds"),
      Effect.catchTags({ TimeoutError: (e) => Effect.fail(failure("authorize")(e)) }),
      Effect.andThen(
        Effect.tryPromise({
          try: async (signal) => {
            const data = await message(id, row, titleKey);
            return client.request({ ...request(project, token, data), signal });
          },
          catch: failure("send"),
        }),
      ),
      Effect.matchEffect({
        onSuccess: () =>
          (row === "clear"
            ? sql`DELETE FROM inbox_notifications WHERE notification_id=${id}`
            : sql`UPDATE inbox_requests SET push_after=NULL WHERE request_id=${id}`
          ).pipe(Effect.asVoid),
        onFailure: (error) =>
          error.unregistered
            ? report(error).pipe(Effect.andThen(forgetToken(token).pipe(deviceLock.withPermits(1))))
            : report(error),
      }),
    );
  }
});

export const layerWithClient = (createClient: (account: InboxAccount) => FirebaseClient) =>
  Layer.effect(
    InboxPush,
    Effect.gen(function* () {
      yield* InboxService; // The inbox owns the migrations.
      const secrets = yield* ServerSecretStore;
      const deviceLock = yield* Semaphore.make(1);
      const account = yield* readInboxAccount(secrets);
      if (Option.isSome(account)) {
        const scheduler = yield* Scheduler;
        yield* scheduler.register(
          "inbox-push",
          deliver(createClient(account.value), account.value.project_id, deviceLock).pipe(
            Effect.catchTags({ InboxPushFailure: report }),
          ),
        );
      }
      const registerDevice = Effect.fn("InboxPush.registerDevice")(function* (
        sessionId: AuthSessionId,
        device: InboxRegisterDeviceInput,
      ) {
        if (Option.isNone(account))
          return yield* new InboxError({
            reason: "refused",
            message: "Inbox push is not configured on this server.",
          });
        yield* encodeDevice({ sessionId, ...device }).pipe(
          Effect.flatMap((encoded) => secrets.set(deviceKey, new TextEncoder().encode(encoded))),
          deviceLock.withPermits(1),
          Effect.mapError(failure("device")),
          Effect.tapError(report),
          Effect.mapError(
            (cause) =>
              new InboxError({
                cause,
                reason: "storage",
                message:
                  "Could not save the phone token. Check the server's inbox secret store permissions.",
              }),
          ),
        );
      });
      return InboxPush.of({ registerDevice });
    }),
  );

export const layer = layerWithClient(
  (account) =>
    new JWT({
      email: account.client_email,
      key: account.private_key,
      scopes: ["https://www.googleapis.com/auth/firebase.messaging"],
    }),
);
