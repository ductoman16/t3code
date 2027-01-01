import { inboxChanges, type InboxItem } from "@t3tools/client-runtime/inbox";
import { useEffect, useEffectEvent, useContext, useRef } from "react";
import { useGT } from "gt-react";
import { getClientSettings } from "../../hooks/useSettings";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
} from "../../threadNotifications";
import { inboxAtom } from "../../state/inbox";
import { toastManager } from "../ui/toast";
import { RegistryContext } from "@effect/atom-react";

export function useInboxNotifications(onOpen: (item: InboxItem) => void) {
  const registry = useContext(RegistryContext);
  const gt = useGT();
  const desktop = useRef(new Map<string, Notification>());
  const notify = useEffectEvent((item: InboxItem, update: boolean) => {
    const settings = getClientSettings();
    const key = item.notificationId ?? item.id;
    const previous = desktop.current.get(key);
    if (!update && hasNotificationSound(settings.notificationMode)) {
      void playNotificationSound("input", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    if (
      (update ? previous : !document.hasFocus()) &&
      hasDesktopNotifications(settings.notificationMode) &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      try {
        // Desktop hosts may ignore the browser's replacement tag.
        if (window.desktopBridge) previous?.close();
        const notification = new Notification(item.title, {
          body: item.threadTitle,
          tag: key,
          silent: true,
        });
        desktop.current.set(key, notification);
        notification.onclose = () => {
          if (desktop.current.get(key) === notification) desktop.current.delete(key);
        };
        notification.onclick = () => {
          window.focus();
          void window.desktopBridge?.revealWindow().catch(() => undefined);
          onOpen(item);
          notification.close();
        };
        return;
      } catch {
        // Some browsers expose Notification but only support service worker alerts.
      }
    }
    if (settings.inAppNotificationsEnabled) {
      const id = `inbox:${key}`;
      const toast = {
        title: item.title,
        description: item.threadTitle,
        actionProps: {
          children: gt`Open inbox`,
          onClick: () => {
            toastManager.close(id);
            onOpen(item);
          },
        },
      };
      // Updating a missing toast is a no-op, so edits never revive dismissed requests.
      if (update) toastManager.update(id, toast);
      else toastManager.add({ id, ...toast });
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to new requests while the workspace is mounted
  useEffect(() => {
    const diff = inboxChanges();
    return registry.subscribe(
      inboxAtom,
      (snapshot) => {
        const { arrivals, cleared } = diff(snapshot);
        for (const key of cleared) {
          desktop.current.get(key)?.close();
          desktop.current.delete(key);
          toastManager.close(`inbox:${key}`);
        }
        for (const { item, update } of arrivals) notify(item, update);
      },
      { immediate: true },
    );
  }, [registry]);
}
