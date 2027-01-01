import * as Schema from "effect/Schema";
import { ThreadId, TrimmedNonEmptyString, IsoDateTime } from "./baseSchemas.ts";

export const InboxRequestId = TrimmedNonEmptyString.pipe(Schema.brand("InboxRequestId"));
export type InboxRequestId = typeof InboxRequestId.Type;

export const InboxContent = Schema.Struct({
  title: TrimmedNonEmptyString,
  content: TrimmedNonEmptyString,
  choices: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  recommended: Schema.optional(TrimmedNonEmptyString),
  htmlRender: Schema.optional(
    Schema.Struct({
      attachmentId: TrimmedNonEmptyString,
      title: TrimmedNonEmptyString,
      height: Schema.Int.check(Schema.isBetween({ minimum: 80, maximum: 2000 })),
      heights: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.Int, Schema.Number]))),
    }),
  ),
});
export const InboxRequest = Schema.Struct({
  ...InboxContent.fields,
  id: InboxRequestId,
  threadId: ThreadId,
  createdAt: IsoDateTime,
  status: Schema.Literals(["open", "answered", "withdrawn"]),
  read: Schema.Boolean,
  answer: Schema.optional(Schema.String),
  answeredAt: Schema.optional(IsoDateTime),
  deliveredAt: Schema.optional(IsoDateTime),
});
export type InboxRequest = typeof InboxRequest.Type;
export const InboxSnapshotRequest = Schema.Struct({
  ...InboxRequest.fields,
  /** On edits, the original request whose notification should be updated. */
  notificationId: Schema.optionalKey(InboxRequestId),
  threadTitle: Schema.String,
});
export type InboxSnapshotRequest = typeof InboxSnapshotRequest.Type;
export const InboxSnapshot = Schema.Struct({ requests: Schema.Array(InboxSnapshotRequest) });
export type InboxSnapshot = typeof InboxSnapshot.Type;
export const InboxAnswerInput = Schema.Struct({
  id: InboxRequestId,
  answer: TrimmedNonEmptyString,
});
export type InboxAnswerInput = typeof InboxAnswerInput.Type;
export const InboxRegisterDeviceInput = Schema.Struct({
  titleKey: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/)),
  token: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4096),
    Schema.isPattern(/^[a-zA-Z0-9_:-]+$/),
  ),
});
export type InboxRegisterDeviceInput = typeof InboxRegisterDeviceInput.Type;
export const InboxReadInput = Schema.Struct({ id: InboxRequestId });
export class InboxError extends Schema.TaggedError<InboxError>()("InboxError", {
  reason: Schema.Literals(["refused", "storage"]),
  message: Schema.String,
  requestId: Schema.optional(InboxRequestId),
  cause: Schema.optional(Schema.Defect()),
}) {}
