import { createInboxAtom } from "@t3tools/client-runtime/inbox";
import { serverEnvironment, environmentServerConfigsAtom } from "./server";
export const inboxAtom = createInboxAtom(environmentServerConfigsAtom, serverEnvironment.inboxLive);
export const inboxHistoryAtom = createInboxAtom(
  environmentServerConfigsAtom,
  serverEnvironment.inboxLive,
  true,
);
