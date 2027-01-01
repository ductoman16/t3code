import { createInboxAtom } from "@t3tools/client-runtime/briefing";
import { createEnvironmentServerConfigsAtom } from "@t3tools/client-runtime/state/shell";
import { environmentCatalog } from "./environmentCatalog.ts";
import { serverEnvironment } from "./server.ts";

const configs = createEnvironmentServerConfigsAtom({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});
export const inboxAtom = createInboxAtom(configs, serverEnvironment.briefingLive);
export const inboxHistoryAtom = createInboxAtom(configs, serverEnvironment.briefingLive, true);
