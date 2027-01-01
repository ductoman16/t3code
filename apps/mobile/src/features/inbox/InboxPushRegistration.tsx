import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
  const enabled = useAtomValue(
    environmentServerConfigsAtom,
    (configs) => configs.get(environmentId)?.environment.capabilities.inboxPush === true,
  );
  const allowed = useAtomValue(serverEnvironment.inboxRegisterDevice.permissionAtom(environmentId));
  const register = useAtomCommand(serverEnvironment.inboxRegisterDevice);
  const publish = useEffectEvent((token: string) => register({ environmentId, input: { token } }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register the Android token on pairing and FCM rotation
  useEffect(() => {
    if (!enabled || !allowed || !session) return;
    let disposed = false;
    let latest: string | undefined;
    const onToken = (token: Notifications.DevicePushToken) => {
      if (disposed || token.type !== "android" || token.data === latest) return;
      latest = token.data;
      void publish(token.data);
    };
    const subscription = Notifications.addPushTokenListener(onToken);
    void Notifications.getDevicePushTokenAsync()
      .then((token) => {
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
      subscription.remove();
    };
  }, [allowed, enabled, session]);
  return null;
}
