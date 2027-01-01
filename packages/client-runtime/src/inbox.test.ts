import { it, expect } from "vite-plus/test";
import { ThreadId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { InboxRequestId } from "@t3tools/contracts/inbox";
import { inboxArrivals, inboxView, inboxSelection, type InboxItem } from "./inbox.ts";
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
it("counts read requests until answered or withdrawn, even when viewing history", () => {
  const rows = [
    item,
    { ...other, read: true },
    { ...item, id: InboxRequestId.make("answered"), status: "answered" as const },
    { ...item, id: InboxRequestId.make("withdrawn"), status: "withdrawn" as const },
  ];
  expect(inboxView(rows, null, true, null).pending).toBe(2);
  expect(
    inboxView(
      rows.map((row) => ({ ...row, read: true })),
      null,
      false,
      null,
    ).pending,
  ).toBe(2);
  expect(inboxView(rows.slice(2), null, false, null).pending).toBe(0);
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
  const diff = inboxArrivals();
  const loaded = [item.environmentId];
  expect(diff({ loaded, items: [item] })).toEqual([]);
  const both = [...loaded, other.environmentId];
  const fresh = { ...item, id: InboxRequestId.make("new") };
  const items = [item, other, fresh];
  expect(diff({ loaded: both, items })).toEqual([fresh]);
  expect(diff({ loaded: both, items })).toEqual([]);
  expect(diff({ loaded: [], items: [] })).toEqual([]);
  expect(diff({ loaded: both, items: items.map((i) => ({ ...i, read: true })) })).toEqual([]);
});
