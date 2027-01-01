import { createInboxAtom } from "@t3tools/client-runtime/briefing";
import { serverEnvironment, environmentServerConfigsAtom } from "./server";
export const inboxAtom = createInboxAtom(
  environmentServerConfigsAtom,
  serverEnvironment.briefingLive,
);
export const inboxHistoryAtom = createInboxAtom(
  environmentServerConfigsAtom,
  serverEnvironment.briefingLive,
  true,
);
