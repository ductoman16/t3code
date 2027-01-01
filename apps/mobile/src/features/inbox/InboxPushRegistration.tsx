import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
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
  // Never disclose a device token to another paired environment advertising this RPC.
  const target: unknown = Constants.expoConfig?.extra?.inboxPushEnvironmentId;
  if (Platform.OS !== "android" || typeof target !== "string" || !target) return null;
  return <Register environmentId={EnvironmentId.make(target)} />;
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
  const publish = useEffectEvent((token: string) => register({ environmentId, input: { token } }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the Android token on pairing and FCM rotation
  useEffect(() => {
    if (!connected || !enabled || !allowed || !session) return;
    let disposed = false;
    let latest: string | undefined;
    const onToken = (token: Notifications.DevicePushToken) => {
      if (disposed || token.type !== "android" || token.data === latest) return;
      latest = token.data;
      void publish(token.data).then((result) => {
        if (result._tag !== "Success" && latest === token.data) latest = undefined;
      });
    };
    let subscription: ReturnType<typeof Notifications.addPushTokenListener> | undefined;
    void Effect.runPromise(requestAgentNotificationPermission)
      .then(async (permission) => {
        if (disposed || permission.type !== "granted") return;
        subscription = Notifications.addPushTokenListener(onToken);
        const token = await Notifications.getDevicePushTokenAsync();
        if (!latest) onToken(token);
      })
      .catch(() => {
        if (!disposed)
          console.warn(
            "Could not get the inbox push token. Check Firebase and Google Play services.",
          );
      });
    return () => {
      disposed = true;
      subscription?.remove();
    };
  }, [allowed, connected, enabled, session]);
  return null;
}
