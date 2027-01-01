import { createInboxAtom } from "@t3tools/client-runtime/briefing";
import { createEnvironmentServerConfigsAtom } from "@t3tools/client-runtime/state/shell";
import { environmentCatalog } from "./environmentCatalog.ts";
import { serverEnvironment } from "./server.ts";

export const inboxAtom = createInboxAtom(
  createEnvironmentServerConfigsAtom({
    catalogValueAtom: environmentCatalog.catalogValueAtom,
    serverConfigValueAtom: serverEnvironment.configValueAtom,
  }),
  serverEnvironment.briefingLive,
);
