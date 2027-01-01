import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { InboxSnapshot, InboxSnapshotRequest } from "@t3tools/contracts/inbox";
import * as Atom from "effect/reactivity/Atom";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type { createEnvironmentServerConfigsAtom } from "./state/shell.ts";
import { scopedThreadKey } from "./environment/scoped.ts";

export type InboxItem = InboxSnapshotRequest & { readonly environmentId: EnvironmentId };
export const inboxKey = (item: InboxItem) => JSON.stringify([item.environmentId, item.id]);

function openRequests(items: readonly InboxItem[]) {
  return items.filter((item) => item.status === "open");
}

export function createInboxAtom<E>(
  configs: ReturnType<typeof createEnvironmentServerConfigsAtom>,
  live: (input: {
    environmentId: EnvironmentId;
    input: { includeAnswered?: boolean };
  }) => Atom.Atom<AsyncResult.AsyncResult<InboxSnapshot, E>>,
  includeAnswered = false,
) {
  return Atom.make((get) => {
    const items: InboxItem[] = [];
    const connected: EnvironmentId[] = [];
    const loaded: EnvironmentId[] = [];
    const failed: EnvironmentId[] = [];
    for (const [environmentId, config] of get(configs)) {
      if (!config.environment.capabilities.inbox) continue;
      connected.push(environmentId);
      const result = get(live({ environmentId, input: { includeAnswered } }));
      if (AsyncResult.isFailure(result)) failed.push(environmentId);
      if (!AsyncResult.isSuccess(result)) continue;
      loaded.push(environmentId);
      for (const request of result.value.requests) items.push({ ...request, environmentId });
    }
    items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return {
      items,
      connected,
      loaded,
      failed,
      openCount: openRequests(items).length,
    };
  }).pipe(Atom.withLabel("thread-inbox"));
}

export type InboxSelection = {
  readonly requestId: string;
  readonly environmentId?: EnvironmentId;
  readonly history?: boolean;
};

export function inboxSelection(item: InboxItem): InboxSelection {
  return {
    requestId: item.id,
    environmentId: item.environmentId,
    history: item.status === "answered",
  };
}

export function inboxView(
  items: readonly InboxItem[],
  scope: InboxItem | null,
  history: boolean,
  selected: InboxSelection | null,
) {
  const scoped = scope ? items.filter((i) => scopedThreadKey(i) === scopedThreadKey(scope)) : items;
  const pending = openRequests(scoped);
  const rows = history
    ? scoped
        .filter((i) => i.status === "answered")
        .sort((a, b) => (b.answeredAt ?? "").localeCompare(a.answeredAt ?? ""))
    : pending;
  const threads = new Map(items.map((i) => [scopedThreadKey(i), i]));
  if (scope && !threads.has(scopedThreadKey(scope))) threads.set(scopedThreadKey(scope), scope);
  const current =
    selected && history === (selected.history ?? false)
      ? rows.find(
          (i) =>
            i.id === selected.requestId &&
            (selected.environmentId === undefined || selected.environmentId === i.environmentId),
        )
      : undefined;
  return { rows, pending: pending.length, current, threads };
}

// A newly connected environment sends its backlog first. Only later arrivals are notifications.
export function inboxChanges() {
  const seen = new Map<EnvironmentId, Map<string, string>>();
  return (snapshot: { loaded: readonly EnvironmentId[]; items: readonly InboxItem[] }) => {
    const cleared: string[] = [];
    const arrivals: { item: InboxItem; update: boolean }[] = [];
    for (const env of snapshot.loaded) {
      const previous = seen.get(env);
      const current = new Map<string, string>();
      for (const item of snapshot.items) {
        if (item.environmentId !== env || item.status !== "open") continue;
        const key = item.notificationId ?? item.id;
        current.set(key, item.id);
        if (!previous || previous.get(key) === item.id || item.read) continue;
        // An edit may be the first version delivered after a disconnect.
        arrivals.push({ item, update: previous.has(key) });
      }
      // Only a loaded environment can confirm a request has left the inbox.
      if (previous) {
        for (const key of previous.keys()) if (!current.has(key)) cleared.push(key);
      }
      seen.set(env, current);
    }
    return { arrivals, cleared };
  };
}
