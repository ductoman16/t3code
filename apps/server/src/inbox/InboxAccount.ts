import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { ServerSecretStore } from "../auth/ServerSecretStore.ts";

const Account = Schema.Struct({
  project_id: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]+$/)),
  client_email: Schema.String,
  private_key: Schema.String,
});

export type InboxAccount = typeof Account.Type;
const decode = Schema.decodeEffect(Schema.fromJsonString(Account));

export const readInboxAccount = Effect.fn("InboxPush.readAccount")(
  function* (secrets: ServerSecretStore["Service"]) {
    const bytes = yield* secrets.get("inbox-fcm-account");
    if (Option.isNone(bytes)) return Option.none<InboxAccount>();
    return Option.some(yield* decode(new TextDecoder().decode(bytes.value)));
  },
  Effect.catch(() =>
    Effect.logError("Inbox push disabled. Check the inbox-fcm-account secret and restart T3.").pipe(
      Effect.as(Option.none<InboxAccount>()),
    ),
  ),
);
