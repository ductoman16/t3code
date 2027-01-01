import { it, expect } from "vite-plus/test";
import { ThreadId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { InboxRequestId } from "@t3tools/contracts/inbox";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import {
  createInboxAtom,
  inboxChanges,
  inboxView,
  inboxSelection,
  type InboxItem,
} from "./inbox.ts";
const item: InboxItem = {
  id: InboxRequestId.make("request"),
  environmentId: EnvironmentId.make("a"),
  threadId: ThreadId.make("same"),
  threadTitle: "Wren",
  title: "Choose",
  content: "One or two?",
  createdAt: "2026-12-31T12:00:00Z",
  status: "open",
  read: false,
};
const other = { ...item, environmentId: EnvironmentId.make("b") };
it("isolates thread filters, selections and history across servers", () => {
  const rows = [
    item,
    other,
    { ...item, status: "answered" as const, id: InboxRequestId.make("old") },
  ];
  expect(inboxView(rows, item, false, inboxSelection(other))).toMatchObject({
    rows: [item],
    pending: 1,
    current: undefined,
  });
  expect([...inboxView([other], item, false, null).threads.values()]).toEqual([other, item]);
  expect(inboxView(rows, null, false, { requestId: item.id }).current).toBe(item);
  expect(inboxView(rows, null, true, inboxSelection(rows[2]!)).current).toBe(rows[2]);
  expect(inboxView(rows, null, true, null).rows).toEqual([rows[2]]);
});
it("keeps read requests in the badge until answered or withdrawn", () => {
  const config = { environment: { capabilities: { inbox: true } } } as ServerConfig;
  const configs = Atom.make(new Map([[item.environmentId, config]]));
  const count = (requests: InboxItem[]) => {
    const inbox = createInboxAtom(
      configs,
      () => Atom.make(AsyncResult.success({ requests })),
      true,
    );
    return AtomRegistry.make().get(inbox).openCount;
  };
  const read = { ...item, id: InboxRequestId.make("read"), read: true };
  const closed: InboxItem[] = [
    { ...item, id: InboxRequestId.make("answered"), status: "answered" },
    { ...item, id: InboxRequestId.make("withdrawn"), status: "withdrawn" },
  ];
  expect(count([item, read, ...closed])).toBe(2);
  expect(count([read, ...closed])).toBe(1);
  expect(count(closed)).toBe(0);
});
it("keeps Answered on the list after a pending request is answered elsewhere", () => {
  const answered = { ...item, status: "answered" as const };
  const notification = { requestId: item.id };
  for (const route of [notification, inboxSelection(item)]) {
    expect(inboxView([item], null, false, route).current).toBe(item);
    expect(inboxView([], null, false, route).current).toBeUndefined();
    const history = inboxView([answered], null, true, route);
    expect(history.rows).toEqual([answered]);
    expect(history.current).toBeUndefined();
  }
  const detail = inboxSelection(answered);
  expect(inboxView([answered], null, true, detail).current).toBe(answered);
  expect(inboxView([item], null, false, detail).current).toBeUndefined();
});
it("alerts once for a new request, never on connection, replay, or read", () => {
  const diff = inboxChanges();
  const loaded = [item.environmentId];
  const none = { arrivals: [], cleared: [] };
  expect(diff({ loaded, items: [item] })).toEqual(none);
  const both = [...loaded, other.environmentId];
  const fresh = { ...item, id: InboxRequestId.make("new") };
  const items = [item, other, fresh];
  expect(diff({ loaded: both, items })).toEqual({
    arrivals: [{ item: fresh, update: false }],
    cleared: [],
  });
  expect(diff({ loaded: both, items })).toEqual(none);
  expect(diff({ loaded: [], items: [] })).toEqual(none);
  expect(diff({ loaded: both, items: items.map((i) => ({ ...i, read: true })) })).toEqual(none);
  const edit = { ...fresh, id: InboxRequestId.make("edit"), notificationId: fresh.id };
  const missed = {
    ...fresh,
    id: InboxRequestId.make("first-seen"),
    notificationId: InboxRequestId.make("missed"),
  };
  expect(diff({ loaded, items: [edit, missed] })).toEqual({
    arrivals: [
      { item: edit, update: true },
      { item: missed, update: false },
    ],
    cleared: [item.id],
  });
  const next = { ...missed, id: InboxRequestId.make("next") };
  expect(diff({ loaded, items: [edit, next] })).toEqual({
    arrivals: [{ item: next, update: true }],
    cleared: [],
  });
  expect(diff({ loaded, items: [next] })).toEqual({ arrivals: [], cleared: [fresh.id] });
});
