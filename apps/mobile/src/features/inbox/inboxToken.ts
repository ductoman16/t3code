import { EnvironmentId } from "@t3tools/contracts/baseSchemas";

// Never disclose a token to another paired environment advertising this RPC.
export function inboxPushTarget(platform: string, target: unknown) {
  return platform === "android" && typeof target === "string" && target
    ? EnvironmentId.make(target)
    : null;
}

// A rotation can arrive while the initial token read is still in flight.
export function inboxTokenListener(publish: (token: string) => Promise<boolean>) {
  let latest: string | undefined;
  return async (token: string, initial = false) => {
    if ((initial && latest !== undefined) || token === latest) return;
    latest = token;
    if (!(await publish(token)) && latest === token) latest = undefined;
  };
}
