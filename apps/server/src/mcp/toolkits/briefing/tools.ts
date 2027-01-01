import { BriefingAsk, BriefingAskId } from "@t3tools/contracts/briefing";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";

import * as BriefingService from "../../../briefing/BriefingService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    BriefingService.BriefingService,
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

export const BriefingToolkit = Toolkit.make(
  Tool.make("t3_ask_post", {
    ...shared,
    description:
      "Post one standalone request to the user’s Inbox and continue working. Provide a short title and Markdown content with context, images or PR links. Optionally pass the htmlRender result from html_render, choices and an exact recommended choice. Use replaces to revise your open request. Answers return to this thread as Inbox answers.",
    parameters: BriefingService.PostAskInput,
    success: Schema.Struct({ askId: BriefingAskId }),
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_ask_withdraw", {
    ...shared,
    description: "Withdraw your open ask once evidence resolves it or it no longer applies.",
    parameters: Schema.Struct({ askId: BriefingAskId }),
    success: Schema.Struct({ askId: BriefingAskId }),
  })
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_briefing_list", {
    ...shared,
    description: "Your open asks, and answered requests with their answers.",
    success: Schema.Struct({ asks: Schema.Array(BriefingAsk) }),
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
