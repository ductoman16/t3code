import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { BriefingError } from "@t3tools/contracts/briefing";
import { ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as McpToolAccessTestkit from "../mcp/McpToolAccess.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as BriefingService from "./BriefingService.ts";
import type { BriefingPostAskInput } from "./BriefingService.ts";

const projectId = ProjectId.make("project:briefing");
const threadId = ThreadId.make("thread:release");
const otherThreadId = ThreadId.make("thread:other");
const isBriefingError = Schema.is(BriefingError);

const ask = (overrides: Partial<BriefingPostAskInput> = {}): BriefingPostAskInput => ({
  threadId,
  content: "Publish version 2?",
  title: "Approve the release notes?",
  ...overrides,
});

/** The thread boundary: shells by id, a busy flag, and every send in order. */
const harness = Effect.gen(function* () {
  const busy = yield* Ref.make(false);
  const busySeen = yield* Deferred.make<void>();
  const failNextSend = yield* Ref.make(false);
  const sends = yield* Queue.unbounded<ThreadManagementService.ThreadManagementSendInput>();
  const shell = (id: ThreadId) =>
    Ref.get(busy).pipe(
      Effect.tap((isBusy) => (isBusy ? Deferred.succeed(busySeen, undefined) : Effect.void)),
      Effect.map((isBusy) =>
        id === threadId || id === otherThreadId
          ? {
              ...McpToolAccessTestkit.liveThreadShell(id, {
                activeRunId: isBusy ? RunId.make("run:busy") : null,
              }),
              projectId,
            }
          : null,
      ),
    );
  const context = yield* Layer.build(
    Layer.provideMerge(
      BriefingService.layer,
      Layer.mergeAll(
        Layer.effect(
          ThreadManagementService.ThreadManagementService,
          Effect.map(ThreadManagementService.ThreadManagementService, (real) =>
            ThreadManagementService.ThreadManagementService.of({
              ...real,
              getThreadShell: shell,
              getThreadTitles: (ids) =>
                Effect.succeed(Object.fromEntries(ids.map((id) => [id, `Title of ${id}`]))),
              sendToThread: (input) =>
                Queue.offer(sends, input).pipe(
                  Effect.andThen(Ref.getAndSet(failNextSend, false)),
                  Effect.flatMap((fail) =>
                    fail
                      ? Effect.fail(
                          new ThreadManagementService.ThreadManagementThreadNotFoundError({
                            projectId,
                            threadId: input.threadId,
                          }),
                        )
                      : // The service reads nothing from a successful send.
                        Effect.succeed({} as ThreadManagementService.ThreadManagementSendResult),
                  ),
                ),
            }),
          ),
        ).pipe(Layer.provide(McpToolAccessTestkit.liveThreadsLayer)),
        NodeCrypto.layer,
        Scheduler.layer,
      ),
    ),
  );
  return {
    service: Context.get(context, BriefingService.BriefingService),
    busy,
    busySeen,
    failNextSend,
    sends,
    tick: TestClock.adjust("5 seconds"),
  };
});

const expectRefusal = <A>(effect: Effect.Effect<A, BriefingError>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => {
      assert.isTrue(isBriefingError(error));
      return error.message;
    }),
  );

it.effect(
  "keeps the revision shown to the user immutable across devices and thread boundaries",
  () =>
    Effect.gen(function* () {
      const { service } = yield* harness;
      const request = ask({
        choices: ["Yes", "No"],
        recommended: "Yes",
        htmlRender: { attachmentId: "demo", title: "Preview", height: 200 },
      });
      const first = yield* service.postAsk(request);
      assert.equal((yield* service.postAsk(request)).id, first.id);
      yield* expectRefusal(service.postAsk({ ...request, recommended: "Maybe" }));
      const alerts = Stream.runCollect(Stream.take(service.alerts, 1));
      assert.deepEqual(yield* alerts, [[{ threadId, id: first.id, createdAt: first.createdAt }]]);
      yield* service.markRead(first.id);
      assert.deepEqual(yield* alerts, [[]]);
      assert.isTrue((yield* service.list()).asks[0]!.read);
      yield* expectRefusal(
        service.postAsk({ ...request, replaces: first.id, threadId: otherThreadId }),
      );
      yield* expectRefusal(service.withdrawAsk({ id: first.id, threadId: otherThreadId }));
      const revised = yield* service.postAsk({
        ...request,
        replaces: first.id,
        content: "Version 3",
      });
      assert.notEqual(revised.id, first.id);
      assert.deepEqual(revised.htmlRender, request.htmlRender);
      yield* expectRefusal(service.answerAsk({ id: first.id, answer: "Yes" }));
      yield* service.answerAsk({ id: revised.id, answer: "Change the wording" });
      yield* expectRefusal(service.answerAsk({ id: revised.id, answer: "Yes" }));
      assert.deepEqual((yield* service.list()).asks, []);
      assert.deepEqual(
        (yield* service.list(undefined, true)).asks.map((a) => a.answer),
        ["Change the wording"],
      );
      yield* service.deleteForThread(threadId);
      assert.deepEqual((yield* service.list(undefined, true)).asks, []);
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);
it.effect("keeps its migrations in its own ledger", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const ledger = sql`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`;
    const before = yield* ledger;
    yield* harness;
    assert.deepEqual(yield* ledger, before);
    assert.deepEqual(yield* sql`SELECT migration_id, name FROM inbox_migrations`, [
      { migration_id: 1, name: "InboxRequests" },
    ]);
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("delivers an idle thread's answer as one queued message", () =>
  Effect.gen(function* () {
    const { service, sends, tick } = yield* harness;
    const posted = yield* service.postAsk(ask());
    yield* service.answerAsk({ id: posted.id, answer: "Yes, publish it" });
    yield* tick;
    const sent = yield* Queue.take(sends);
    assert.equal(
      sent.text,
      `Inbox answers:\n\n- [${posted.id}] Approve the release notes? → Yes, publish it`,
    );
    assert.deepEqual(
      [sent.threadId, sent.projectId, sent.mode, sent.createdBy],
      [threadId, projectId, "queue", "user"],
    );
    assert.equal(
      sent.messageId.replace("briefing-message:", ""),
      sent.commandId.replace("briefing:", ""),
    );
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("holds a busy thread's answers and then sends them all in one message", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-29T12:00:00.000Z"));
    const { service, busy, busySeen, sends, tick } = yield* harness;
    yield* Ref.set(busy, true);
    const first = yield* service.postAsk(ask());
    const second = yield* service.postAsk(ask({ title: "Ship on Friday?" }));
    yield* service.answerAsk({ id: first.id, answer: "Yes" });
    yield* TestClock.adjust("1 second");
    yield* service.answerAsk({ id: second.id, answer: "No" });
    yield* tick;
    yield* Deferred.await(busySeen);
    yield* Ref.set(busy, false);
    yield* tick;
    const sent = yield* Queue.take(sends);
    assert.equal(
      sent.text,
      [
        "Inbox answers:",
        "",
        `- [${first.id}] Approve the release notes? → Yes`,
        `- [${second.id}] Ship on Friday? → No`,
      ].join("\n"),
    );
    assert.equal(yield* Queue.size(sends), 0);
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("resends a claimed but unconfirmed delivery with the same ids", () =>
  Effect.gen(function* () {
    const { service, failNextSend, sends, tick } = yield* harness;
    yield* Ref.set(failNextSend, true);
    const posted = yield* service.postAsk(ask());
    yield* service.answerAsk({ id: posted.id, answer: "Yes" });
    yield* tick;
    const failed = yield* Queue.take(sends);
    yield* tick;
    const resent = yield* Queue.take(sends);
    assert.deepEqual(
      [resent.commandId, resent.messageId, resent.text],
      [failed.commandId, failed.messageId, failed.text],
    );
    // A confirmed delivery is not resent: the next answer goes out alone, under new ids.
    const next = yield* service.postAsk(ask({ title: "Ship on Friday?" }));
    yield* service.answerAsk({ id: next.id, answer: "No" });
    yield* tick;
    const later = yield* Queue.take(sends);
    assert.equal(later.text, `Inbox answers:\n\n- [${next.id}] Ship on Friday? → No`);
    assert.notEqual(later.commandId, failed.commandId);
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);
