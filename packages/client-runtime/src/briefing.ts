import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { BriefingSnapshot, BriefingSnapshotAsk } from "@t3tools/contracts/briefing";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { createEnvironmentServerConfigsAtom } from "./state/shell.ts";
import { scopedThreadKey } from "./environment/scoped.ts";

export type InboxItem = BriefingSnapshotAsk & { readonly environmentId: EnvironmentId };
export const inboxKey = (item: InboxItem) => JSON.stringify([item.environmentId, item.id]);

export function createInboxAtom<E>(
  configs: ReturnType<typeof createEnvironmentServerConfigsAtom>,
  live: (input: {
    environmentId: EnvironmentId;
    input: { includeAnswered?: boolean };
  }) => Atom.Atom<AsyncResult.AsyncResult<BriefingSnapshot, E>>,
  includeAnswered = false,
) {
  return Atom.make((get) => {
    const items: InboxItem[] = [];
    const connected: EnvironmentId[] = [];
    const loaded: EnvironmentId[] = [];
    const failed: EnvironmentId[] = [];
    for (const [environmentId, config] of get(configs)) {
      if (!config.environment.capabilities.briefing) continue;
      connected.push(environmentId);
      const result = get(live({ environmentId, input: { includeAnswered } }));
      if (AsyncResult.isFailure(result)) failed.push(environmentId);
      if (!AsyncResult.isSuccess(result)) continue;
      loaded.push(environmentId);
      for (const ask of result.value.asks) items.push({ ...ask, environmentId });
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      items,
      connected,
      loaded,
      failed,
      unread: items.filter((i) => !i.read && i.status === "open").length,
    };
  }).pipe(Atom.withLabel("thread-inbox"));
}

export function inboxView(
  items: readonly InboxItem[],
  scope: ScopedThreadRef | null,
  history: boolean,
  selected: string | null,
) {
  const scoped = scope ? items.filter((i) => scopedThreadKey(i) === scopedThreadKey(scope)) : items;
  const pending = scoped.filter((i) => i.status === "open");
  const rows = history
    ? scoped
        .filter((i) => i.status === "answered")
        .sort((a, b) => (b.answeredAt ?? "").localeCompare(a.answeredAt ?? ""))
    : pending;
  return { rows, pending: pending.length, current: rows.find((i) => inboxKey(i) === selected) };
}

// A newly connected environment sends its backlog first. Only later arrivals are notifications.
export function inboxArrivals() {
  const seen = new Map<EnvironmentId, Set<string>>();
  return (snapshot: { loaded: readonly EnvironmentId[]; items: readonly InboxItem[] }) => {
    const arrivals: InboxItem[] = [];
    for (const env of snapshot.loaded) {
      const previous = seen.get(env);
      const current = new Set<string>();
      for (const item of snapshot.items) {
        if (item.environmentId !== env || item.status !== "open") continue;
        current.add(item.id);
        if (previous && !previous.has(item.id) && !item.read) arrivals.push(item);
      }
      seen.set(env, current);
    }
    return arrivals;
  };
}
