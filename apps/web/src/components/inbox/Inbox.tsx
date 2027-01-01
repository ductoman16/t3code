import { useAtomValue } from "@effect/atom-react";
import {
  inboxView,
  inboxKey,
  inboxSelection,
  type InboxSelection,
  type InboxItem,
} from "@t3tools/client-runtime/inbox";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { ArrowLeftIcon, HistoryIcon, InboxIcon, MessageCircleIcon, SendIcon } from "lucide-react";
import { useState, useEffect, useEffectEvent } from "react";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { inboxAtom, inboxHistoryAtom } from "../../state/inbox";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "~/textDirection";
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from "../ui/select";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import ChatMarkdown from "../ChatMarkdown";
import { HtmlRenderFrame } from "../chat/HtmlRenderFrame";
import { useInboxNotifications } from "./useInboxNotifications";

function Request({ item, discuss }: { item: InboxItem; discuss: () => void }) {
  const gt = useGT();
  const { environmentId, id } = item;
  const threadRef = scopeThreadRef(environmentId, item.threadId);
  const canAnswer = useAtomValue(serverEnvironment.inboxAnswer.permissionAtom(environmentId));
  const canRead = useAtomValue(serverEnvironment.inboxRead.permissionAtom(environmentId));
  const read = useAtomCommand(serverEnvironment.inboxRead);
  const send = useAtomCommand(serverEnvironment.inboxAnswer);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const mark = useEffectEvent(() => void read({ environmentId, input: { id } }));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- record opening this request on the server for the other clients
  useEffect(() => {
    if (canRead && !item.read) mark();
  }, [canRead, item.read]);
  async function answer(value: string) {
    if (!canAnswer || sending || !value.trim()) return;
    setSending(true);
    const result = await send({ environmentId, input: { id, answer: value.trim() } });
    setFailed(result._tag !== "Success");
    setSending(false);
  }
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4 break-words p-4 sm:p-6">
      <div className="flex items-center gap-2 text-muted-foreground text-xs">
        <span dir={textDirection(item.threadTitle)} className="min-w-0 flex-1 truncate">
          {item.threadTitle}
        </span>
        <Button size="compact" variant="ghost" onClick={discuss}>
          <MessageCircleIcon />
          {gt`Discuss`}
        </Button>
      </div>
      <h2 dir={textDirection(item.title)} className="font-semibold text-xl tracking-tight">
        {item.title}
      </h2>
      <ChatMarkdown
        text={item.content}
        cwd={undefined}
        environmentId={environmentId}
        threadRef={threadRef}
        pullRequestPanelRef={threadRef}
        onOpenThreadPanel={discuss}
      />
      {item.htmlRender && (
        <HtmlRenderFrame
          environmentId={environmentId}
          threadRef={threadRef}
          htmlRender={item.htmlRender}
        />
      )}
      {item.status === "answered" ? (
        <div className="whitespace-pre-wrap rounded-lg bg-muted p-3 text-sm">
          <b>{item.deliveredAt ? gt`Sent to thread` : gt`Queued for thread`}</b>
          <p>{item.answer}</p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {item.choices?.map((choice) => (
              <Button
                key={choice}
                className="h-auto max-w-full flex-wrap whitespace-normal break-words"
                disabled={sending || !canAnswer}
                variant={item.recommended === choice ? "default" : "outline"}
                onClick={() => void answer(choice)}
              >
                {choice}
                {choice === item.recommended && <span className="text-xs">{gt`Recommended`}</span>}
              </Button>
            ))}
          </div>
          <form
            className="flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void answer(draft);
            }}
          >
            <Textarea
              rows={2}
              placeholder={item.choices?.length ? gt`Other…` : gt`Your answer`}
              value={draft}
              disabled={!canAnswer || sending}
              onChange={(e) => setDraft(e.currentTarget.value)}
              aria-label={gt`Your answer`}
            />
            <Button
              type="submit"
              size="icon"
              aria-label={gt`Send answer`}
              disabled={!canAnswer || sending || !draft.trim()}
            >
              <SendIcon />
            </Button>
          </form>
          {failed && (
            <p role="alert">{gt`Could not send your answer. Check that the request is still open.`}</p>
          )}
        </>
      )}
    </div>
  );
}

export function Inbox({
  currentThread,
  onDiscuss,
}: {
  currentThread: ScopedThreadRef | null;
  onDiscuss: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [history, setHistory] = useState(false);
  const data = useAtomValue(open && history ? inboxHistoryAtom : inboxAtom);
  const [selected, select] = useState<InboxSelection | null>(null);
  const [scope, setScope] = useState<InboxItem | null>(null);
  const wide = useMediaQuery("sm");
  function showList(nextScope: InboxItem | null, nextHistory: boolean, item?: InboxItem) {
    setScope(nextScope);
    setHistory(nextHistory);
    // Answered rows arrive after switching subscriptions. Pick from the visible rows.
    const first =
      item ??
      (wide && !nextHistory ? inboxView(data.items, nextScope, false, null).rows[0] : undefined);
    select(first ? inboxSelection(first) : null);
  }
  function show(item?: InboxItem) {
    showList(null, false, item);
    setOpen(true);
  }
  useInboxNotifications(show);
  const {
    rows,
    pending,
    threads,
    current: chosen,
  } = inboxView(data.items, scope, history, selected);
  const current = chosen ?? (wide && history ? rows[0] : undefined);
  const active = scope ? scopedThreadKey(scope) : "";
  const options = [
    { value: "", label: gt`All threads` },
    ...[...threads].map(([value, i]) => ({
      value,
      label:
        currentThread && scopedThreadKey(currentThread) === value ? gt`This thread` : i.threadTitle,
    })),
  ];
  if (!data.connected.length) return null;
  return (
    <>
      <Button variant="ghost" onClick={() => show()}>
        <InboxIcon />
        {gt`Inbox`}{" "}
        {data.openCount > 0 && (
          <span className="rounded bg-primary px-1.5 text-primary-foreground text-xs">
            {data.openCount}
          </span>
        )}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup
          className="flex h-[min(42rem,90dvh)] w-full max-w-4xl flex-col overflow-hidden"
          bottomStickOnMobile={false}
        >
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 pe-12">
            <DialogTitle>
              {gt`Inbox`} · {pending}
            </DialogTitle>
            <Select
              items={options}
              value={active}
              onValueChange={(value) => showList(threads.get(value ?? "") ?? null, history)}
            >
              <SelectTrigger
                aria-label={gt`Filter by thread`}
                className="min-w-20 flex-1"
                size="sm"
              >
                <SelectValue dir={textDirection(scope?.threadTitle ?? "")} />
              </SelectTrigger>
              <SelectPopup>
                {options.map(({ value, label }) => (
                  <SelectItem key={value} value={value}>
                    <span dir={textDirection(label)}>{label}</span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button
              size="compact"
              aria-label={history ? gt`Pending` : gt`Answered`}
              variant={history ? "secondary" : "ghost"}
              onClick={() => {
                showList(scope, !history);
              }}
            >
              <HistoryIcon />
              <span className="hidden sm:inline">{history ? gt`Pending` : gt`Answered`}</span>
            </Button>
          </div>
          {data.failed.length > 0 && (
            <p role="alert" className="p-3 text-sm">{gt`Some inboxes couldn’t be loaded.`}</p>
          )}
          <div className="flex min-h-0 flex-1">
            <div
              className={`overflow-auto border-e bg-muted/25 p-2 sm:w-72 ${current ? "hidden sm:block" : "w-full"}`}
            >
              {rows.map((i) => (
                <button
                  type="button"
                  key={inboxKey(i)}
                  aria-current={i === current}
                  className="mb-1 flex w-full flex-col gap-1 rounded-lg p-3 text-start text-sm hover:bg-muted aria-current:bg-accent"
                  onClick={() => select(inboxSelection(i))}
                >
                  <span className="flex w-full items-center gap-2 text-muted-foreground text-xs">
                    {!i.read && <span className="size-2 rounded-full bg-primary" />}
                    <span dir={textDirection(i.threadTitle)} className="min-w-0 flex-1 truncate">
                      {i.threadTitle}
                    </span>
                    <time dateTime={i.createdAt}>{new Date(i.createdAt).toLocaleDateString()}</time>
                  </span>
                  <span dir={textDirection(i.title)} className="line-clamp-2 font-medium">
                    {i.title}
                  </span>
                </button>
              ))}
              {!rows.length && (
                <p className="p-3 text-muted-foreground text-sm">
                  {!data.loaded.length
                    ? gt`Loading inbox…`
                    : history
                      ? gt`No answers yet`
                      : gt`You’re caught up`}
                </p>
              )}
            </div>
            {current ? (
              <div className="min-w-0 flex-1 overflow-auto" key={inboxKey(current)}>
                <div className="px-3 pt-2 sm:hidden">
                  <Button variant="ghost" size="compact" onClick={() => select(null)}>
                    <ArrowLeftIcon />
                    {gt`All requests`}
                  </Button>
                </div>
                <Request
                  item={current}
                  discuss={() => {
                    setOpen(false);
                    onDiscuss(scopeThreadRef(current.environmentId, current.threadId));
                  }}
                />
              </div>
            ) : (
              <div className="hidden flex-1 place-content-center text-muted-foreground text-sm sm:grid">
                {rows.length ? gt`Select a request` : <InboxIcon />}
              </div>
            )}
          </div>
        </DialogPopup>
      </Dialog>
    </>
  );
}
