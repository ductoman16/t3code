import { it, expect } from "vite-plus/test";
import { ThreadId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BriefingAskId } from "@t3tools/contracts/briefing";
import { inboxArrivals, inboxView, inboxKey, type InboxItem } from "./briefing.ts";
const item: InboxItem = {
  id: BriefingAskId.make("ask"),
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
    { ...item, status: "answered" as const, id: BriefingAskId.make("old") },
  ];
  expect(inboxView(rows, item, false, inboxKey(other))).toEqual({
    rows: [item],
    pending: 1,
    current: undefined,
  });
  expect(inboxView(rows, null, true, null).rows).toEqual([rows[2]]);
});
it("alerts once for a new request, never on connection, replay, or read", () => {
  const diff = inboxArrivals();
  const loaded = [item.environmentId];
  expect(diff({ loaded, items: [item] })).toEqual([]);
  const both = [...loaded, other.environmentId];
  const fresh = { ...item, id: BriefingAskId.make("new") };
  const items = [item, other, fresh];
  expect(diff({ loaded: both, items })).toEqual([fresh]);
  expect(diff({ loaded: both, items })).toEqual([]);
  expect(diff({ loaded: [], items: [] })).toEqual([]);
  expect(diff({ loaded: both, items: items.map((i) => ({ ...i, read: true })) })).toEqual([]);
});
