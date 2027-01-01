import { useAtomValue } from "@effect/atom-react";
import { inboxView, inboxKey, inboxSelection, type InboxItem } from "@t3tools/client-runtime/inbox";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useRoute, useNavigation } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useEffect, useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { inboxAtom, inboxHistoryAtom } from "../../state/inbox.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { TimelineHtmlRender } from "../thread/HtmlRender.tsx";
import { MessageMarkdown } from "../thread/MessageMarkdown.tsx";
import { selectSplitDetail, useSplitRole } from "../../navigation/splitView.ts";

export function InboxButton() {
  const data = useAtomValue(inboxAtom);
  const nav = useNavigation<StackNavigationProp<DetailRoutes>>();
  const role = useSplitRole();
  const m = useMessages();
  if (!data.connected.length) return null;
  return (
    <Button
      label={m(msg`Inbox (${{ count: data.openCount }})`)}
      tone="text"
      onPress={() => selectSplitDetail<DetailRoutes, "Inbox">(nav, role, "Inbox", undefined)}
    />
  );
}
function Request({ item, onAnswered }: { item: InboxItem; onAnswered: () => void }) {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, threadId, id } = item;
  const nav = useNavigation<StackNavigationProp<DetailRoutes>>();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const permitted = useAtomValue(serverEnvironment.inboxAnswer.permissionAtom(environmentId));
  const canRead = useAtomValue(serverEnvironment.inboxRead.permissionAtom(environmentId));
  useEffect(() => {
    if (canRead && !item.read)
      void runAtomCommand(
        appAtomRegistry,
        serverEnvironment.inboxRead,
        { environmentId, input: { id } },
        { label: "inbox read" },
      );
  }, [canRead, item.read, environmentId, id]);
  const send = async (answer: string) => {
    if (!permitted || busy || !answer.trim()) return;
    setBusy(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.inboxAnswer,
      { environmentId, input: { id, answer: answer.trim() } },
      { label: "inbox answer" },
    );
    setBusy(false);
    if (result._tag === "Success") onAnswered();
    else setFailed(true);
  };
  return (
    <View layout={{ gap: 12 }}>
      <Text color={theme.muted}>{item.threadTitle}</Text>
      <Text fontSize={20} color={theme.foreground}>
        {item.title}
      </Text>
      <MessageMarkdown threadRef={scopeThreadRef(environmentId, threadId)} text={item.content} />
      {item.htmlRender ? (
        <TimelineHtmlRender
          environmentId={environmentId}
          threadId={threadId}
          render={item.htmlRender}
          citeItemId={undefined}
          canQuote={false}
        />
      ) : null}
      {item.status === "answered" ? (
        <>
          <Text color={theme.muted}>
            {item.deliveredAt ? m(msg("Sent to thread")) : m(msg("Queued for thread"))}
          </Text>
          <Text color={theme.foreground}>{item.answer}</Text>
        </>
      ) : (
        <>
          {item.choices?.map((choice) => (
            <Button
              key={choice}
              fullWidth
              label={item.recommended === choice ? m(msg`${{ choice }} (recommended)`) : choice}
              disabled={busy || !permitted}
              tone={item.recommended === choice ? "primary" : "secondary"}
              onPress={() => void send(choice)}
            />
          ))}
          <TextInput
            layout={{ height: 44 }}
            placeholder={item.choices?.length ? m(msg("Other…")) : m(msg("Your answer"))}
            defaultValue={draft}
            onTextChanged={(e) => setDraft(e.text)}
          />
          <Button
            disabled={busy || !permitted || !draft.trim()}
            fullWidth
            label={m(msg("Send answer"))}
            onPress={() => void send(draft)}
          />
          {failed ? (
            <Text color={theme.foreground}>
              {m(msg("Could not send your answer. Check that the request is still open."))}
            </Text>
          ) : null}
        </>
      )}
      <Button
        tone="text"
        label={m(msg("Discuss"))}
        onPress={() =>
          nav.push("Thread", { environmentId, threadId, title: item.threadTitle, subtitle: "" })
        }
      />
    </View>
  );
}

export function InboxScreen() {
  const nav = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["Inbox"];
  const [history, setHistory] = useState(params?.history ?? false);
  const data = useAtomValue(history ? inboxHistoryAtom : inboxAtom);
  const m = useMessages();
  const theme = useTheme();
  const backToList = () => {
    if (!nav.isFocused()) return;
    if (params?.environmentId) nav.goBack();
    else nav.replace("Inbox", undefined);
  };
  const [scope, setScope] = useState<InboxItem | null>(null);
  const [filters, setFilters] = useState(false);
  const view = inboxView(data.items, scope, history, params ?? null);
  const choose = (i: InboxItem | null) => {
    setFilters(false);
    setScope(i);
  };
  return (
    <ScrollPage lazy gap={12} background={theme.screen}>
      {data.failed.length ? (
        <Text color={theme.foreground}>{m(msg("Some inboxes couldn’t be loaded."))}</Text>
      ) : null}
      {view.current ? (
        <>
          <Button label={m(msg("All requests"))} tone="text" onPress={backToList} />
          <Request key={inboxKey(view.current)} item={view.current} onAnswered={backToList} />
        </>
      ) : (
        <>
          <Button
            label={scope?.threadTitle ?? m(msg("All threads"))}
            tone="secondary"
            onPress={() => setFilters(!filters)}
          />
          {filters ? (
            <>
              <Button label={m(msg("All threads"))} onPress={() => choose(null)} />
              {[...view.threads].map(([key, i]) => (
                <Button key={key} label={i.threadTitle} tone="text" onPress={() => choose(i)} />
              ))}
            </>
          ) : null}
          <Button
            label={history ? m(msg("Pending")) : m(msg("Answered"))}
            tone="text"
            onPress={() => setHistory(!history)}
          />
          {view.rows.map((i) => (
            <Pressable
              key={inboxKey(i)}
              onPress={() => {
                nav.push("Inbox", inboxSelection(i));
              }}
            >
              <View
                layout={{ gap: 6, padding: 12 }}
                style={{ background: theme.inputBackground, cornerRadius: 12 }}
              >
                <Text color={theme.muted} fontSize={12}>
                  {i.threadTitle} · {new Date(i.createdAt).toLocaleString()}
                </Text>
                <Text color={theme.foreground}>
                  {i.read ? "" : "● "}
                  {i.title}
                </Text>
              </View>
            </Pressable>
          ))}
          {!view.rows.length ? (
            <Text color={theme.muted}>
              {!data.loaded.length
                ? m(msg("Loading inbox…"))
                : history
                  ? m(msg("No answers yet"))
                  : m(msg("You’re caught up"))}
            </Text>
          ) : null}
        </>
      )}
    </ScrollPage>
  );
}
