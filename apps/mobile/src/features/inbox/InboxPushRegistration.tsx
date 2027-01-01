import { inboxPushTarget, inboxTokenListener } from "./inboxToken";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { inboxTitleKey } from "../agent-awareness/androidNotifications";
import { requestAgentNotificationPermission } from "../agent-awareness/notificationPermissions";
import { environmentPresentations } from "../../state/presentation";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { useEffect, useEffectEvent } from "react";
import { Platform } from "react-native";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentSessionId } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export function InboxPushRegistration() {
  const target = inboxPushTarget(Platform.OS, Constants.expoConfig?.extra?.inboxPushEnvironmentId);
  return target ? <Register environmentId={target} /> : null;
}

function Register({ environmentId }: { environmentId: EnvironmentId }) {
  const session = useEnvironmentSessionId(environmentId);
  const connected =
    useAtomValue(environmentPresentations.connectionPhaseAtom(environmentId)) === "connected";
  const enabled = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(environmentId)?.environment.capabilities.inboxPush === true,
  );
  const allowed = useAtomValue(serverEnvironment.inboxRegisterDevice.permissionAtom(environmentId));
  const register = useAtomCommand(serverEnvironment.inboxRegisterDevice);
  const publish = useEffectEvent((token: string, titleKey: string) =>
    register({ environmentId, input: { token, titleKey } }),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the Android token on pairing and FCM rotation
  useEffect(() => {
    if (!connected || !enabled || !allowed || !session) return;
    let disposed = false;
    let subscription: ReturnType<typeof Notifications.addPushTokenListener> | undefined;
    void Effect.runPromise(requestAgentNotificationPermission)
      .then(async (permission) => {
        if (disposed || permission.type !== "granted") return;
        const titleKey = await inboxTitleKey();
        if (disposed) return;
        const registerToken = inboxTokenListener(
          async (token) => (await publish(token, titleKey))._tag === "Success",
        );
        const onToken = (token: Notifications.DevicePushToken) => {
          if (!disposed && token.type === "android") void registerToken(token.data);
        };
        subscription = Notifications.addPushTokenListener(onToken);
        const token = await Notifications.getDevicePushTokenAsync();
        if (!disposed && token.type === "android") await registerToken(token.data, true);
      })
      .catch(() => {
        if (!disposed)
          console.warn(
            "Could not register inbox alerts. Check the app version, Firebase and Google Play services.",
          );
      });
    return () => {
      disposed = true;
      subscription?.remove();
    };
  }, [allowed, connected, enabled, session]);
  return null;
}
