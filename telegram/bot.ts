import { PluginCliError, cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { textsFor } from "../lang/index.ts";
import type { Answered, Hit, Version } from "../boards/history.ts";
import { clean, readAsk, type Ask } from "./ask.ts";
import { createCore, MIGRATIONS, NOTE, print, sleep, why, type Row, type Settings, type Source } from "./core.ts";
import { limitsReader } from "./limits.ts";
import { ownNames } from "./names.ts";
import { answerText, parts, type Head } from "./view.ts";

const ALL_TEXTS = (["en", "ru"] as const).map((l) => textsFor(l).telegram);

/** The part that knows bb: its permission requests and questions, its threads, its boards. The bot is `core.ts`. */

/** The tests go faster. */
export const pace = { board: 15_000, sweep: 30_000, cache: 10_000 };

/** What a board looks like, as far as it is used here. */
interface Board { threadId: string; title: string; goal: string; updatedAt: number; seenAt: number; pinned?: number; at?: number; headline?: string; items: { id: string; section: string; text: string; details: string; options: string[]; answer: string; updatedAt: number; readAt?: number | undefined; by?: string | undefined }[] }
const WORKING = ["active", "starting", "stopping"];
/** Boards of work outside bb have names of their own. */
const isThread = (id: string) => id.startsWith("thr_");

/** The last paragraph ends with a question mark. */
export const endsAsking = (text: string): boolean => /\?["'»”*_`)\s]*$/.test(text);

const gone = (error: unknown) => (error as { status?: number } | null)?.status === 404;

/** A file that bb keeps for a message. */
export interface Attached { type: "localImage" | "localFile"; path: string; name: string; mimeType?: string; sizeBytes: number }

export interface BoardApi {
  boards(): Promise<Board[]>;
  send(input: { threadId: string; answers: { id: string; words: string; updatedAt: number }[]; general?: string; files?: Attached[] }): Promise<{ changed: string[] }>;
  /** Begins a thread with a board of its own; resolves to its id. */
  create(input: { projectId: string; providerId?: string; model?: string; reasoningLevel?: string; text: string; files: Attached[] }): Promise<string>;
  /** Makes a folder and a project on it. `existed`: the folder was there already. */
  project(name: string): Promise<{ id: string; existed: boolean }>;
  /** Where these folders are made, as the user reads it. */
  projectsIn(): Promise<string>;
  /** There is a file for it, also when it cannot be read now. */
  has(threadId: string): boolean;
  history(threadId: string, id: string): Version[];
  /** `tidy` goes over every text before a piece of it is cut out. */
  find(words: string, tidy: (text: string) => string): Hit[];
  /** What the user wrote on lines, the newest first. */
  answers(): Answered[];
  counts(): Promise<{ open: number; since: number | null; week: number; before: number }>;
  rename(input: { threadId: string; title: string }): Promise<unknown>;
  archive(input: { threadId: string; on: boolean }): Promise<unknown>;
  pin(input: { threadId: string; on: boolean }): Promise<unknown>;
  seen(input: { threadId: string; at: number; id?: string }): Promise<unknown>;
}

export interface BotDeps {
  boards: BoardApi;
  settings(): Promise<Settings>;
  language(): "en" | "ru";
  userName(): string;
  setLinked(on: boolean): void;
  /** The plugin's own folder. `api-token` is created here. */
  directory: string;
  /** Called when settings change, so the menu button can follow the address. */
  listen?(fn: () => void): void;
  /**
   * The board commands, registered on the same `bb` command.
   * The host allows one command per plugin, so `ask` lives beside `show`.
   */
  boardCommands?: Record<string, any>;
  /** Top-level help when the board commands are included. */
  summary?: string;
}

/** Called once from the plugin. Registers no settings of its own. */
export async function startBot(bb: BbPluginApi, deps: BotDeps) {
  const db = bb.storage.database();
  bb.storage.migrate(db, MIGRATIONS);
  const texts = () => textsFor(deps.language()).telegram;
  const nameOf = () => {
    const name = deps.userName().trim() || "the user";
    return { name, Name: name === "the user" ? "The user" : name };
  };
  /** Requests on their way to Telegram: thread by interaction, with the time to send. */
  const waiting = new Map<string, { threadId: string; due: number }>();
  const sending = new Set<string>();

  async function headOf(threadId: string): Promise<Head> {
    const thread = await bb.sdk.threads.get({ threadId });
    let place = thread.providerId;
    try {
      if (thread.environmentId) {
        const environment = await bb.sdk.environments.get({ environmentId: thread.environmentId });
        const host = environment.hostId ? await bb.sdk.hosts.get({ hostId: environment.hostId }) : null;
        if (host) place = `${host.name}, ${thread.providerId}`;
      }
    } catch (error) {
      bb.log.warn(`${threadId}: no machine name, ${why(error)}`);
    }
    return { title: thread.title ?? thread.titleFallback ?? texts().untitled, place, link: await linkOf(threadId) };
  }

  async function linkOf(threadId: string): Promise<string | null> {
    const { bbUrl } = await deps.settings();
    return bbUrl && isThread(threadId) ? `${bbUrl.replace(/\/$/, "")}/threads/${threadId}` : null;
  }

  /** The started item behind a permission request: files, arguments. */
  async function itemsOf(threadId: string, itemId: string | undefined): Promise<Record<string, any>[]> {
    if (!itemId) return [];
    const found: Record<string, any>[] = [];
    // An agent may have started much since, and an item can be told twice: the search ends with the turn it belongs to, or with the thread.
    let turn: string | undefined;
    for (let page = 0, beforeSeq: number | undefined; ; page++) {
      // Not to the end: then nobody can say that this is all of it, and there is no yes.
      if (page === 40) return [];
      const events: any[] = await bb.sdk.threads.events.list({ threadId, types: ["item/started"], order: "desc", limit: "100", ...(beforeSeq === undefined ? {} : { beforeSeq }) });
      for (const e of events) if (e.data?.item?.id === itemId) {
        found.push(e.data.item);
        turn = e.scope?.turnId;
      }
      if (turn !== undefined && events.at(-1)?.scope?.turnId !== turn) break;
      beforeSeq = events.at(-1)?.seq;
      if (events.length < 100 || beforeSeq === undefined) break;
    }
    return found.reverse();
  }

  const message = (threadId: string, text: string) => bb.sdk.threads.send({ threadId, mode: "auto", input: [{ type: "text", mentions: [], text }] } as any);
  const stale = async (threadId: string): Promise<string | null> => {
    const copy = texts();
    try {
      return ((await bb.sdk.threads.get({ threadId })) as any).archivedAt ? copy.archived : null;
    } catch (error) {
      if (gone(error)) return copy.threadGone;
      throw error;
    }
  };

  /** What bb says about a request that no longer waits. */
  function outcomeOf(row: Row, interaction: any): string {
    const copy = texts();
    if (interaction.status === "interrupted") return copy.stoppedWaiting;
    const { resolution } = interaction;
    const ask = JSON.parse(row.ask) as Ask;
    if (resolution?.decision) return resolution.decision === "deny" ? copy.answeredInBbNo : copy.answeredInBbYes;
    if (resolution?.kind === "user_answer" && ask.type === "question") return copy.answeredInBbWith(ask.questions.map((q) => answerText(q, resolution.answers[q.id], copy)).join("; "));
    return copy.answeredInBb;
  }

  /** Permission requests and questions bb itself waits for. */
  const requests: Source = {
    prefix: "",
    async deliver(row, reply) {
      const target = { threadId: row.thread, interactionId: row.interaction };
      if (reply!.via === "resolve") await bb.sdk.threads.interactions.resolve({ ...target, resolution: reply!.value as any });
      else await bb.sdk.threads.interactions.respond({ ...target, value: reply!.value as any });
    },
    async same(row) {
      const shown = (JSON.parse(row.head) as Head).print;
      const now: any = await bb.sdk.threads.interactions.get({ threadId: row.thread, interactionId: row.interaction });
      // One that no longer waits is for `look` to tell.
      if (now.status !== "pending") return true;
      const items = await itemsOf(row.thread, now.payload.subject?.itemId);
      // Read again too: an older version of this plugin may have shown less, or allowed what this one does not.
      return shown === print(now.payload, items) && ALL_TEXTS.some((t) => JSON.stringify(readAsk(now, items, t)) === row.ask);
    },
    async look(row) {
      try {
        const now: any = await bb.sdk.threads.interactions.get({ threadId: row.thread, interactionId: row.interaction });
        return now.status === "pending" || now.status === "resolving" ? null : outcomeOf(row, now);
      } catch (error) {
        if (gone(error)) return texts().threadGone;
        throw error;
      }
    },
    tell: async (row, text) => void (await message(row.thread, text)),
  };

  /** Lines of a board: the board carries the words to its agent and notes them at the line. */
  const boardLines: Source = {
    prefix: "board:",
    async deliver(row, _reply, words) {
      const [, threadId, id, updatedAt] = row.interaction.split(":");
      // Answered on the board a moment ago: that answer counts, the card only had no time to close.
      const line = (await readBoards())?.find((b) => b.threadId === threadId)?.items.find((i) => i.id === id && i.updatedAt === Number(updatedAt));
      if (line?.answer && line.answer !== words) return texts().settledOnBoard;
      const result = await deps.boards.send({ threadId: threadId!, answers: [{ id: id!, words, updatedAt: Number(updatedAt) }] });
      if (result.changed.length) return texts().questionChanged;
    },
    look: async (row) => (isThread(row.thread) ? stale(row.thread) : null),
  };

  /** The user's own words to a line, written in the chat. They are never lost: when the line has changed, they go with its old text. */
  const notes: Source = {
    prefix: NOTE,
    async deliver(row, _reply, words) {
      const [, threadId, id, updatedAt] = row.interaction.split(":");
      const { changed } = await deps.boards.send({ threadId: threadId!, answers: [{ id: id!, words, updatedAt: Number(updatedAt) }] });
      if (!changed.length) return;
      const about = parts((JSON.parse(row.ask) as Extract<Ask, { type: "question" }>).questions[0]!.prompt).title;
      await deps.boards.send({ threadId: threadId!, answers: [], general: texts().oldLine(id!, about, words) });
    },
    look: async (row) => (isThread(row.thread) ? stale(row.thread) : null),
  };

  const limits = limitsReader(bb, async () => (await deps.settings()).agentNames);

  const core = createCore({
    db, kv: bb.storage.kv, log: bb.log, settings: () => deps.settings(), texts, language: () => deps.language(), userName: () => deps.userName(), setLinked: (on) => deps.setLinked(on), directory: deps.directory,
    sources: [requests, boardLines, notes],
    hear: async (file) => (await bb.sdk.system.transcribeVoice({ file })).text,
    carry: async (threadId, text) => void (await message(threadId, text)),
    stale, headOf, ready: sweep,
    app: { attach, answers: () => deps.boards.answers(), state: async (body) => ({ ...(await appBoards(body?.board)), ...(body?.limits === true ? { limits: limits() } : {}) }), calls: { send: appSend, write: appWrite, choices: appChoices, levels: appLevels, project: appProject, create: appCreate,
      rename: (body) => deps.boards.rename({ threadId: body.board, title: body.title }),
      archive: (body) => deps.boards.archive({ threadId: body.board, on: true }),
      // Named otherwise than the open board: taking a thread out of the archive does not mean that the user has read it.
      history: async (body) => (typeof body.board === "string" && typeof body.line === "string" ? deps.boards.history(body.board, body.line) : []).map((v) => ({ at: v.at, section: v.section, gone: v.gone, text: clean(v.text), details: clean(v.details), answer: clean(v.answer) })),
      find: async (body) => deps.boards.find(String(body.words ?? "").slice(0, 200), clean),
      pin: (body) => deps.boards.pin({ threadId: body.pin, on: body.on === true }),
      restore: (body) => deps.boards.archive({ threadId: body.thread, on: false }),
      seen: (body) => deps.boards.seen({ threadId: body.board, at: body.at, ...(typeof body.line === "string" ? { id: body.line } : {}) }) } },
  });

  /** Sends one request, unless it was answered in the meantime. */
  async function announce(threadId: string, interactionId: string): Promise<void> {
    if (!(await core.ready()) || sending.has(interactionId) || core.isKnown(interactionId)) return;
    sending.add(interactionId);
    try {
      const interaction: any = await bb.sdk.threads.interactions.get({ threadId, interactionId });
      if (interaction.status !== "pending") return;
      const [head, items] = await Promise.all([headOf(threadId), itemsOf(threadId, interaction.payload.subject?.itemId)]);
      const copy = texts();
      const ask = readAsk(interaction, items, copy);
      // The agent's own words about what it wants to do; no model writes for it.
      const reason = interaction.payload.reason ?? interaction.payload.data?.reason;
      await core.post(threadId, interactionId, { ...head, print: print(interaction.payload, items) }, ask, ask.type === "approval" && reason ? clean(String(reason)) : null);
    } catch (error) {
      if (core.alive() && !gone(error)) bb.log.warn(`${interactionId}: not sent, ${why(error)}`);
    } finally {
      sending.delete(interactionId);
    }
  }

  async function enqueue(thread: { id: string; parentThreadId: string | null }, interaction: { id: string; createdAt: number }): Promise<void> {
    if (core.isKnown(interaction.id) || waiting.has(interaction.id)) return;
    const delay = thread.parentThreadId === null ? 0 : (Number((await deps.settings()).childDelay) || 0) * 1000;
    waiting.set(interaction.id, { threadId: thread.id, due: interaction.createdAt + delay });
    await flush();
  }

  async function flush(): Promise<void> {
    if (!(await core.ready())) return;
    for (const [id, { threadId, due }] of waiting) {
      if (due > Date.now()) continue;
      waiting.delete(id);
      void announce(threadId, id);
    }
  }

  /** Finds requests whose event was missed: a reload, no network, no owner yet. */
  async function sweep(): Promise<void> {
    for (let offset = 0; ; offset += 200) {
      const page: any[] = (await bb.sdk.threads.list({ limit: 200, offset, includeHidden: true, archived: false })) as any;
      for (const thread of page) {
        if (!thread.hasPendingInteraction) continue;
        const list: any = await bb.sdk.threads.interactions.list({ threadId: thread.id });
        for (const one of list.interactions ?? list) if (one.status === "pending") await enqueue(thread, one);
      }
      if (page.length < 200) return;
    }
  }

  // Questions written in the chat: the agent is told to ask with its command

  /** One reminder until the user writes to the thread again. */
  async function remind(threadId: string, at: number): Promise<void> {
    const agent = texts().agent;
    const events: any[] = await bb.sdk.threads.events.list({ threadId, types: ["client/turn/requested"], order: "desc", limit: "30" });
    for (const { data, createdAt } of events) {
      const text = (data?.input ?? []).map((p: any) => (p.type === "text" ? p.text : "")).join("\n") as string;
      if (text.startsWith(agent.mark)) return;
      if (data?.initiator !== "user" || / answered (?:your permission request )?in Telegram\./.test(text.split("\n")[0]!)) continue;
      if (createdAt > at) return;
      break;
    }
    const thread: any = await bb.sdk.threads.get({ threadId });
    if (!core.alive() || thread.status !== "idle" || thread.archivedAt) return;
    await message(threadId, agent.reminder(nameOf().name));
  }

  async function reminders(): Promise<void> {
    for (const { thread, at } of db.prepare("SELECT thread, at FROM endings WHERE due <= ?").all(Date.now()) as { thread: string; at: number }[]) {
      const over = () => db.prepare("DELETE FROM endings WHERE thread = ? AND at = ?").run(thread, at);
      try {
        await remind(thread, at);
        over();
      } catch (error) {
        if (gone(error)) { over(); continue; }
        bb.log.warn(`${thread}: not reminded, ${why(error)}`);
        db.prepare("UPDATE endings SET tries = tries + 1, due = ? WHERE thread = ?").run(Date.now() + 30_000, thread);
        db.prepare("DELETE FROM endings WHERE thread = ? AND tries >= 5").run(thread);
      }
    }
  }

  // Questions on the board of a thread (section need)

  let boardAt = 0;

  /** Null: the boards could not be read. Then nothing is known, so nothing is closed. */
  const readBoards = async (): Promise<Board[] | null> => {
    try {
      const all = await deps.boards.boards();
      return Array.isArray(all) ? all : null;
    } catch (error) {
      bb.log.warn(why(error));
      return null;
    }
  };

  async function boards(): Promise<void> {
    if (!(await core.ready()) || Date.now() - boardAt < pace.board) return;
    boardAt = Date.now();
    const { chatDelay } = await deps.settings();
    const all = await readBoards();
    if (!all || !core.alive()) return;
    const copy = texts();
    const needs = all.flatMap((b) => b.items.filter((i) => i.section === "need" && !i.answer).map((i) => ({ ...i, threadId: b.threadId, board: b.title, key: `board:${b.threadId}:${i.id}:` })));
    for (const row of core.openRows().filter((r) => r.interaction.startsWith("board:"))) {
      const now = needs.find((i) => row.interaction.startsWith(i.key));
      const q = (JSON.parse(row.ask) as Extract<Ask, { type: "question" }>).questions[0]!;
      const same = now && q.prompt === boardPrompt(now) && JSON.stringify(q.options.map((o) => o.label)) === JSON.stringify(now.options.map(clean));
      // A button must not answer other words than those it was sent with, so a changed question is a new card in the same message.
      if (!now && !all.some((b) => b.threadId === row.thread) && deps.boards.has(row.thread)) continue;
      if (!now) await core.close(row, copy.settledOnBoard);
      else if (!same && !core.isKnown(now.key + now.updatedAt)) await core.change(row, now.key + now.updatedAt, boardAsk(now), undefined, await writerOf(now.by));
    }
    for (const item of needs) {
      if (Date.now() - item.updatedAt < (Number(chatDelay) || 0) * 1000 || core.isKnown(item.key + item.updatedAt)) continue;
      if (core.openRows().some((row) => row.interaction.startsWith(item.key))) continue;
      let head: Head = { title: item.board || item.threadId, place: copy.placeBoard, link: null };
      if (isThread(item.threadId)) {
        const thread: any = await bb.sdk.threads.get({ threadId: item.threadId }).catch(() => null);
        if (!thread || thread.archivedAt) continue;
        head = await headOf(item.threadId);
      }
      const asker = await writerOf(item.by);
      await core.post(item.threadId, item.key + item.updatedAt, { ...head, ...(asker ? { asker } : {}) }, boardAsk(item));
    }
  }

  /** The thread that wrote a line onto the board of another one. */
  const writerOf = async (by: string | undefined) => (by ? { id: by, title: (await headOf(by).catch(() => null))?.title ?? by } : undefined);

  /** The user wants to answer a line in the chat. False: the line is gone. */
  async function appWrite(body: any): Promise<boolean> {
    const board = (await readBoards())?.find((b) => b.threadId === body.board), item = board?.items.find((i) => i.id === body.line && (body.updatedAt === undefined || i.updatedAt === body.updatedAt));
    if (!board || !item) return false;
    const key = `${board.threadId}:${item.id}:${item.updatedAt}`;
    const card = core.openRows().find((r) => r.interaction === `board:${key}`);
    if (card) return core.begin(card.id, card.step);
    const thread: any = isThread(board.threadId) ? await bb.sdk.threads.get({ threadId: board.threadId }).catch(() => null) : null;
    await core.note(board.threadId, key, { title: thread?.title ?? (board.title || board.threadId), place: texts().placeNote, link: null }, clean(item.text));
    return true;
  }

  /** The headline is one line; the details are what the user decides by. */
  const boardPrompt = (item: { text: string; details: string }) => clean([item.text, item.details.trim().replace(/\*\*|`/g, "")].filter(Boolean).join("\n\n"));

  const boardAsk = (item: { text: string; details: string; options: string[] }): Ask => ({ type: "question", via: "message", questions: [{ id: "q", prompt: boardPrompt(item), multi: false, freeText: true, options: item.options.map((o, i) => ({ value: String(i), label: clean(o) })) }] });

  /** The prompt cache of each thread, as the plugin Prompt Cache Timer knows it. Without that plugin, or one too old for this, nothing is known. */
  const caches = { at: 0, of: {} as Record<string, string>, asked: Promise.resolve(), failed: "" };
  async function cacheStates(ids: string[]): Promise<Record<string, string>> {
    if (ids.length && Date.now() - caches.at > pace.cache) {
      caches.at = Date.now();
      caches.asked = bb.sdk.plugins.callRpc({ pluginId: "prompt-cache-timer", method: "cacheState", input: { keys: ids.slice(0, 500) }, outputSchema: z.record(z.string(), z.string()) })
        .then((of) => { Object.assign(caches, { of, failed: "" }); }, (error) => {
          caches.of = {};
          // Once for each reason: not everyone has the timer, and the page asks again every few seconds.
          if (caches.failed !== why(error)) bb.log.warn(`no cache signs: ${why(error)}`);
          caches.failed = why(error);
        });
    }
    // The page does not wait long for an ornament.
    await Promise.race([caches.asked, sleep(1_000, new AbortController().signal)]);
    return caches.of;
  }
  /** What the sign at a card says; the same states as in the thread list of bb. Null: no sign. */
  const SIGNS: Record<string, string> = { warm: "warm", expiring: "expiring", expired: "expired", reset: "clean", none: "clean" };

  /** The boards for the mini app: a few words of each, and all of the one that stands open. */
  async function appBoards(open: unknown) {
    const all = await deps.boards.boards();
    const cached = await cacheStates(all.map((b) => b.threadId).filter(isThread));
    const archived: { id: string; title: string; at: number }[] = [];
    const shown = await Promise.all(all.map(async (b) => {
      const thread: any = isThread(b.threadId) ? await bb.sdk.threads.get({ threadId: b.threadId }).catch(() => null) : null;
      if (thread?.archivedAt) {
        archived.push({ id: b.threadId, title: clean(thread.title ?? (b.title || b.threadId)), at: thread.archivedAt });
        return [];
      }
      const waits = b.items.filter((i) => i.section === "need" && !i.answer).length;
      return [{ id: b.threadId, title: clean(thread?.title ?? (b.title || b.threadId)), link: await linkOf(b.threadId), updated: b.updatedAt, waits, busy: thread ? WORKING.includes(thread.status) : null, sign: !thread ? null : WORKING.includes(thread.status) ? "active" : SIGNS[cached[b.threadId] ?? ""] ?? null,
        fresh: b.items.filter((i) => i.section !== "now" && i.updatedAt > Math.max(b.seenAt, i.readAt ?? 0)).length, at: b.at ?? b.updatedAt, pinned: Boolean(b.pinned), headline: clean(b.headline ?? "") }];
    }));
    const board = all.find((b) => b.threadId === open);
    const names = new Map<string, string>();
    for (const by of new Set(board?.items.flatMap((i) => i.by ?? []))) names.set(by, clean((await writerOf(by))!.title));
    return { counts: await deps.boards.counts(), boards: shown.flat(), archived: archived.sort((a, b) => b.at - a.at), board: board ? { id: board.threadId, seen: board.seenAt, ownFiles: await ownFiles(board.threadId), items: board.items.map((i) => ({ ...i, text: clean(i.text), details: clean(i.details), options: i.options.map(clean), ...(i.by ? { by: names.get(i.by)! } : {}) })) } : null };
  }

  /** A folder made only for this thread: bb removes it after the thread is archived. Null: it could not be found out, and the user is told so. */
  async function ownFiles(threadId: string): Promise<boolean | null> {
    if (!isThread(threadId)) return false;
    try {
      const { environmentId } = await bb.sdk.threads.get({ threadId });
      return Boolean(environmentId && (await bb.sdk.environments.get({ environmentId })).isWorktree);
    } catch {
      return null;
    }
  }

  /** Messages that arrived, by the key the page gave them. */
  const delivered = new Map<string, unknown>();

  /** What the user wrote on a board in the mini app, all lines in one message. */
  /** Files of the mini app that wait for their message. The page names them by a key of its own, so it cannot name any other file of this machine. */
  const attached = new Map<string, { file: Attached }>();
  async function attach({ thread, id, name, bytes, type }: { thread: string; id: string; name: string; bytes: Buffer; type: string }): Promise<void> {
    // A thread that does not exist yet is named by its project.
    const begins = thread.startsWith("project:");
    if (!/^[\w-]{16,64}$/.test(id) || !(begins || (isThread(thread) && deps.boards.has(thread))) || !bytes.length) throw new Error("no thread or no file");
    const projectId = begins ? thread.slice(8) : (await bb.sdk.threads.get({ threadId: thread })).projectId;
    // Only the last part of a name, without signs that would end a path or a line.
    const filename = name.split(/[/\\]/).pop()!.replace(/\p{Cc}/gu, "").slice(-120).replace(/^\.+/, "") || "file";
    const mimeType = type.split(";")[0]!.trim();
    const kept = await bb.sdk.projects.attachments.upload({ projectId, clientFile: new Uint8Array(bytes), filename, ...(mimeType ? { mimeType } : {}) });
    attached.set(`${thread} ${id}`, { file: { type: kept.type, path: kept.path, name: kept.name, sizeBytes: kept.sizeBytes, ...(kept.mimeType ? { mimeType: kept.mimeType } : {}) } });
    if (attached.size > 200) attached.delete(attached.keys().next().value!);
  }

  const filesFor = (thread: unknown, ids: unknown) => (Array.isArray(ids) ? ids : []).map((id) => {
    const one = attached.get(`${thread} ${id}`);
    if (!one) throw new Error("this file is not here");
    return one.file;
  });

  /** How hard a model can think, and how hard it would without a choice: as last time in this project, otherwise as the model itself has it. Nothing while bb does not know the levels yet. */
  async function levelsOf(model: any, providerId: string, projectId: string): Promise<{ levels?: { id: string; name: string }[]; level?: string }> {
    if (!model || model.reasoningDiscovery === "unknown") return {};
    const levels = (model.supportedReasoningEfforts as any[]).map((e) => ({ id: e.reasoningEffort as string, name: clean(e.label ?? "") }));
    const last = await bb.sdk.projects.defaultExecutionOptions({ projectId }).catch(() => null);
    const has = (id?: string) => levels.some((l) => l.id === id);
    return { levels, level: last?.providerId === providerId && last.model === model.model && has(last.reasoningLevel) ? last.reasoningLevel : has(model.defaultReasoningEffort) ? model.defaultReasoningEffort : "" };
  }

  /** The levels of one model. bb may have to start the agent to learn them, which takes some seconds. */
  async function appLevels(body: any): Promise<unknown> {
    if (![body.project, body.provider, body.model].every((x) => typeof x === "string" && x)) throw new Error("no project, agent or model");
    const { models } = await bb.sdk.providers.models({ providerId: body.provider, projectId: body.project, selectedModel: body.model } as any);
    return levelsOf(models.find((m) => m.model === body.model), body.provider, body.project);
  }

  /** What a new thread can be begun with. Without a choice of the user, what bb would take itself. */
  async function appChoices(body: any): Promise<unknown> {
    const projects = ((await bb.sdk.projects.list({ includePersonal: true })) as any[]).map((p) => ({ id: p.id as string, name: p.kind === "personal" ? null : clean(p.name) }));
    const projectId = (projects.find((p) => p.id === body.project) ?? projects[0])!.id;
    const all = await bb.sdk.providers.list({ projectId } as any);
    const wanted = all.find((p) => p.id === body.provider)?.id;
    const usual = await bb.sdk.projects.newThreadExecution({ projectId, ...(wanted ? { providerId: wanted } : {}) });
    const { models } = await bb.sdk.providers.models({ providerId: usual.providerId, projectId } as any);
    const own = ownNames((await deps.settings()).agentNames);
    return { projects, projectsIn: await deps.boards.projectsIn(), project: projectId, providers: all.filter((p) => p.available !== false || p.id === usual.providerId).map((p) => ({ id: p.id, name: clean(own.get(p.id) ?? p.displayName) })), provider: usual.providerId,
      models: [...models.map((m) => ({ id: m.model, name: clean(m.displayName) })), ...(models.some((m) => m.model === usual.model) ? [] : [{ id: usual.model, name: usual.model }])], model: usual.model, ...(await levelsOf(models.find((m) => m.model === usual.model), usual.providerId, projectId)) };
  }

  async function appProject(body: any): Promise<{ id: string; existed: boolean }> {
    if (typeof body.name !== "string" || body.name.length > 200) throw new Error("no name");
    return deps.boards.project(body.name).catch((error) => { bb.log.warn(`new project: ${why(error)}`); throw error; });
  }

  /** Threads begun from the mini app, by the key of the page. Kept from the first press on, so a second one waits for the same thread. */
  const begun = new Map<string, Promise<{ id: string }>>();
  function appCreate(body: any): Promise<{ id: string }> {
    if (typeof body.key !== "string" || typeof body.project !== "string") throw new Error("no key or no project");
    const key = print(body.key, body.project, body.provider, body.model, body.level, body.text, body.files), before = begun.get(key);
    if (before) return before;
    const text = String(body.text ?? "").trim().slice(0, 10_000), place = `project:${body.project}`, files = filesFor(place, body.files);
    if (!text && !files.length) throw new Error("nothing to do");
    const choice = (value: unknown) => (typeof value === "string" && value ? value : undefined), providerId = choice(body.provider), model = choice(body.model), reasoningLevel = choice(body.level);
    const made = deps.boards.create({ projectId: body.project, ...(providerId ? { providerId } : {}), ...(model ? { model } : {}), ...(reasoningLevel ? { reasoningLevel } : {}), text, files }).then((id) => {
      for (const one of body.files ?? []) attached.delete(`${place} ${one}`);
      return { id };
    });
    begun.set(key, made);
    made.catch((error) => { begun.delete(key); bb.log.warn(`new thread: ${why(error)}`); });
    if (begun.size > 200) begun.delete(begun.keys().next().value!);
    return made;
  }

  async function appSend(body: any): Promise<unknown> {
    // Pressed again because the reply was lost: this message is with the agent already.
    const key = typeof body.key === "string" ? print(body.key, body.board, body.answers, body.general, body.files) : "";
    const before = delivered.get(key);
    if (before) return before;
    const files = filesFor(body.board, body.files);
    const result = await deps.boards.send({ threadId: body.board, answers: body.answers, general: body.general, ...(files.length ? { files } : {}) });
    for (const id of body.files ?? []) attached.delete(`${body.board} ${id}`);
    if (key) delivered.set(key, result);
    if (delivered.size > 200) delivered.delete(delivered.keys().next().value!);
    // The cards of these questions close now, not at the next look.
    boardAt = 0;
    await boards().catch((error) => bb.log.warn(why(error)));
    return result;
  }

  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    db.prepare("DELETE FROM endings WHERE thread = ?").run(thread.id);
    // A child reports to its parent; hidden threads are workers of other plugins.
    if (thread.parentThreadId !== null || thread.visibility === "hidden" || !lastAssistantText || !endsAsking(lastAssistantText)) return;
    const { toolReminder, chatDelay } = await deps.settings();
    if (toolReminder) db.prepare("INSERT INTO endings (thread, text, at, due) VALUES (?, '', ?, ?)").run(thread.id, Date.now(), Date.now() + (Number(chatDelay) || 0) * 1000);
  });

  bb.events.on("interaction.pending", ({ thread, interaction }) => enqueue(thread, interaction));
  deps.listen?.(() => void core.menuButton());

  let swept = 0;
  bb.background.service("telegram", { start: core.runTelegram });
  bb.background.service("app", { start: core.runApp });
  bb.background.service("api", { start: core.runApi });
  bb.background.service("watch", {
    start: (signal) => core.runWatch(signal, [flush, reminders, boards, async () => {
      if (Date.now() - swept < pace.sweep || !(await core.ready())) return;
      swept = Date.now();
      await sweep();
    }]),
  });

  const attempt = async (work: () => Promise<string>) => {
    try {
      return { exitCode: 0, stdout: await work() };
    } catch (error) {
      throw new PluginCliError(why(error));
    }
  };
  /** Without a token the command only says how to get one. Nothing is started. */
  const gated = async (work: () => Promise<string>) => {
    if (!(await deps.settings()).botToken.trim()) return { exitCode: 0, stdout: texts().cli.needToken };
    return attempt(work);
  };

  /** Whoever is linked decides about permissions, so an agent must not choose the account. */
  const byUser = (ctx: { threadId?: string | undefined }, work: () => Promise<string>) => gated(async () => {
    if (ctx.threadId) throw new Error(texts().cli.notFromThread);
    return work();
  });

  const copy = texts();
  bb.cli.register(defineCli({
    name: "threadboard",
    summary: deps.summary ?? copy.cli.summary,
    commands: {
      ...deps.boardCommands,
      ask: cliCommand({
        summary: copy.cli.ask,
        positionals: [{ name: "question", description: copy.cli.question, required: true }],
        options: {
          details: { type: "string", description: copy.cli.details },
          option: { type: "string", repeatable: true, description: copy.cli.option },
          again: { type: "boolean", description: copy.cli.again },
          thread: { type: "string", description: copy.cli.thread },
        },
        run: ({ positionals, options }, ctx) => gated(async () => {
          const to = options.thread ?? ctx.threadId;
          // One thread may ask for another, but the user sees who really asks.
          const asker = ctx.threadId && ctx.threadId !== to ? { id: ctx.threadId, title: (await headOf(ctx.threadId)).title } : undefined;
          if (!to) throw new Error(texts().cli.noThread);
          const { id, state, answer, repeated } = await core.ask({ question: positionals.question, details: options.details, options: options.option, again: options.again, to, asker });
          const { name, Name } = nameOf();
          const agent = texts().agent;
          if (state === "answered") return agent.askAnswered(Name, answer ?? "");
          return `${repeated ? agent.askWaits(name) : agent.askSent(name)} (${id}). ${agent.askTail}`;
        }),
      }),
      status: cliCommand({
        summary: copy.cli.status,
        run: () => gated(async () => {
          const now = texts().cli;
          const settings = await deps.settings();
          const { bot, trouble, linked, open } = await core.status();
          const lines = [now.botLine(bot ? `@${bot}` : now.none, trouble ? ` (${trouble})` : ""), now.linkedLine(linked), ...open.map((o) => now.waitingLine(o.id, o.to, o.key))];
          if (Number(settings.apiPort)) lines.push(now.apiKeyFile(await core.apiTokenFile()));
          return lines.join("\n");
        }),
      }),
      close: cliCommand({
        summary: copy.cli.close,
        positionals: [{ name: "card", description: copy.cli.card, required: true }],
        run: ({ positionals }) => gated(async () => {
          if (!(await core.drop(Number(positionals.card)))) throw new Error(texts().cli.noSuchQuestion);
          return texts().cli.closed;
        }),
      }),
      link: cliCommand({
        summary: copy.cli.link,
        run: (_input, ctx) => byUser(ctx, core.link),
      }),
      unlink: cliCommand({
        summary: copy.cli.unlink,
        run: (_input, ctx) => byUser(ctx, async () => (await core.unlink(), texts().cli.nobodyLinked)),
      }),
    },
  }));
}
