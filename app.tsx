import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { definePluginApp, experimental_FollowUpComposer as FollowUpComposer, experimental_useSidebarThreads as useThreads, Markdown, useBbNavigate, useComposer, useRealtime, useRealtimeConnectionState, useRpc, useSdk, experimental_VoiceInputTextarea as VoiceTextarea } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server.ts";
import type { Hit, Version } from "./boards/history.ts";
import { cards, isBusy } from "./boards/kanban.ts";
import { byAge, isNew as isNewLine, message, SECTIONS, type Board as Stored, type Item, type Section } from "./boards/shape.ts";
import { textsFor, type Language, type Texts } from "./lang/index.ts";
import { Kanban, useView } from "./page/kanban.tsx";
import { useWholeWidth } from "./page/sidebar.ts";

const TextsContext = createContext<Texts | null>(null);
const useTexts = () => {
  const texts = useContext(TextsContext);
  if (!texts) throw new Error("language is not loaded");
  return texts;
};

function useConfig(): { language: Language } | null {
  const rpc = useRpc<typeof rpcContract>();
  const [config, setConfig] = useState<{ language: Language } | null>(null);
  const load = useCallback(() => void rpc.call("config", {}).then(setConfig, () => {}), [rpc]);
  const connection = useRealtimeConnectionState();
  useEffect(load, [load, connection]);
  useRealtime("changed", load);
  return config;
}

/** Agents write their times in UTC; the clock saves the user the sum. */
function UtcClock() {
  const now = () => new Date().toISOString().slice(11, 16);
  const [time, setTime] = useState(now);
  useEffect(() => {
    const timer = setInterval(() => setTime(now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span data-utc className="shrink-0 whitespace-nowrap text-sm tabular-nums">{time} UTC</span>;
}

const PAGE = "boards";
type Line = Item & { past: number };
type Board = Omit<Stored, "items"> & { at: number; headline: string; items: Line[] };
/** So many lines of a section stand open to view; the older ones are behind one more press. */
const SHOWN = 10;

function useBoards(): Board[] | null {
  const rpc = useRpc<typeof rpcContract>();
  const [boards, setBoards] = useState<Board[] | null>(null);
  const load = useCallback(() => void rpc.call("boards", {}).then(setBoards, () => {}), [rpc]);
  const connection = useRealtimeConnectionState();
  useEffect(load, [load, connection]);
  useRealtime("changed", load);
  return boards;
}


/** Questions you have not answered yet. */
const waiting = (items: Item[]) => items.filter((i) => i.section === "need" && !i.answer).length;

/** `asked` and `about` are the state and the headline of the line the words were meant for. */
type Draft = { option?: string | undefined; text: string; asked?: number | undefined; about?: string | undefined };
type Drafts = Record<string, Draft>;
const wordsOf = (d: Draft | undefined) => [d?.option, d?.text.trim()].filter(Boolean).join(". ");
/** The line was changed or moved after you began to write on it: the words wait until you look again. */
const outdated = (item: Item, d: Draft | undefined) => wordsOf(d) !== "" && d?.asked !== item.updatedAt;
/** Words once begun stay with the question they were begun for; only the button that keeps the answer moves them onto a changed line. */
const boundTo = (d: Draft | undefined, item: Item | undefined) => (wordsOf(d) ? { asked: d?.asked, about: d?.about } : { asked: item?.updatedAt, about: item?.text });
const BUTTON = "rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50";

/** What you have written and not sent yet; kept in this browser and shared by the board and the bar above the message box. */
type Desk = { drafts: Drafts; recording: ReadonlySet<string> };
const desks = new Map<string, Desk>();
const watchers = new Set<() => void>();
const draftsKey = (threadId: string) => `bb-board-drafts:${threadId}`;
function deskOf(threadId: string): Desk {
  let desk = desks.get(threadId);
  if (!desk) {
    let drafts: Drafts = {};
    try {
      drafts = JSON.parse(localStorage.getItem(draftsKey(threadId)) ?? "{}") as Drafts;
    } catch {}
    desks.set(threadId, (desk = { drafts, recording: new Set() }));
  }
  return desk;
}
function changeDesk(threadId: string, change: Partial<Desk>): void {
  desks.set(threadId, { ...deskOf(threadId), ...change });
  watchers.forEach((tell) => tell());
}
function updateDrafts(threadId: string, change: (old: Drafts) => Drafts): void {
  const drafts = Object.fromEntries(Object.entries(change(deskOf(threadId).drafts)).filter(([, d]) => d.option || d.text));
  localStorage.setItem(draftsKey(threadId), JSON.stringify(drafts));
  changeDesk(threadId, { drafts });
}
const watch = (tell: () => void) => {
  watchers.add(tell);
  return () => void watchers.delete(tell);
};
const useDesk = (threadId: string) => useSyncExternalStore(watch, () => deskOf(threadId));

type Writing = { drafts: Drafts; set: (id: string, draft: Draft) => void; voice: (id: string, active: boolean) => void };

function Field({ item, label, placeholder, writing }: { item: Item; label: string; placeholder: string; writing: Writing }) {
  const draft = writing.drafts[item.id] ?? { text: "" };
  return (
    <VoiceTextarea value={draft.text} onValueChange={(text) => writing.set(item.id, { ...draft, text, ...boundTo(draft, item) })} onVoiceInputActiveChange={(active) => writing.voice(item.id, active)}
      aria-label={label} placeholder={placeholder} rows={2} className="min-h-16 w-full resize-y rounded-md border border-border bg-background p-3 text-sm" />
  );
}

/** What stands behind a folded line, as plain words. */
const preview = (details: string) => details.replace(/```[\s\S]*?```/g, " ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>|]/g, "").replace(/\s+/g, " ").trim().slice(0, 300);

/** What a line said before. `at` is the state of the line: when it changes, the list is fetched again. */
function Versions({ threadId, id, at }: { threadId: string; id: string; at: string }) {
  const texts = useTexts();
  const rpc = useRpc<typeof rpcContract>();
  const [versions, setVersions] = useState<Version[] | null>(null);
  useEffect(() => {
    let live = true;
    rpc.call("history", { threadId, id }).then((v) => live && setVersions(v), () => {});
    return () => void (live = false);
  }, [rpc, threadId, id, at]);
  if (!versions) return <p className="text-sm text-muted-foreground">{texts.loading}</p>;
  if (!versions.length) return <p className="text-sm text-muted-foreground">{texts.nothingFound}</p>;
  return (
    <ol data-board-versions className="flex flex-col gap-3 border-l border-border pl-3 text-sm">
      {versions.map((v, n) => (
        <li key={`${v.at}-${n}`} className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">{texts.ago(v.at)} · {v.gone ? texts.removedFrom(texts.sections[v.section]) : texts.sections[v.section]}</span>
          <span>{v.text}</span>
          {v.answer && <span className="text-muted-foreground">{texts.youWrote(v.answer)}</span>}
          {v.details && <details><summary className="cursor-pointer text-xs text-muted-foreground">{texts.showDetails}</summary><Markdown content={v.details} /></details>}
        </li>
      ))}
    </ol>
  );
}

/** Finds lines on all boards; a hit opens to everything that is known about its line. */
function Search({ boards, title, heard }: { boards: Board[]; title: (id: string, noted: string) => string; /** The cards follow the same words. */ heard: (words: string) => void }) {
  const texts = useTexts();
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [words, setWords] = useState("");
  const [found, setFound] = useState<{ words: string; hits: Hit[] } | null>(null);
  const [open, setOpen] = useState("");
  useEffect(() => {
    if (!words.trim()) return setFound(null);
    let live = true;
    const timer = setTimeout(() => void rpc.call("find", { words }).then((hits) => live && setFound({ words, hits }), () => {}), 250);
    return () => { live = false; clearTimeout(timer); };
  }, [rpc, words]);
  return (
    <div data-board-search className="flex flex-col gap-2">
      <input type="search" value={words} maxLength={200} onChange={(e) => { setWords(e.target.value); heard(e.target.value); }} aria-label={texts.search} placeholder={texts.search} className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
      {found && found.hits.length === 0 && <p className="text-sm text-muted-foreground">{texts.nothingFound}</p>}
      {found && found.hits.length > 0 && (
        <ul className="flex flex-col gap-2">
          {found.hits.map((h) => {
            const key = `${h.board} ${h.id}`;
            return (
              <li key={key} data-board-hit={h.id} className="rounded-md border border-border">
                <button type="button" aria-expanded={open === key} onClick={() => setOpen(open === key ? "" : key)} className="flex w-full flex-col gap-1 rounded-md p-3 text-left text-sm hover:bg-muted">
                  <span className="font-medium">{h.text}</span>
                  {h.snippet && <span className="text-muted-foreground">{h.snippet}</span>}
                  <span className="text-xs text-muted-foreground">{[title(h.board, h.title), h.gone ? texts.removed : h.now ? texts.sections[h.section] : texts.earlier, texts.ago(h.at)].join(" · ")}</span>
                </button>
                {open === key && (
                  <div className="flex flex-col gap-3 p-3">
                    <Versions threadId={h.board} id={h.id} at={String(h.at)} />
                    {boards.some((b) => b.threadId === h.board) && <button type="button" className={`${BUTTON} self-start`} onClick={() => navigate.toPluginPanel(PAGE, { subPath: h.board })}>{texts.openBoard}</button>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Counts({ boards }: { boards: Board[] }) {
  const texts = useTexts();
  const rpc = useRpc<typeof rpcContract>();
  const [counts, setCounts] = useState<{ open: number; since: number | null; week: number; before: number } | null>(null);
  useEffect(() => {
    let live = true;
    rpc.call("counts", {}).then((c) => live && setCounts(c), () => {});
    return () => void (live = false);
  }, [rpc, boards]);
  return counts && <p data-board-counts className="text-sm text-muted-foreground">{texts.counts(counts.open, counts.since === null ? null : texts.ago(counts.since), counts.week, counts.before)}</p>;
}

/** A headline; open, it shows the text behind it and takes your words. New lines stand open. */
function Line({ threadId, item, isNew, read, writing }: { threadId: string; item: Line; isNew: boolean; read: () => void; writing: Writing }) {
  const texts = useTexts();
  const asks = item.section === "need";
  const [chosen, setOpen] = useState<boolean | null>(null);
  const [replying, setReplying] = useState(false);
  const [past, setPast] = useState(false);
  const { threads } = useThreads();
  const open = chosen ?? (isNew && Boolean(item.details || asks) && !item.answer);
  const draft = writing.drafts[item.id];
  return (
    <li data-board-item={item.id} data-new={isNew || undefined} className="rounded-md border border-border">
      <button type="button" aria-expanded={open} onClick={() => { setOpen(!open); if (isNew) read(); }} className="flex w-full items-start gap-2 rounded-md p-3 text-left text-sm hover:bg-muted">
        <span aria-label={isNew ? texts.newMark : undefined} role={isNew ? "img" : undefined} className={`mt-1.5 size-2 shrink-0 rounded-full ${isNew ? "bg-primary" : "bg-transparent"}`} />
        <span className="min-w-0 flex-1">
          <span className="block font-medium">{item.text}</span>
          {!open && item.details && <span data-board-preview className="line-clamp-2 pt-1 text-muted-foreground">{preview(item.details)}</span>}
        </span>
        <span className="shrink-0 text-xs text-muted-foreground">{outdated(item, draft) ? texts.lineChanged : wordsOf(draft) ? texts.hasDraft : item.section === "done" ? texts.when(item.updatedAt) : item.answer ? texts.answerSent : texts.ago(item.updatedAt)}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-3 px-3 pb-3 pl-7">
          {item.by && <p className="text-xs text-muted-foreground">{texts.writtenBy(threads.find((t) => t.id === item.by)?.displayTitle ?? item.by)}</p>}
          {item.details && <Markdown content={item.details} />}
          {item.answer && <p className="text-sm text-muted-foreground">{texts.youWrote(item.answer)}</p>}
          {outdated(item, draft) && draft && (
            <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-primary p-3 text-sm">
              <span className="min-w-0 flex-1">{texts.stale(wordsOf(draft))}</span>
              <button type="button" className={BUTTON} onClick={() => writing.set(item.id, { ...draft, option: draft.option && item.options.includes(draft.option) ? draft.option : undefined, asked: item.updatedAt, about: item.text })}>{texts.keepAnswer}</button>
              <button type="button" className={BUTTON} onClick={() => writing.set(item.id, { text: "" })}>{texts.clear}</button>
            </div>
          )}
          {asks && item.options.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {item.options.map((o) => {
                const on = draft?.option === o;
                return <button key={o} type="button" aria-pressed={on} className={`${BUTTON} ${on ? "border-primary bg-muted" : ""}`} onClick={() => writing.set(item.id, { text: draft?.text ?? "", option: on ? undefined : o, ...boundTo(draft, item) })}>{o}</button>;
              })}
            </div>
          )}
          {(asks && item.options.length === 0) || replying || draft?.text ? (
            <Field item={item} label={asks ? texts.yourAnswer : texts.yourComment} placeholder={asks ? texts.answerPlaceholder : texts.commentPlaceholder} writing={writing} />
          ) : (
            <button type="button" className="self-start text-xs text-muted-foreground underline" onClick={() => setReplying(true)}>{asks ? texts.answerInOwnWords : texts.writeOnLine}</button>
          )}
          {item.past > 0 && <button type="button" aria-expanded={past} className="self-start text-xs text-muted-foreground underline" onClick={() => setPast(!past)}>{past ? texts.hideHistory : texts.history(item.past)}</button>}
          {past && <Versions threadId={threadId} id={item.id} at={`${item.updatedAt} ${item.answer}`} />}
        </div>
      )}
    </li>
  );
}

type Fold = { closed: ReadonlySet<string>; toggle: (id: string) => void };
/** Which sections you have folded; kept in this browser. */
function useFold(threadId: string): Fold {
  const key = `bb-board-folded:${threadId}`;
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(key) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const toggle = (id: string) => {
    const next = new Set(closed);
    if (!next.delete(id)) next.add(id);
    localStorage.setItem(key, JSON.stringify([...next]));
    setClosed(next);
  };
  return { closed, toggle };
}

function SectionBox({ id, title, note, strong, fold, children }: { id: string; title: string; note?: string; strong?: boolean; fold: Fold; children: ReactNode }) {
  const open = !fold.closed.has(id);
  return (
    <section data-board-section={id} className={`rounded-lg border ${strong ? "border-primary" : "border-border"}`}>
      <h3>
        <button type="button" aria-expanded={open} onClick={() => fold.toggle(id)} className="flex w-full items-center gap-2 rounded-lg px-4 py-3 text-left text-sm font-medium hover:bg-muted">
          <svg aria-hidden viewBox="0 0 16 16" className={`size-3.5 shrink-0 text-muted-foreground ${open ? "rotate-90" : ""}`} fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round"><path d="m6 3.5 4.5 4.5L6 12.5" /></svg>
          <span className="min-w-0 flex-1">{title}</span>
          {note && <span className="shrink-0 text-xs font-normal text-muted-foreground">{note}</span>}
        </button>
      </h3>
      {open && <div className="px-4 pb-4">{children}</div>}
    </section>
  );
}

function Lines({ threadId, section, items, seenAt, read, writing, fold }: { threadId: string; section: Section; items: Line[]; seenAt: number; read: (item: Item) => void; writing: Writing; fold: Fold }) {
  const texts = useTexts();
  if (items.length === 0) return null;
  const isNew = (i: Item) => isNewLine(i, seenAt);
  const list = (some: Line[]) => <ul className="flex flex-col gap-2">{some.map((i) => <Line key={i.id} threadId={threadId} item={i} isNew={isNew(i)} read={() => read(i)} writing={writing} />)}</ul>;
  const sorted = [...items].sort(byAge);
  const [shown, older] = [sorted.slice(0, SHOWN), sorted.slice(SHOWN)];
  const fresh = items.filter(isNew).length;
  return (
    <SectionBox id={section} title={texts.sectionTitle(texts.sections[section], section === "need" ? waiting(items) : items.length)} {...(fresh ? { note: texts.newCount(fresh) } : {})} strong={section === "need" && waiting(items) > 0} fold={fold}>
      {shown.length > 0 && list(shown)}
      {older.length > 0 && <details><summary className="cursor-pointer py-1 text-xs text-muted-foreground">{texts.more(older.length)}</summary>{list(older)}</details>}
    </SectionBox>
  );
}

/** The last message a session wrote, fetched when it is looked at and again when the session moves on. */
function LastWords({ threadId, at }: { threadId: string; at: number }) {
  const sdk = useSdk();
  const [words, setWords] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    sdk.threads.output({ threadId }).then((r) => live && setWords(r.output), () => live && setWords((old) => old ?? null));
    return () => void (live = false);
  }, [sdk, threadId, at]);
  const texts = useTexts();
  if (words === undefined) return <p className="text-sm text-muted-foreground">{texts.loading}</p>;
  return words ? <div className="max-h-96 overflow-y-auto text-sm"><Markdown content={words} /></div> : <p className="text-sm text-muted-foreground">{texts.noAnswerYet}</p>;
}

type Thread = ReturnType<typeof useThreads>["threads"][number];

function Child({ thread: t }: { thread: Thread }) {
  const texts = useTexts();
  const navigate = useBbNavigate();
  const [open, setOpen] = useState(false);
  return (
    <li data-board-child={t.id}>
      <button type="button" aria-expanded={open} className="flex w-full items-center gap-2 rounded-md px-1 py-1.5 text-left text-sm hover:bg-muted" onClick={() => setOpen(!open)}>
        <span aria-hidden className={`size-2 shrink-0 rounded-full ${isBusy(t.status) ? "bg-primary" : "bg-muted-foreground/40"}`} />
        <span className="min-w-0 flex-1 truncate">{t.displayTitle}</span>
        <span className="shrink-0 text-xs text-muted-foreground">{t.hasPendingInteraction ? texts.waitingForAnswer : isBusy(t.status) ? texts.working : texts.ago(t.updatedAt)}</span>
      </button>
      {open && (
        <div className="flex flex-col gap-3 px-5 pb-3 pt-1">
          <LastWords threadId={t.id} at={t.updatedAt} />
          <button type="button" className="self-start text-xs text-muted-foreground underline" onClick={() => navigate.toThread(t.id)}>{texts.openSession}</button>
        </div>
      )}
    </li>
  );
}

function Children({ threadId, fold }: { threadId: string; fold: Fold }) {
  const texts = useTexts();
  const { threads } = useThreads();
  const children = threads.filter((t) => t.parentThreadId === threadId && !t.isArchived);
  if (children.length === 0) return null;
  const busy = children.filter((t) => isBusy(t.status));
  const rest = children.filter((t) => !isBusy(t.status)).sort((a, b) => b.updatedAt - a.updatedAt);
  const row = (t: Thread) => <Child key={t.id} thread={t} />;
  return (
    <SectionBox id="children" title={texts.childrenTitle(busy.length, children.length)} fold={fold}>
      <ul>{busy.map(row)}</ul>
      {rest.length > 0 && <details><summary className="cursor-pointer px-1 py-1 text-xs text-muted-foreground">{texts.finished(rest.length)}</summary><ul>{rest.map(row)}</ul></details>}
    </SectionBox>
  );
}

function BoardView({ board }: { board: Board }) {
  const texts = useTexts();
  const { threadId } = board;
  const rpc = useRpc<typeof rpcContract>();
  const { drafts } = useDesk(threadId);
  const fold = useFold(threadId);
  const { threads } = useThreads();
  const thread = threads.find((t) => t.id === threadId);
  const voice = useCallback((id: string, active: boolean) => {
    const recording = new Set(deskOf(threadId).recording);
    if (active) recording.add(id);
    else recording.delete(id);
    changeDesk(threadId, { recording });
  }, [threadId]);
  const writing: Writing = { drafts, set: (id, draft) => updateDrafts(threadId, (old) => ({ ...old, [id]: draft })), voice };
  const fresh = board.items.filter((i) => isNewLine(i, board.seenAt)).length;
  const read = (item: Item) => void rpc.call("seen", { threadId, at: item.updatedAt, id: item.id }).catch(() => {});
  const lines = (section: Section) => <Lines threadId={threadId} section={section} items={board.items.filter((i) => i.section === section)} seenAt={board.seenAt} read={read} writing={writing} fold={fold} />;
  return (
    <div data-board={threadId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
        <span className="min-w-0 flex-1">{thread && isBusy(thread.status) ? texts.agentWorking : texts.agentIdle} · {texts.updated(texts.ago(board.updatedAt))}</span>
        <UtcClock />
        {fresh > 0 && <button type="button" className={BUTTON} onClick={() => void rpc.call("seen", { threadId, at: Math.max(...board.items.map((i) => i.updatedAt)) }).catch(() => {})}>{texts.markAllRead(fresh)}</button>}
      </div>
      {SECTIONS.map((section) => <Fragment key={section}>{lines(section)}</Fragment>)}
      <Children threadId={threadId} fold={fold} />
      <SectionBox id="chat" title={texts.latestMessage} fold={fold}><LastWords threadId={threadId} at={thread?.updatedAt ?? 0} /></SectionBox>
    </div>
  );
}

/** Above bb's own message box: sends the answers of the board together with what stands in the box, files too. */
function AnswersBar() {
  const { scope } = useComposer();
  const threadId = scope.kind === "thread" ? scope.threadId : scope.kind === "threads" && scope.threadIds.length === 1 ? scope.threadIds[0] : undefined;
  return threadId ? <Answers key={threadId} threadId={threadId} /> : null;
}

function Answers({ threadId }: { threadId: string }) {
  const config = useConfig();
  const composer = useComposer();
  const rpc = useRpc<typeof rpcContract>();
  const { drafts, recording } = useDesk(threadId);
  const board = useBoards()?.find((b) => b.threadId === threadId);
  const [state, setState] = useState<{ sending: boolean; error: string }>({ sending: false, error: "" });
  if (!config || !board) return null;
  const texts = textsFor(config.language);
  const answers = board.items.flatMap((i) => (wordsOf(drafts[i.id]) && !outdated(i, drafts[i.id]) ? [{ id: i.id, text: i.text, words: wordsOf(drafts[i.id]), updatedAt: i.updatedAt }] : []));
  // The agent may have removed a line you were still writing on: the words are shown here and go along.
  const lost = Object.entries(drafts).flatMap(([id, d]) => (!board.items.some((i) => i.id === id) && wordsOf(d) ? [texts.removedLine(d.about ?? id, wordsOf(d))] : []));
  const held = board.items.filter((i) => outdated(i, drafts[i.id])).length;
  const count = answers.length + lost.length;
  if (count + held === 0 && !state.error) return null;
  const send = async () => {
    const sent = drafts;
    // Only these go; an answer that is held back because its question changed stays.
    const going = new Set([...answers.map((a) => a.id), ...Object.keys(drafts).filter((id) => !board.items.some((i) => i.id === id))]);
    const { text, mentions, attachments } = composer.draft;
    setState({ sending: true, error: "" });
    try {
      if (!text.trim() && attachments.length === 0) {
        // bb on the phone refuses to submit words put into an empty box, so they go without the box.
        const result = await rpc.call("send", { threadId, answers: answers.map(({ id, words, updatedAt }) => ({ id, words, updatedAt })), general: lost.join("\n") });
        updateDrafts(threadId, (old) => Object.fromEntries(Object.entries(old).filter(([id, d]) => d !== sent[id] || !going.has(id) || result.changed.includes(id))));
        setState({ sending: false, error: "" });
        return;
      }
      // This way goes past the server, so it is asked first whether the questions still stand.
      const now = (await rpc.call("boards", {})).find((b) => b.threadId === threadId);
      if (answers.some((a) => !now?.items.some((i) => i.id === a.id && i.updatedAt === a.updatedAt))) throw new Error(texts.changedMeanwhile);
      composer.insert(message(answers, lost.join("\n"), config.language), { at: "end", block: true });
      await composer.submit({ experimental_mode: "steer-if-active" });
    } catch (error) {
      composer.replace({ text, mentions, attachments });
      setState({ sending: false, error: (error instanceof Error && error.message) || texts.unknownError });
      return;
    }
    // Words typed while it was on its way stay.
    updateDrafts(threadId, (old) => Object.fromEntries(Object.entries(old).filter(([id, d]) => d !== sent[id] || !going.has(id))));
    setState({ sending: false, error: "" });
    if (answers.length) await rpc.call("answered", { threadId, answers: answers.map(({ id, words, updatedAt }) => ({ id, words, updatedAt })) }).catch(() => {});
  };
  return (
    <div data-board-answers className="flex flex-col gap-2 rounded-lg border border-primary bg-background p-3 text-sm">
      {lost.map((words) => <p key={words} className="text-muted-foreground">{words}</p>)}
      <div className="flex flex-wrap items-center gap-3">
        {count > 0 && <button type="button" className={BUTTON} disabled={state.sending || recording.size > 0} onClick={() => void send()}>{state.sending ? texts.sending : texts.sendAnswers(count)}</button>}
        {count > 0 && (composer.draft.text.trim() || composer.draft.attachments.length > 0) && <span className="text-muted-foreground">{texts.withFiles}</span>}
        {held > 0 && <span className="text-muted-foreground">{texts.held(held)}</span>}
      </div>
      {state.error && <p role="alert" className="text-destructive">{texts.notSent(state.error)}</p>}
    </div>
  );
}

function ThreadTab({ threadId }: { threadId: string }) {
  const config = useConfig();
  const board = useBoards()?.find((b) => b.threadId === threadId);
  if (!config || !board) return null;
  return (
    <TextsContext.Provider value={textsFor(config.language)}>
      <BoardView key={threadId} board={board} />
    </TextsContext.Provider>
  );
}

function Page({ subPath }: { subPath: string }) {
  const config = useConfig();
  const boards = useBoards();
  if (!config || !boards) return null;
  return (
    <TextsContext.Provider value={textsFor(config.language)}>
      <PageBody subPath={subPath} boards={boards} />
    </TextsContext.Provider>
  );
}

/** One piece of work over the cards: its board, a box to answer in, and the way into the chat. */
function WorkWindow({ id, board, close }: { id: string; board: Board | undefined; close: () => void }) {
  const texts = useTexts();
  const { threads, sections } = useThreads();
  const navigate = useBbNavigate();
  const sdk = useSdk();
  const rpc = useRpc<typeof rpcContract>();
  const frame = useRef<HTMLDivElement>(null);
  const thread = threads.find((t) => t.id === id);
  useEffect(() => {
    const before = document.activeElement;
    frame.current?.focus();
    return () => { if (before instanceof HTMLElement && before.isConnected) before.focus(); };
  }, []);
  const chip = "shrink-0 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted aria-pressed:bg-muted aria-pressed:text-foreground";
  // A board of work outside bb has no chat.
  const isThread = id.startsWith("thr_");
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 md:p-6" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div ref={frame} role="dialog" aria-modal="true" aria-label={thread?.displayTitle ?? board?.title ?? id} tabIndex={-1} data-board-window={id}
        onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) close(); }}
        className="flex h-full w-full flex-col gap-3 border border-border bg-background p-4 shadow-xl outline-none md:h-auto md:max-h-[85vh] md:max-w-2xl md:rounded-xl">
        <div className="flex shrink-0 items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-base font-medium">{thread?.displayTitle ?? (board?.title || id)}</h2>
          {board && <button type="button" className={BUTTON} aria-pressed={Boolean(board.pinned)} onClick={() => void rpc.call("pin", { threadId: id, on: !board.pinned }).catch(() => {})}>{board.pinned ? texts.unpin : texts.pin}</button>}
          {isThread && <button type="button" className={BUTTON} onClick={() => navigate.toThread(id)}>{texts.openChat}</button>}
          <button type="button" aria-label={texts.close} className={BUTTON} onClick={close}>✕</button>
        </div>
        {thread && sections.length > 0 && (
          <div role="group" aria-label={texts.groupings.section} className="flex shrink-0 flex-wrap items-center gap-0.5">
            <span className="pr-1 text-xs text-muted-foreground">{texts.section}</span>
            {[...sections.map((s) => ({ id: s.id as string | null, name: s.name })), { id: null, name: texts.noSection }].map((s) => (
              <button key={s.id ?? ""} type="button" aria-pressed={thread.sectionId === s.id} className={chip} onClick={() => void sdk.threads.update({ threadId: id, sectionId: s.id }).catch(() => {})}>{s.name}</button>
            ))}
          </div>
        )}
        <div data-board-scroll className="min-h-0 flex-1 overflow-y-auto">
          {board ? <BoardView key={id} board={board} /> : <div className="flex flex-col gap-3"><p className="text-sm text-muted-foreground">{texts.noBoardYet}</p><LastWords threadId={id} at={thread?.updatedAt ?? 0} /></div>}
        </div>
        {/* A thread outside the list (archived, hidden) can still be written to, only without files. */}
        {isThread && (
          <div className="shrink-0">
            <FollowUpComposer key={id} threadIds={[id]} projectId={thread?.projectId ?? null} environmentId={thread?.environment?.id ?? null} providerId={thread?.providerId ?? null} draftKey={id}
              placeholder={texts.messageAgent} steerable onSubmit={async (request) => void (await sdk.threads.send({ ...request, threadId: id }))} />
          </div>
        )}
      </div>
    </div>
  );
}

function PageBody({ subPath, boards }: { subPath: string; boards: Board[] }) {
  const texts = useTexts();
  const { threads, projects, sections } = useThreads();
  const navigate = useBbNavigate();
  const sdk = useSdk();
  useWholeWidth();
  const [view, change] = useView();
  const [words, setWords] = useState("");
  const open = decodeURIComponent(subPath);
  const board = boards.find((b) => b.threadId === open);
  const go = (id: string) => navigate.toPluginPanel(PAGE, { subPath: id });
  const all = cards([...threads], boards, view.scope);
  return (
    <div className="flex h-full min-h-0 flex-col gap-3 overflow-y-auto p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1"><Search boards={boards} heard={setWords} title={(id, noted) => threads.find((t) => t.id === id)?.displayTitle ?? (noted || id)} /></div>
        <span className="py-2 text-muted-foreground"><UtcClock /></span>
      </div>
      {all.length === 0 ? <p className="text-sm text-muted-foreground">{texts.noBoards}</p> : (
        <Kanban cards={all} view={view} change={change} words={words} texts={texts} open={go} move={(threadId, sectionId) => void sdk.threads.update({ threadId, sectionId }).catch(() => {})}
          sections={sections.map(({ id, name }) => ({ id, name }))} projects={projects.map(({ id, name }) => ({ id, name }))} />
      )}
      {boards.length > 0 && <Counts boards={boards} />}
      {(board || threads.some((t) => t.id === open)) && <WorkWindow key={open} id={open} board={board} close={() => go("")} />}
    </div>
  );
}

export default definePluginApp((app) => {
  // Slot titles are taken once, before `config` returns, so they stay the default language.
  const chrome = textsFor("en");
  app.slots.navPanel({ id: PAGE, path: PAGE, title: chrome.navBoards, icon: "ListTodo", component: Page });
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "fixed",
    id: "board",
    title: chrome.tabBoard,
    icon: "ListTodo",
    component: ThreadTab,
    useVisible: ({ threadId }: { threadId: string }) => useBoards()?.some((b) => b.threadId === threadId) ?? false,
  });
  app.composer.customize({ id: "answers", scopes: ["thread", "threads"], banners: [{ id: "answers", chrome: "bare", component: AnswersBar }] });
});
