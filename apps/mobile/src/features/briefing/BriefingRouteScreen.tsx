import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { inboxView, inboxKey, type InboxItem } from "@t3tools/client-runtime/briefing";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { SelectableMarkdownText } from "../../native/SelectableMarkdownText";
import { useMarkdownImageSource } from "../../native/useMarkdownImageSource";
import { inboxAtom, inboxHistoryAtom } from "../../state/inbox";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMarkdownPreviewStyles } from "../files/FileMarkdownPreview";
import { useOpenPullRequestReference } from "../pull-requests/useOpenPullRequestReference";
import { ThreadHtmlRender } from "../threads/HtmlRenderWebView";
import { useOpenThread } from "../threads/thread-inspector-navigation";

function Request({ item }: { item: InboxItem }) {
  const gt = useGT();
  const { id, environmentId, threadId } = item;
  const styles = useMarkdownPreviewStyles();
  const openPR = useOpenPullRequestReference();
  const discuss = useOpenThread();
  const resolveImageSource = useMarkdownImageSource({
    environmentId,
    threadId,
    workspaceRoot: null,
  });
  const [width, setWidth] = useState(0);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const canSend = useAtomValue(serverEnvironment.briefingAnswerAsk.permissionAtom(environmentId));
  const canRead = useAtomValue(serverEnvironment.briefingRead.permissionAtom(environmentId));
  const read = useAtomCommand(serverEnvironment.briefingRead);
  const send = useAtomCommand(serverEnvironment.briefingAnswerAsk);
  const mark = useEffectEvent(() => void read({ environmentId, input: { id } }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize the read receipt with the other clients
  useEffect(() => {
    if (canRead && !item.read) mark();
  }, [canRead, item.read]);
  const answer = async (value: string) => {
    if (!canSend || sending || !value.trim()) return;
    setSending(true);
    const result = await send({ environmentId, input: { id, answer: value.trim() } });
    setFailed(result._tag !== "Success");
    setSending(false);
  };
  return (
    <View className="gap-4" onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      <View className="flex-row items-center gap-3">
        <Text className="flex-1 font-t3-medium text-foreground-muted" numberOfLines={1}>
          {item.threadTitle}
        </Text>
        <Button
          label={gt`Discuss`}
          tone="secondary"
          onPress={() => discuss({ environmentId, threadId })}
        />
      </View>
      <Text className="font-t3-medium text-xl text-foreground">{item.title}</Text>
      <SelectableMarkdownText
        markdown={item.content}
        textStyle={styles.nativeTextStyle}
        resolveImageSource={resolveImageSource}
        onLinkPress={(href) => {
          if (!openPR(href)) void tryOpenWebLink(href, "markdown-link");
        }}
      />
      {item.htmlRender && width > 0 ? (
        <ThreadHtmlRender
          environmentId={environmentId}
          threadId={threadId}
          citeItemId={undefined}
          frameWidth={width}
          render={item.htmlRender}
          iconColor={styles.nativeTextStyle.color}
        />
      ) : null}
      {item.status === "answered" ? (
        <View className="gap-2 rounded-xl bg-card p-3">
          <Text className="text-foreground-muted">
            {item.deliveredAt ? gt`Sent to thread` : gt`Queued for thread`}
          </Text>
          <Text className="text-foreground">{item.answer}</Text>
        </View>
      ) : (
        <View className="gap-2">
          {item.choices?.map((choice) => (
            <Button
              key={choice}
              fullWidth
              label={item.recommended === choice ? gt`${{ choice }} (recommended)` : choice}
              tone={item.recommended === choice ? "primary" : "secondary"}
              disabled={!canSend || sending}
              onPress={() => void answer(choice)}
            />
          ))}
          <TextInput
            className="min-h-14 rounded-xl border border-border p-3 text-foreground"
            editable={canSend && !sending}
            placeholder={item.choices?.length ? gt`Other…` : gt`Your answer`}
            multiline
            value={draft}
            onChangeText={setDraft}
          />
          <Button
            fullWidth
            label={gt`Send answer`}
            disabled={!canSend || sending || !draft.trim()}
            onPress={() => void answer(draft)}
          />
          {failed ? (
            <Text className="text-foreground">{gt`Could not send your answer. Check that the request is still open.`}</Text>
          ) : null}
        </View>
      )}
    </View>
  );
}

export function BriefingRouteScreen({
  route,
}: StaticScreenProps<{ requestId?: string } | undefined>) {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const [history, setHistory] = useState(false);
  const data = useAtomValue(history ? inboxHistoryAtom : inboxAtom);
  const requestId = route.params?.requestId;
  const [selected, select] = useState<string | null | undefined>(undefined);
  const linked =
    selected === undefined && requestId
      ? data.items.find((i) => i.id === "ask:" + requestId)
      : undefined;
  const selection = linked ? inboxKey(linked) : (selected ?? null);
  const [scope, setScope] = useState<InboxItem | null>(null);
  const { rows, current, pending } = inboxView(data.items, scope, history, selection);
  const [filters, setFilters] = useState(false);
  const threads = new Map(data.items.map((i) => [scopedThreadKey(i), i]));
  const pick = (i: InboxItem | null) => {
    setScope(i);
    select(null);
    setFilters(false);
  };
  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={current ? gt`Request` : gt`Inbox (${{ pending }})`}
        onBack={() => {
          if (current) select(null);
          else navigation.goBack();
        }}
      />
      <ScreenScrollView
        key={current ? inboxKey(current) : "list"}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        className="flex-1"
        contentContainerClassName="gap-3 px-4 pt-3"
        contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
      >
        {data.failed.length > 0 ? (
          <Text className="text-foreground">{gt`Some inboxes couldn’t be loaded.`}</Text>
        ) : null}
        {current ? (
          <Request item={current} />
        ) : (
          <>
            <View className="flex-row items-center justify-between gap-2">
              <Pressable
                accessibilityRole="button"
                className="flex-1 py-3"
                onPress={() => setFilters(!filters)}
              >
                <Text className="font-t3-medium text-foreground" numberOfLines={1}>
                  {scope?.threadTitle ?? gt`All threads`} ⌄
                </Text>
              </Pressable>
              <Button
                tone="secondary"
                label={history ? gt`Pending` : gt`Answered`}
                onPress={() => {
                  setHistory(!history);
                  select(null);
                }}
              />
            </View>
            {filters ? (
              <View className="gap-2">
                <Button label={gt`All threads`} onPress={() => pick(null)} />
                {[...threads].map(([key, i]) => (
                  <Button
                    key={key}
                    tone="secondary"
                    label={i.threadTitle}
                    onPress={() => pick(i)}
                  />
                ))}
              </View>
            ) : (
              rows.map((i) => (
                <Pressable
                  accessibilityRole="button"
                  key={inboxKey(i)}
                  onPress={() => select(inboxKey(i))}
                  className="gap-2 rounded-xl border border-border bg-card p-4"
                >
                  <View className="flex-row items-center gap-2">
                    {!i.read ? <View className="size-2 rounded-full bg-primary" /> : null}
                    <Text className="flex-1 text-foreground-muted text-xs" numberOfLines={1}>
                      {i.threadTitle}
                    </Text>
                    <Text className="text-foreground-muted text-xs">
                      {new Date(i.createdAt).toLocaleString()}
                    </Text>
                  </View>
                  <Text className="font-t3-medium text-base text-foreground">{i.title}</Text>
                </Pressable>
              ))
            )}
            {!rows.length && !filters ? (
              <Text className="text-foreground-muted">
                {!data.loaded.length
                  ? gt`Loading inbox…`
                  : history
                    ? gt`No answers yet`
                    : gt`You’re caught up`}
              </Text>
            ) : null}
          </>
        )}
      </ScreenScrollView>
    </View>
  );
}
