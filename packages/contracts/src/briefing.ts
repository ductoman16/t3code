import * as Schema from "effect/Schema";
import { ThreadId, TrimmedNonEmptyString, IsoDateTime } from "./baseSchemas.ts";

export const BriefingAskId = TrimmedNonEmptyString.pipe(Schema.brand("BriefingAskId"));
export type BriefingAskId = typeof BriefingAskId.Type;

export const BriefingContent = Schema.Struct({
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
export const BriefingAsk = Schema.Struct({
  ...BriefingContent.fields,
  id: BriefingAskId,
  threadId: ThreadId,
  createdAt: IsoDateTime,
  status: Schema.Literals(["open", "answered", "withdrawn"]),
  read: Schema.Boolean,
  answer: Schema.optional(Schema.String),
  answeredAt: Schema.optional(IsoDateTime),
  deliveredAt: Schema.optional(IsoDateTime),
});
export type BriefingAsk = typeof BriefingAsk.Type;
export const BriefingSnapshotAsk = Schema.Struct({
  ...BriefingAsk.fields,
  threadTitle: Schema.String,
});
export type BriefingSnapshotAsk = typeof BriefingSnapshotAsk.Type;
export const BriefingSnapshot = Schema.Struct({ asks: Schema.Array(BriefingSnapshotAsk) });
export type BriefingSnapshot = typeof BriefingSnapshot.Type;
export const BriefingAnswerAskInput = Schema.Struct({
  id: BriefingAskId,
  answer: TrimmedNonEmptyString,
});
export type BriefingAnswerAskInput = typeof BriefingAnswerAskInput.Type;
export const BriefingReadInput = Schema.Struct({ id: BriefingAskId });
export class BriefingError extends Schema.TaggedError<BriefingError>()("BriefingError", {
  reason: Schema.Literals(["refused", "storage"]),
  message: Schema.String,
  askId: Schema.optional(BriefingAskId),
  cause: Schema.optional(Schema.Defect()),
}) {}
