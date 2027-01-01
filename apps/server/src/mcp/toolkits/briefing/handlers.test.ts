import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type * as Tool from "effect/ai/Tool";

import * as BriefingService from "../../../briefing/BriefingService.ts";
import { OrchestratorProjectionError } from "../../../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as Scheduler from "../../../scheduling/Scheduler.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import * as BriefingHandlers from "./handlers.ts";
import { BriefingToolkit } from "./tools.ts";

const THREAD_ID = ThreadId.make("thread-1");
const OTHER_THREAD_ID = ThreadId.make("thread-2");

const invocation = (threadId: ThreadId): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("environment-1"),
  requestNamespace: `provider-session-${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider-session-${threadId}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 1,
});

const makeHarness = Effect.fn("makeBriefingToolkitHarness")(function* (
  options: { readonly titlesFail?: boolean } = {},
) {
  const threads = Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.map(ThreadManagementService.ThreadManagementService, (real) =>
      ThreadManagementService.ThreadManagementService.of({
        ...real,
        getThreadTitles: (ids) =>
          options.titlesFail === true
            ? Effect.fail(new OrchestratorProjectionError({ threadId: THREAD_ID }))
            : Effect.succeed(Object.fromEntries(ids.map((id) => [id, id]))),
      }),
    ),
  ).pipe(Layer.provide(McpToolAccessTestkit.liveThreadsLayer));
  const layerDependencies = yield* Layer.build(
    BriefingService.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(threads, NodeCrypto.layer, Scheduler.layer)),
    ),
  );
  const toolkit = yield* BriefingToolkit.pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(BriefingHandlers.layer).pipe(
        Layer.provide(Layer.succeedContext(layerDependencies)),
      ),
    ),
  );
  const call = <Name extends keyof typeof BriefingToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
    threadId: ThreadId = THREAD_ID,
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      // `failureMode: "return"` hands a refusal back as the result; fail with it instead.
      Effect.flatMap((chunk) => {
        const last = chunk.at(-1)!;
        return last.isFailure
          ? Effect.fail(last.result as Tool.Failure<(typeof BriefingToolkit.tools)[Name]>)
          : Effect.succeed(last.result as Tool.Success<(typeof BriefingToolkit.tools)[Name]>);
      }),
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation(threadId)),
      Effect.provide(layerDependencies),
    );
  return { call, briefing: Context.get(layerDependencies, BriefingService.BriefingService) };
});

const post = { content: "Publish version 2?", title: "Approve the release notes?" };

describe("briefing toolkit handlers", () => {
  it.effect("posts an ask stamped with the calling thread, unread by default", () =>
    Effect.gen(function* () {
      const { call, briefing } = yield* makeHarness();
      const { askId } = yield* call("t3_ask_post", post);
      const [ask] = (yield* briefing.list()).asks;
      expect([ask?.id, ask?.threadId, ask?.read]).toEqual([askId, THREAD_ID, false]);
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("returns a refusal as an invalid request and a server failure as an error", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness();
      const refusal = yield* call("t3_ask_post", { ...post, recommended: "blocker" }).pipe(
        Effect.flip,
      );
      expect(refusal).toMatchObject({
        code: "invalid_request",
        message: "The recommendation must match a choice.",
      });
      const broken = yield* makeHarness({ titlesFail: true });
      yield* broken.call("t3_ask_post", post);
      const failure = yield* broken.call("t3_briefing_list", {}).pipe(Effect.flip);
      expect(failure).toMatchObject({
        code: "orchestration_error",
        message: "Could not read thread titles.",
      });
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("withdraws as the calling thread", () =>
    Effect.gen(function* () {
      const { call } = yield* makeHarness();
      const { askId } = yield* call("t3_ask_post", post, OTHER_THREAD_ID);
      expect(yield* call("t3_ask_withdraw", { askId }).pipe(Effect.flip)).toMatchObject({
        code: "invalid_request",
      });
      expect(yield* call("t3_ask_withdraw", { askId }, OTHER_THREAD_ID)).toEqual({ askId });
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect("lists only the calling thread's open asks", () =>
    Effect.gen(function* () {
      const { call, briefing } = yield* makeHarness();
      const answered = yield* call("t3_ask_post", { ...post, title: "Ship on Monday?" });
      yield* briefing.answerAsk({ id: answered.askId, answer: "Yes" });
      const { askId } = yield* call("t3_ask_post", post);
      yield* call("t3_ask_post", { ...post, title: "Ship on Friday?" }, OTHER_THREAD_ID);
      const { asks } = yield* call("t3_briefing_list", {});
      expect(asks.map((ask) => ask.id)).toEqual([askId]);
    }).pipe(Effect.scoped, Effect.provide(SqlitePersistence.layerMemory)),
  );
});
