import { InboxRequest, InboxRequestId } from "@t3tools/contracts/inbox";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";

import * as InboxService from "../../../inbox/InboxService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    InboxService.InboxService,
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

export const InboxToolkit = Toolkit.make(
  Tool.make("t3_inbox_post", {
    ...shared,
    description:
      "Post one standalone request to the user’s Inbox and continue working. Provide a short title and Markdown content with context, images or PR links. Optionally pass the htmlRender result from html_render, choices and an exact recommended choice. Use replaces to revise your open request. Answers return to this thread as Inbox answers.",
    parameters: InboxService.PostRequestInput,
    success: Schema.Struct({ requestId: InboxRequestId }),
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_inbox_withdraw", {
    ...shared,
    description: "Withdraw an open request when it no longer needs an answer.",
    parameters: Schema.Struct({ requestId: InboxRequestId }),
    success: Schema.Struct({ requestId: InboxRequestId }),
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_inbox_list", {
    ...shared,
    description: "List this thread’s open inbox requests.",
    success: Schema.Struct({ requests: Schema.Array(InboxRequest) }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
