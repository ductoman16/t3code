import { expect, it } from "vite-plus/test";
import { inboxPushTarget, inboxTokenListener } from "./inboxToken";

it("only enables registration for the configured Android environment", () => {
  expect(inboxPushTarget("ios", "pinned")).toBeNull();
  expect(inboxPushTarget("android", undefined)).toBeNull();
  expect(inboxPushTarget("android", "")).toBeNull();
  expect(inboxPushTarget("android", "pinned")).toBe("pinned");
});

it("keeps rotations ahead of stale initial reads and retries failed registrations", async () => {
  const sent: string[] = [];
  const register = inboxTokenListener(async (token) => {
    sent.push(token);
    return sent.length !== 3;
  });
  await register("current");
  await register("stale", true);
  await register("current");
  await register("rotated");
  await register("retry");
  await register("retry");
  expect(sent).toEqual(["current", "rotated", "retry", "retry"]);
});
