import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Option from "effect/Option";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import { InboxError } from "@t3tools/contracts/inbox";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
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
import * as InboxPush from "./InboxPush.ts";
import * as InboxService from "./InboxService.ts";
import type { InboxPostRequestInput } from "./InboxService.ts";

const projectId = ProjectId.make("project:inbox");
const threadId = ThreadId.make("thread:release");
const otherThreadId = ThreadId.make("thread:other");
const isInboxError = Schema.is(InboxError);

const makeRequest = (overrides: Partial<InboxPostRequestInput> = {}): InboxPostRequestInput => ({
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
      InboxService.layer,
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
    service: Context.get(context, InboxService.InboxService),
    busy,
    busySeen,
    failNextSend,
    sends,
    tick: TestClock.adjust("5 seconds"),
  };
});

const expectRefusal = <A>(effect: Effect.Effect<A, InboxError>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => {
      assert.isTrue(isInboxError(error));
      return error.message;
    }),
  );

it.effect(
  "keeps the revision shown to the user immutable across devices and thread boundaries",
  () =>
    Effect.gen(function* () {
      const { service } = yield* harness;
      const request = makeRequest({
        choices: ["Yes", "No"],
        recommended: "Yes",
        htmlRender: { attachmentId: "demo", title: "Preview", height: 200 },
      });
      const first = yield* service.postRequest(request);
      assert.equal((yield* service.postRequest(request)).id, first.id);
      yield* expectRefusal(service.postRequest({ ...request, recommended: "Maybe" }));
      const alerts = Stream.runCollect(Stream.take(service.alerts, 1));
      assert.deepEqual(yield* alerts, [[{ threadId, id: first.id, createdAt: first.createdAt }]]);
      yield* service.markRead(first.id);
      assert.deepEqual(yield* alerts, [[]]);
      assert.isTrue((yield* service.list()).requests[0]!.read);
      yield* expectRefusal(
        service.postRequest({ ...request, replaces: first.id, threadId: otherThreadId }),
      );
      yield* expectRefusal(service.withdrawRequest({ id: first.id, threadId: otherThreadId }));
      const revised = yield* service.postRequest({
        ...request,
        replaces: first.id,
        content: "Version 3",
      });
      assert.notEqual(revised.id, first.id);
      assert.deepEqual(revised.htmlRender, request.htmlRender);
      yield* expectRefusal(service.answerRequest({ id: first.id, answer: "Yes" }));
      yield* service.answerRequest({ id: revised.id, answer: "Change the wording" });
      yield* expectRefusal(service.answerRequest({ id: revised.id, answer: "Yes" }));
      assert.deepEqual((yield* service.list()).requests, []);
      assert.deepEqual(
        (yield* service.list(undefined, true)).requests.map((a) => a.answer),
        ["Change the wording"],
      );
      yield* service.deleteForThread(threadId);
      assert.deepEqual((yield* service.list(undefined, true)).requests, []);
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
      { migration_id: 2, name: "InboxPush" },
    ]);
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("delivers an idle thread's answer as one queued message", () =>
  Effect.gen(function* () {
    const { service, sends, tick } = yield* harness;
    const posted = yield* service.postRequest(makeRequest());
    yield* service.answerRequest({ id: posted.id, answer: "Yes, publish it" });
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
      sent.messageId.replace("inbox-message:", ""),
      sent.commandId.replace("inbox:", ""),
    );
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("holds a busy thread's answers and then sends them all in one message", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-29T12:00:00.000Z"));
    const { service, busy, busySeen, sends, tick } = yield* harness;
    yield* Ref.set(busy, true);
    const first = yield* service.postRequest(makeRequest());
    const second = yield* service.postRequest(makeRequest({ title: "Ship on Friday?" }));
    yield* service.answerRequest({ id: first.id, answer: "Yes" });
    yield* TestClock.adjust("1 second");
    yield* service.answerRequest({ id: second.id, answer: "No" });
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
    const posted = yield* service.postRequest(makeRequest());
    yield* service.answerRequest({ id: posted.id, answer: "Yes" });
    yield* tick;
    const failed = yield* Queue.take(sends);
    yield* tick;
    const resent = yield* Queue.take(sends);
    assert.deepEqual(
      [resent.commandId, resent.messageId, resent.text],
      [failed.commandId, failed.messageId, failed.text],
    );
    // A confirmed delivery is not resent: the next answer goes out alone, under new ids.
    const next = yield* service.postRequest(makeRequest({ title: "Ship on Friday?" }));
    yield* service.answerRequest({ id: next.id, answer: "No" });
    yield* tick;
    const later = yield* Queue.take(sends);
    assert.equal(later.text, `Inbox answers:\n\n- [${next.id}] Ship on Friday? → No`);
    assert.notEqual(later.commandId, failed.commandId);
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("keeps listening for inbox alerts after a failed read", () =>
  Effect.gen(function* () {
    const { service } = yield* harness;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`ALTER TABLE inbox_requests RENAME TO offline`;
    const snapshots = yield* Queue.unbounded<readonly InboxService.InboxAlert[]>();
    yield* service.alerts.pipe(
      Stream.runForEach((rows) => Queue.offer(snapshots, rows)),
      Effect.forkScoped,
    );
    yield* TestClock.adjust(0);
    yield* sql`ALTER TABLE offline RENAME TO inbox_requests`;
    const posted = yield* service.postRequest(makeRequest());
    assert.deepEqual(yield* Queue.take(snapshots), [
      { threadId, id: posted.id, createdAt: posted.createdAt },
    ]);
    yield* service.markRead(posted.id);
    assert.deepEqual(yield* Queue.take(snapshots), []);
  }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect(
  "only pushes fresh unread requests and retries a failed send without exposing the question",
  () =>
    Effect.gen(function* () {
      const { service } = yield* harness;
      yield* service.postRequest(makeRequest({ content: "stale" }));
      yield* TestClock.adjust("6 minutes");
      const read = yield* service.postRequest(makeRequest({ content: "read" }));
      yield* service.markRead(read.id);
      const withdrawn = yield* service.postRequest(makeRequest({ content: "withdrawn" }));
      yield* service.withdrawRequest({ id: withdrawn.id, threadId });
      const request = yield* service.postRequest(makeRequest());
      const sends: string[] = [];
      const tick = InboxPush.deliver((id) =>
        Effect.gen(function* () {
          sends.push(id);
          if (sends.length === 1) return yield* Effect.fail(503);
        }),
      );
      yield* tick;
      yield* tick;
      assert.deepEqual(sends, [request.id]);
      yield* TestClock.adjust("1 minute");
      yield* tick;
      yield* service.postRequest(makeRequest());
      yield* TestClock.adjust("1 minute");
      yield* tick;
      assert.deepEqual(sends, [request.id, request.id]);
      assert.deepEqual(InboxPush.message("phone", request.id), {
        token: "phone",
        data: { t3_kind: "inbox", request_id: request.id },
        android: {
          priority: "HIGH",
          restricted_package_name: "com.t3tools.t3code.dev",
        },
      });
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("only sends to the latest paired phone while its session is active", () =>
  Effect.gen(function* () {
    const sessions = yield* SessionStore.SessionStore;
    const phone = yield* sessions.issue({ subject: "android" });
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const register = yield* InboxPush.makeRegistration;
    yield* expectRefusal(register(phone.sessionId, "unconfigured"));
    yield* secrets.set("inbox-fcm-account", new TextEncoder().encode("{}"));
    yield* expectRefusal(register(phone.sessionId, "malformed"));
    yield* secrets.set(
      "inbox-fcm-account",
      new TextEncoder().encode(
        '{"project_id":"inbox-test","client_email":"sender@example.com","private_key":"unused"}',
      ),
    );
    assert.isTrue(Option.isNone(yield* InboxPush.activeDeviceToken));
    yield* register(phone.sessionId, "first");
    yield* register(phone.sessionId, "rotated");
    assert.deepEqual(yield* InboxPush.activeDeviceToken, Option.some("rotated"));
    yield* sessions.revoke(phone.sessionId);
    assert.isTrue(Option.isNone(yield* InboxPush.activeDeviceToken));
  }).pipe(
    Effect.scoped,
    Effect.provide(
      SessionStore.layer.pipe(
        Layer.provide(SqlitePersistence.layerMemory),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provide(
          Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
            getEnvironmentId: Effect.succeed(EnvironmentId.make("paired-server")),
          }),
        ),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-inbox-push-test-" })),
        Layer.provide(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
  ),
);
