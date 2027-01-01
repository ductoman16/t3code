import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation } from "@react-navigation/native";
import { inboxAtom } from "../../state/inbox";

export function useInboxButton() {
  const navigation = useNavigation();
  const data = useAtomValue(inboxAtom);
  return {
    available: data.connected.length > 0,
    openCount: data.openCount,
    open: () => navigation.dispatch(StackActions.push("Inbox")),
  };
}
