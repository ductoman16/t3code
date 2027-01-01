import type { BriefingError } from "@t3tools/contracts/briefing";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as BriefingService from "../../../briefing/BriefingService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { BriefingToolkit } from "./tools.ts";

const toFailure = (error: BriefingError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "refused" ? "invalid_request" : "orchestration_error",
    message: error.message,
  });

const caller = Effect.fn("BriefingTools.caller")(function* (operation: string) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, operation);
  return { threadId: thread.threadId, briefing: yield* BriefingService.BriefingService };
});

const handlers = {
  t3_ask_post: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId, briefing } = yield* caller("t3_ask_post");
      const ask = yield* briefing.postAsk({ ...input, threadId }).pipe(Effect.mapError(toFailure));
      return { askId: ask.id };
    }),
  ),
  t3_ask_withdraw: McpToolAccess.actsAsCaller(({ askId }) =>
    Effect.gen(function* () {
      const { threadId, briefing } = yield* caller("t3_ask_withdraw");
      yield* briefing.withdrawAsk({ threadId, id: askId }).pipe(Effect.mapError(toFailure));
      return { askId };
    }),
  ),
  t3_briefing_list: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { threadId, briefing } = yield* caller("t3_briefing_list");
      const snapshot = yield* briefing.list(threadId).pipe(Effect.mapError(toFailure));
      return {
        asks: snapshot.asks.flatMap(({ threadTitle: _threadTitle, ...ask }) =>
          ask.threadId === threadId ? [ask] : [],
        ),
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof BriefingToolkit.tools>;

export const layer = McpToolAccess.toLayer(BriefingToolkit, handlers);
