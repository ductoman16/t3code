import type { InboxError } from "@t3tools/contracts/inbox";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as InboxService from "../../../inbox/InboxService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { InboxToolkit } from "./tools.ts";

const toFailure = (error: InboxError) =>
  new OrchestratorMcpFailure({
    code: error.reason === "refused" ? "invalid_request" : "orchestration_error",
    message: error.message,
  });

const caller = Effect.fn("InboxTools.caller")(function* (operation: string) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(scope, operation);
  return { threadId: thread.threadId, inbox: yield* InboxService.InboxService };
});

const handlers = {
  t3_inbox_post: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { threadId, inbox } = yield* caller("t3_inbox_post");
      const request = yield* inbox
        .postRequest({ ...input, threadId })
        .pipe(Effect.mapError(toFailure));
      return { requestId: request.id };
    }),
  ),
  t3_inbox_withdraw: McpToolAccess.actsAsCaller(({ requestId }) =>
    Effect.gen(function* () {
      const { threadId, inbox } = yield* caller("t3_inbox_withdraw");
      yield* inbox.withdrawRequest({ threadId, id: requestId }).pipe(Effect.mapError(toFailure));
      return { requestId };
    }),
  ),
  t3_inbox_list: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const { threadId, inbox } = yield* caller("t3_inbox_list");
      const snapshot = yield* inbox.list(threadId).pipe(Effect.mapError(toFailure));
      return {
        requests: snapshot.requests.map(({ threadTitle: _threadTitle, ...request }) => request),
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof InboxToolkit.tools>;

export const layer = McpToolAccess.toLayer(InboxToolkit, handlers);
