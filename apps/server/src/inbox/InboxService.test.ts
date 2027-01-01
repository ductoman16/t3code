import * as Option from "effect/Option";
import * as NodeServices from "@effect/platform-node/NodeServices";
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
      { migration_id: 3, name: "InboxRevisions" },
      { migration_id: 4, name: "InboxNotifications" },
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

it.effect("keeps unread alerts until a paired phone receives them and retries failed sends", () =>
  Effect.gen(function* () {
    const { service } = yield* harness;
    // Run registered work to completion, including secret-store I/O, before each assertion.
    const work = yield* Deferred.make<Effect.Effect<void>>();
    const register: Scheduler.Scheduler["Service"]["register"] = Effect.fnUntraced(function* <E, R>(
      _name: string,
      run: Effect.Effect<void, E, R>,
    ) {
      const context = yield* Effect.context<R>();
      yield* Deferred.succeed(work, run.pipe(Effect.provideContext(context), Effect.orDie));
    });
    const tick = Deferred.await(work).pipe(Effect.flatten);
    const sessions = yield* SessionStore.SessionStore;
    const phone = yield* sessions.issue({ subject: "android" });
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const key = crypto.getRandomValues(new Uint8Array(32));
    const titleKey = btoa(String.fromCharCode(...key));
    const clears: unknown[] = [];
    const requests: {
      data: {
        message: {
          data: {
            request_id: string;
            sealed_title: string;
            notification_id?: string;
            revision?: string;
          };
        };
      };
    }[] = [];
    const push = InboxPush.layerWithClient(() => ({
      getAccessToken: async () => ({ token: "test" }),
      request: async ({ url, method, data }) => {
        const message = data.message.data;
        if ("cleared" in message) {
          clears.push(message);
          if (data.message.token === "expired") {
            throw {
              response: {
                status: 404,
                data: { error: { details: [{ errorCode: "UNREGISTERED" }] } },
              },
            };
          }
          if (clears.length === 1) throw { response: { status: 404 } };
          return;
        }
        const request = { url, method, data: { message: { ...data.message, data: message } } };
        requests.push(request);
        if (requests.length === 1) throw { response: { status: 503 } };
      },
    })).pipe(
      Layer.provide(Layer.succeed(Scheduler.Scheduler, { register })),
      Layer.provide(Layer.succeed(InboxService.InboxService, service)),
    );
    const disabled = Context.get(yield* Layer.build(push), InboxPush.InboxPush);
    yield* expectRefusal(
      disabled.registerDevice(phone.sessionId, { token: "unconfigured", titleKey }),
    );
    yield* secrets.set("inbox-fcm-account", new TextEncoder().encode("{}"));
    const malformed = Context.get(yield* Layer.build(push), InboxPush.InboxPush);
    yield* expectRefusal(
      malformed.registerDevice(phone.sessionId, { token: "malformed", titleKey }),
    );
    yield* secrets.set(
      "inbox-fcm-account",
      new TextEncoder().encode(
        '{"project_id":"inbox-test","client_email":"sender@example.com","private_key":"unused"}',
      ),
    );
    const { registerDevice } = Context.get(yield* Layer.build(push), InboxPush.InboxPush);
    const read = yield* service.postRequest(makeRequest({ content: "read" }));
    yield* service.markRead(read.id);
    const withdrawn = yield* service.postRequest(makeRequest({ content: "withdrawn" }));
    yield* service.withdrawRequest({ threadId, id: withdrawn.id });
    const item = yield* service.postRequest(makeRequest());
    yield* tick;
    yield* TestClock.adjust("6 minutes");
    // An old registration lacks a title key. Leave the request pending until the app registers.
    yield* secrets.set(
      "inbox-fcm-device",
      new TextEncoder().encode(JSON.stringify({ sessionId: phone.sessionId, token: "old" })),
    );
    yield* tick;
    assert.deepEqual(requests, []);
    yield* registerDevice(phone.sessionId, { token: "first", titleKey });
    yield* registerDevice(phone.sessionId, { token: "rotated", titleKey });
    yield* tick;
    yield* tick;
    const expected = (sealed_title: string) => ({
      url: "https://fcm.googleapis.com/v1/projects/inbox-test/messages:send",
      method: "POST",
      data: {
        message: {
          token: "rotated",
          data: { t3_kind: "inbox", request_id: item.id, sealed_title },
          android: { priority: "HIGH", restricted_package_name: "com.t3tools.t3code.dev" },
        },
      },
    });
    const first = requests[0]!.data.message.data.sealed_title;
    assert.deepEqual(requests, [expected(first)]);
    yield* TestClock.adjust("1 minute");
    yield* service.postRequest(makeRequest());
    yield* tick;
    const retry = requests[1]!.data.message.data.sealed_title;
    assert.notEqual(first, retry);
    assert.deepEqual(requests, [expected(first), expected(retry)]);
    yield* sessions.revoke(phone.sessionId);
    yield* service.postRequest(makeRequest({ content: "revoked" }));
    yield* tick;
    assert.equal(requests.length, 2);
    const paired = yield* sessions.issue({ subject: "new-phone" });
    yield* registerDevice(paired.sessionId, { token: "new", titleKey });
    yield* tick;
    assert.equal(requests.length, 3);
    const payload = requests[2]!.data.message.data;
    assert.deepEqual(Object.keys(payload).sort(), ["request_id", "sealed_title", "t3_kind"]);
    const bytes = Uint8Array.from(atob(payload.sealed_title), (c) => c.charCodeAt(0));
    const opened = yield* Effect.promise(async () => {
      const secret = await crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]);
      return crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: bytes.slice(0, 12),
          additionalData: new TextEncoder().encode(payload.request_id),
        },
        secret,
        bytes.slice(12),
      );
    });
    assert.equal(new TextDecoder().decode(opened), makeRequest().title);
    const edit = yield* service.postRequest({
      ...makeRequest({ title: "Revised" }),
      replaces: item.id,
    });
    yield* tick;
    const last = yield* service.postRequest({
      ...makeRequest({ title: "Final" }),
      replaces: edit.id,
    });
    yield* tick;
    assert.deepEqual(
      requests.slice(3).map(({ data }) => {
        const { request_id, notification_id, revision } = data.message.data;
        return [request_id, notification_id, revision];
      }),
      [
        [edit.id, item.id, "1"],
        [last.id, item.id, "2"],
      ],
    );
    const snapshot = yield* service.list();
    assert.equal(snapshot.requests.find((r) => r.id === last.id)?.notificationId, item.id);
    yield* expectRefusal(service.answerRequest({ id: edit.id, answer: "stale" }));
    yield* service.markRead(last.id);
    yield* tick;
    assert.deepEqual(clears, []);
    const clear = (notification_id: string) => ({
      t3_kind: "inbox",
      cleared: "true",
      notification_id,
    });
    yield* service.answerRequest({ id: last.id, answer: "approved" });
    yield* tick;
    yield* tick;
    assert.deepEqual(clears, [clear(item.id)]);
    yield* TestClock.adjust("1 minute");
    yield* tick;
    const pending = yield* service.postRequest(makeRequest({ content: "pending" }));
    yield* tick;
    yield* service.withdrawRequest({ id: pending.id, threadId });
    yield* tick;
    yield* registerDevice(paired.sessionId, { token: "expired", titleKey });
    yield* service.deleteForThread(threadId);
    yield* tick;
    assert.isTrue(Option.isNone(yield* secrets.get("inbox-fcm-device")));
    yield* TestClock.adjust("1 minute");
    yield* tick;
    assert.equal(clears.length, 4);
    yield* registerDevice(paired.sessionId, { token: "replacement", titleKey });
    yield* tick;
    yield* tick;
    assert.deepEqual(clears, [
      clear(item.id),
      clear(item.id),
      clear(pending.id),
      clear(payload.request_id),
      clear(payload.request_id),
    ]);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      SessionStore.layer.pipe(
        Layer.provideMerge(SqlitePersistence.layerMemory),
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
