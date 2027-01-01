import { inboxArrivals, type InboxItem } from "@t3tools/client-runtime/inbox";
import { useEffect, useEffectEvent, useContext } from "react";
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
  const notify = useEffectEvent((item: InboxItem) => {
    const settings = getClientSettings();
    if (hasNotificationSound(settings.notificationMode)) {
      void playNotificationSound("input", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }
    if (
      !document.hasFocus() &&
      hasDesktopNotifications(settings.notificationMode) &&
      typeof Notification !== "undefined" &&
      Notification.permission === "granted"
    ) {
      try {
        const notification = new Notification(item.title, {
          body: item.threadTitle,
          tag: item.id,
          silent: true,
        });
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
      const id = toastManager.add({
        title: item.title,
        description: item.threadTitle,
        actionProps: {
          children: gt`Open inbox`,
          onClick: () => {
            toastManager.close(id);
            onOpen(item);
          },
        },
      });
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to new requests while the workspace is mounted
  useEffect(() => {
    const added = inboxArrivals();
    return registry.subscribe(
      inboxAtom,
      (snapshot) => {
        for (const item of added(snapshot)) notify(item);
      },
      { immediate: true },
    );
  }, [registry]);
}
