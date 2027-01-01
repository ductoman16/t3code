import { createInboxAtom } from "@t3tools/client-runtime/inbox";
import { environmentServerConfigsAtom } from "./threadList.ts";
import { serverEnvironment } from "./server.ts";

export const inboxAtom = createInboxAtom(environmentServerConfigsAtom, serverEnvironment.inboxLive);
export const inboxHistoryAtom = createInboxAtom(
  environmentServerConfigsAtom,
  serverEnvironment.inboxLive,
  true,
);
