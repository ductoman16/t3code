import {
  BriefingAsk,
  BriefingAskId,
  BriefingContent,
  BriefingError,
  type BriefingAnswerAskInput,
  type BriefingSnapshot,
} from "@t3tools/contracts/briefing";
import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { routineSpan } from "@t3tools/shared/observability";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as HashSet from "effect/HashSet";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { runBriefingMigrations } from "./BriefingMigrations.ts";

export const PostAskInput = Schema.Struct({
  ...BriefingContent.fields,
  replaces: Schema.optional(BriefingAskId),
});
export type BriefingPostAskInput = typeof PostAskInput.Type & { readonly threadId: ThreadId };
type Withdrawal = { threadId: ThreadId; id: BriefingAskId };
export interface InboxAlert {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly createdAt: string;
}
export class BriefingService extends Context.Service<
  BriefingService,
  {
    readonly postAsk: (input: BriefingPostAskInput) => Effect.Effect<BriefingAsk, BriefingError>;
    readonly withdrawAsk: (input: Withdrawal) => Effect.Effect<BriefingAsk, BriefingError>;
    readonly answerAsk: (
      input: BriefingAnswerAskInput,
    ) => Effect.Effect<BriefingAsk, BriefingError>;
    readonly markRead: (id: BriefingAskId) => Effect.Effect<void, BriefingError>;
    readonly list: (
      threadId?: ThreadId,
      includeAnswered?: boolean,
    ) => Effect.Effect<BriefingSnapshot, BriefingError>;
    readonly alerts: Stream.Stream<readonly InboxAlert[], BriefingError>;
    readonly subscribe: (
      includeAnswered?: boolean,
    ) => Stream.Stream<BriefingSnapshot, BriefingError>;
    readonly deleteForThread: (threadId: ThreadId) => Effect.Effect<void, BriefingError>;
  }
>()("t3/briefing/BriefingService") {}

interface AskRow {
  ask_id: string;
  thread_id: string;
  content_json: string;
  status: string;
  seen: number;
  created_at: string;
  answer: string | null;
  answered_at: string | null;
  delivered_at: string | null;
}
const decodeAsk = Schema.decodeUnknownEffect(BriefingAsk);
const isBriefingError = Schema.is(BriefingError);
const decodeContent = Schema.decodeUnknownEffect(Schema.fromJsonString(BriefingContent));
const encodeContent = Schema.encodeEffect(Schema.fromJsonString(BriefingContent));
const storageError = (message: string) => (cause: unknown) =>
  new BriefingError({ reason: "storage", message, cause });
const refuse = (message: string) => new BriefingError({ reason: "refused", message });
const decodeRow = Effect.fnUntraced(
  function* (row: AskRow) {
    return yield* decodeAsk({
      ...(yield* decodeContent(row.content_json)),
      id: row.ask_id,
      threadId: row.thread_id,
      status: row.status,
      createdAt: row.created_at,
      read: row.seen === 1,
      answer: row.answer ?? undefined,
      answeredAt: row.answered_at ?? undefined,
      deliveredAt: row.delivered_at ?? undefined,
    });
  },
  (effect) => effect.pipe(Effect.mapError(storageError("Could not decode an inbox request."))),
);
/** The first line of the message that carries answers back; agents are told to expect it. */
const ANSWERS_MESSAGE_HEADING = "Inbox answers:";

/** One queued message per delivery; ids derive from the delivery so a resend replays. */
function answersMessage(
  rows: ReadonlyArray<{ readonly ask_id: string; readonly title: string; readonly answer: string }>,
) {
  const lines = rows.map((row) => `- [${row.ask_id}] ${row.title} → ${row.answer}`);
  return [ANSWERS_MESSAGE_HEADING, "", ...lines].join("\n");
}

const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const scheduler = yield* Scheduler.Scheduler;
  const warnedDeliveries = yield* Ref.make(HashSet.empty<string>());

  yield* runBriefingMigrations;

  // Notifications re-emit the whole snapshot; slow subscribers need only the newest signal.
  const changes = yield* PubSub.sliding<void>(1);
  const notifyChanged = PubSub.publish(changes, undefined).pipe(Effect.asVoid);

  const postAsk = Effect.fn("BriefingService.postAsk")(function* (input: BriefingPostAskInput) {
    const { threadId, replaces, title, content, recommended, htmlRender } = input;
    const choices = input.choices ? [...new Set(input.choices)] : undefined;
    if (recommended !== undefined && !choices?.includes(recommended))
      return yield* refuse("The recommendation must match a choice.");
    const data = yield* encodeContent({ title, content, choices, recommended, htmlRender }).pipe(
      Effect.mapError(() => refuse("Provide a title, content and nonempty choices.")),
    );
    const shell = yield* threadManagement
      .getThreadShell(threadId)
      .pipe(Effect.mapError(storageError("Could not read the thread.")));
    if (!shell || shell.deletedAt !== null) return yield* refuse("The thread was deleted.");
    const id = BriefingAskId.make(
      `ask:${yield* random.uuidV4().pipe(Effect.mapError(storageError("Could not generate an id.")))}`,
    );
    const created = yield* nowIso;
    // Replacing a request changes its id so a stale view cannot approve revised content.
    const row = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          if (replaces) {
            const removed =
              yield* sql`UPDATE inbox_requests SET status='withdrawn' WHERE ask_id=${replaces} AND thread_id=${threadId} AND status='open' RETURNING ask_id`;
            if (!removed.length)
              return yield* refuse("Only your own open request can be replaced.");
          }
          const [inserted] =
            yield* sql<AskRow>`INSERT INTO inbox_requests (ask_id,thread_id,status,created_at,content_json)
       VALUES(${id},${threadId},'open',${created},${data}) ON CONFLICT DO NOTHING RETURNING *`;
          if (inserted) return inserted;
          const [existing] =
            yield* sql<AskRow>`SELECT * FROM inbox_requests WHERE thread_id=${threadId} AND content_json=${data} AND status='open'`;
          if (!existing) return yield* refuse("The request is no longer open.");
          return existing;
        }),
      )
      .pipe(
        Effect.mapError((e) =>
          isBriefingError(e) ? e : storageError("Could not save the request.")(e),
        ),
      );
    yield* notifyChanged;
    return yield* decodeRow(row);
  });
  const withdrawAsk = Effect.fn("BriefingService.withdrawAsk")(function* (input: Withdrawal) {
    const [row] =
      yield* sql<AskRow>`UPDATE inbox_requests SET status='withdrawn' WHERE ask_id=${input.id} AND thread_id=${input.threadId} AND status='open' RETURNING *`.pipe(
        Effect.mapError(storageError("Could not withdraw the request.")),
      );
    if (!row) return yield* refuse("Only your own open request can be withdrawn.");
    yield* notifyChanged;
    return yield* decodeRow(row);
  });
  const markRead = Effect.fn("BriefingService.markRead")(function* (id: BriefingAskId) {
    const rows =
      yield* sql`UPDATE inbox_requests SET seen=1 WHERE ask_id=${id} AND seen=0 AND status='open' RETURNING ask_id`.pipe(
        Effect.mapError(storageError("Could not mark the request as read.")),
      );
    if (rows.length) yield* notifyChanged;
  });
  const answerAsk = Effect.fn("BriefingService.answerAsk")(function* (
    input: BriefingAnswerAskInput,
  ) {
    const answer = input.answer.trim();
    if (!answer) return yield* refuse("Enter an answer.");
    const at = yield* nowIso;
    const [row] =
      yield* sql<AskRow>`UPDATE inbox_requests SET status='answered',seen=1,answer=${answer},answered_at=${at}
     WHERE ask_id=${input.id} AND status='open' RETURNING *`.pipe(
        Effect.mapError(storageError("Could not save your answer.")),
      );
    if (!row) return yield* refuse("This request is no longer open.");
    yield* notifyChanged;
    return yield* decodeRow(row);
  });
  const list = Effect.fn("BriefingService.list")(function* (
    threadId?: ThreadId,
    includeAnswered = false,
  ) {
    const rows =
      yield* sql<AskRow>`SELECT * FROM inbox_requests WHERE ${includeAnswered ? sql`status IN ('open','answered')` : sql`status='open'`}
       ${threadId ? sql`AND thread_id=${threadId}` : sql``} ORDER BY created_at DESC, ask_id DESC`.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(storageError("Could not list requests.")),
      );
    const asks = yield* Effect.forEach(rows, decodeRow);
    const titles = yield* threadManagement
      .getThreadTitles([...new Set(asks.map((a) => a.threadId))])
      .pipe(Effect.mapError(storageError("Could not read thread titles.")));
    return {
      asks: asks.flatMap((a) => {
        const threadTitle = titles[a.threadId];
        return threadTitle === undefined ? [] : [{ ...a, threadTitle }];
      }),
    };
  });
  const snapshots = <A>(query: Effect.Effect<A, BriefingError>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading to buffer concurrent changes.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(query),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => query)),
        );
      }),
    );

  const deleteForThread = Effect.fn("BriefingService.deleteForThread")(function* (
    threadId: ThreadId,
  ) {
    const removed = yield* sql`
      DELETE FROM inbox_requests WHERE thread_id = ${threadId} RETURNING ask_id
    `.pipe(Effect.mapError(storageError("Could not delete the thread's asks.")));
    if (removed.length > 0) yield* notifyChanged;
  });

  // A claim left unconfirmed by a crash is reused, so the resend carries the same ids.
  const claimDelivery = Effect.fn("BriefingService.claimDelivery")(function* (threadId: ThreadId) {
    const [claimed] = yield* sql<{ readonly delivery_id: string }>`
      SELECT delivery_id FROM inbox_requests
      WHERE thread_id = ${threadId} AND delivery_id IS NOT NULL AND delivered_at IS NULL
      LIMIT 1
    `;
    if (claimed !== undefined) return claimed.delivery_id;
    const deliveryId = yield* random.uuidV4();
    yield* sql`
      UPDATE inbox_requests SET delivery_id = ${deliveryId}
      WHERE thread_id = ${threadId} AND status = 'answered' AND delivery_id IS NULL
    `;
    return deliveryId;
  }, sql.withTransaction);

  const deliverToThread = Effect.fn("BriefingService.deliverToThread")(function* (
    threadId: ThreadId,
  ) {
    const shell = yield* threadManagement.getThreadShell(threadId);
    // Archived threads keep their answers until unarchived; deleted ones are cleaned up.
    if (
      shell === null ||
      shell.deletedAt !== null ||
      shell.archivedAt !== null ||
      shell.activeRunId !== null
    ) {
      return;
    }
    const deliveryId = yield* claimDelivery(threadId);
    const answers = yield* sql<{
      readonly ask_id: string;
      readonly title: string;
      readonly answer: string;
    }>`
      SELECT ask_id, json_extract(content_json, '$.title') AS title, answer FROM inbox_requests
      WHERE delivery_id = ${deliveryId}
      ORDER BY answered_at ASC, ask_id ASC
    `;
    if (answers.length === 0) return;
    const sent = yield* threadManagement
      .sendToThread({
        projectId: shell.projectId,
        commandId: CommandId.make(`briefing:${deliveryId}`),
        threadId,
        messageId: MessageId.make(`briefing-message:${deliveryId}`),
        text: answersMessage(answers),
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "server",
      })
      .pipe(
        Effect.as(true),
        // The claim stays, so every tick retries with the same ids; warn once per delivery.
        Effect.catch((cause) =>
          Ref.modify(warnedDeliveries, (ids) =>
            HashSet.has(ids, deliveryId) ? [false, ids] : [true, HashSet.add(ids, deliveryId)],
          ).pipe(
            Effect.flatMap((first) =>
              first
                ? Effect.logWarning("Could not send briefing answers; retrying", {
                    threadId,
                    deliveryId,
                    cause,
                  })
                : Effect.void,
            ),
            Effect.as(false),
          ),
        ),
      );
    if (!sent) return;
    yield* Ref.update(warnedDeliveries, (ids) => HashSet.remove(ids, deliveryId));
    const deliveredAt = yield* nowIso;
    yield* sql`UPDATE inbox_requests SET delivered_at = ${deliveredAt} WHERE delivery_id = ${deliveryId}`.pipe(
      Effect.mapError(
        storageError("Sent the answers but could not record their delivery; they will be resent."),
      ),
    );
    yield* notifyChanged;
  });

  const deliverAnswers = Effect.fn("BriefingService.deliverAnswers", { attributes: routineSpan })(
    function* () {
      const threads = yield* sql<{ readonly thread_id: string }>`
        SELECT DISTINCT thread_id FROM inbox_requests
        WHERE status = 'answered' AND delivered_at IS NULL
      `.pipe(NodeSqliteClient.readOnly);
      yield* Effect.forEach(
        threads,
        ({ thread_id }) =>
          deliverToThread(ThreadId.make(thread_id)).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Briefing answer delivery failed", {
                threadId: thread_id,
                cause,
              }),
            ),
          ),
        { discard: true },
      );
    },
  );

  yield* scheduler.register("briefing-answers", deliverAnswers());

  return BriefingService.of({
    postAsk,
    withdrawAsk,
    answerAsk,
    markRead,
    list,
    subscribe: (includeAnswered) => snapshots(list(undefined, includeAnswered)),
    // Never resurrect an older notification when the newest request is read or withdrawn.
    alerts: snapshots(
      sql<InboxAlert>`
      SELECT id,threadId,createdAt FROM (
        SELECT ask_id AS id,thread_id AS threadId,created_at AS createdAt,status,seen,
          row_number() OVER (PARTITION BY thread_id ORDER BY created_at DESC,rowid DESC) AS position
        FROM inbox_requests
      ) WHERE position=1 AND status='open' AND seen=0
    `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError(storageError("Could not load inbox notifications.")),
      ),
    ),
    deleteForThread,
  });
});

export const layer = Layer.effect(BriefingService, make);
