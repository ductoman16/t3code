import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { Inbox } from "./Inbox";

import { RegistryContext } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { InboxRequestId } from "@t3tools/contracts/inbox";
import type { InboxItem } from "@t3tools/client-runtime/inbox";
import { inboxAtom, inboxHistoryAtom } from "../../state/inbox";
import { environmentSession } from "../../state/session";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { AuthOrchestrationOperateScope, type AuthSessionState } from "@t3tools/contracts/auth";

it("shows the list alongside the request on desktop and restores it on mobile back", async () => {
  const environmentId = EnvironmentId.make("server");
  const item: InboxItem = {
    environmentId,
    id: InboxRequestId.make("one"),
    title: "Choose a release",
    threadId: ThreadId.make("wren"),
    threadTitle: "Wren",
    content: "The **build** is ready.",
    createdAt: "2026-11-01T10:00:00Z",
    status: "open",
    read: true,
    choices: ["Release", "Wait"],
    recommended: "Wait",
  };
  const session = environmentSession.sessionStateAtom(environmentId);
  const connectedSession: AuthSessionState = {
    authenticated: true,
    permissions: [AuthOrchestrationOperateScope],
    auth: {
      policy: "remote-reachable",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["bearer-access-token"],
      sessionCookieName: "t3_session",
    },
  };
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(inboxAtom, {
        connected: [environmentId],
        loaded: [environmentId],
        failed: [],
        items: [
          item,
          {
            ...item,
            id: InboxRequestId.make("two"),
            threadId: ThreadId.make("other"),
            threadTitle: "Other",
            title: "Review notes",
          },
        ],
        openCount: 2,
      }),
      Atom.initialValue(session, AsyncResult.success(connectedSession)),
    ],
  });
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  registry.mount(inboxAtom);
  registry.mount(inboxHistoryAtom);
  registry.mount(session);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1180, 800);
  const discuss = vi.fn();
  await using screen = await render(
    <RegistryContext value={registry}>
      <Inbox currentThread={null} onDiscuss={discuss} />
    </RegistryContext>,
  );
  await screen.getByRole("button", { name: /Inbox\s*2/ }).click();
  await expect.element(page.getByText("build", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /Wait.*Recommended/ })).toBeVisible();
  await expect.element(page.getByRole("button", { name: /Review notes/ })).toBeVisible();
  const filter = page.getByRole("combobox", { name: "Filter by thread" });
  await filter.click();
  await page.getByRole("option", { name: "Wren" }).click();
  const pending = registry.get(inboxAtom);
  const others = pending.items.filter((i) => i.threadId !== item.threadId);
  registry.ensureNode(inboxAtom).setInitialValue({ ...pending, items: others, openCount: 1 });
  await expect.element(page.getByText("You’re caught up")).toBeVisible();
  await expect.element(filter).toHaveTextContent("Wren");
  await page.getByRole("button", { name: "Answered" }).click();
  registry.ensureNode(inboxHistoryAtom).setInitialValue({
    ...pending,
    items: [
      ...others,
      { ...item, status: "answered", answer: "Ship Friday", answeredAt: "2026-11-01T11:00:00Z" },
    ],
  });
  await expect.element(page.getByText("Ship Friday")).toBeVisible();
  await page.getByRole("button", { name: "Pending" }).click();
  await filter.click();
  await page.getByRole("option", { name: "All threads" }).click();
  await expect.element(page.getByRole("button", { name: /Review notes/ })).toBeVisible();
  registry.ensureNode(inboxAtom).setInitialValue(pending);
  await page.getByRole("button", { name: /Choose a release/ }).click();
  await page.viewport(375, 760);
  await expect.element(page.getByRole("button", { name: "All requests" })).toBeVisible();
  await page.getByRole("button", { name: "All requests" }).click();
  await page.getByRole("button", { name: /Choose a release/ }).click();
  const submit = page.getByRole("button", { name: "Send answer" });
  await expect.element(submit).toBeDisabled();
  await page.getByRole("textbox", { name: "Your answer" }).fill("Ship tomorrow");
  await expect.element(submit).toBeEnabled();
  await page.getByRole("button", { name: "Discuss" }).click();
  expect(discuss).toHaveBeenCalledWith({ environmentId: "server", threadId: "wren" });
});
