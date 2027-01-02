import { cliCommand, defineRpcContract, PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { watch } from "node:fs";
import { join } from "node:path";
import { asText, BoardError, byRank, headline, lastNews, MAX_DETAILS, MAX_GOAL, MAX_OPTIONS, historyText, hitsText, message, rules, SECTIONS, type Section } from "./boards/shape.ts";
import { askClaude, sectionFor, type Ask } from "./boards/sorter.ts";
import { createStore } from "./boards/store.ts";
import { newProject, projectsFolder, shortPath } from "./projects.ts";
import { textsFor, type Language } from "./lang/index.ts";
import { startBot, type Attached } from "./telegram/bot.ts";

const itemShape = z.object({ id: z.string(), section: z.enum(SECTIONS), text: z.string(), details: z.string(), options: z.array(z.string()), answer: z.string(), createdAt: z.number(), updatedAt: z.number(), readAt: z.number().optional(), by: z.string().optional() });
const versionShape = itemShape.pick({ section: true, text: true, details: true, options: true, answer: true, by: true }).extend({ at: z.number(), gone: z.boolean() });
export const rpcContract = defineRpcContract({
  /** Notes what the user wrote on the lines; the page has sent the words to the thread itself. */
  answered: {
    input: z.object({ threadId: z.string(), answers: z.array(z.object({ id: z.string(), words: z.string().min(1).max(50_000), updatedAt: z.number() })).max(200) }),
    output: z.null(),
  },
  /** Carries what the user wrote on the lines to the agent; for pages that have no message box of bb. A line that changed since stays unsent. */
  send: {
    input: z.object({ threadId: z.string(), answers: z.array(z.object({ id: z.string(), words: z.string().trim().min(1).max(10_000), updatedAt: z.number() })).max(200), general: z.string().max(20_000).optional() }),
    output: z.object({ sent: z.array(z.string()), changed: z.array(z.string()) }),
  },
  /** The user's new name for a board; a thread of bb gets it too. */
  rename: { input: z.object({ threadId: z.string(), title: z.string().trim().min(1).max(MAX_GOAL) }), output: z.null() },
  /** Puts the thread of a board into bb's archive, or takes it out again. The board itself stays. */
  archive: { input: z.object({ threadId: z.string(), on: z.boolean() }), output: z.null() },
  pin: { input: z.object({ threadId: z.string(), on: z.boolean() }), output: z.null() },
  seen: { input: z.object({ threadId: z.string(), at: z.number(), id: z.string().optional() }), output: z.null() },
  /** What a line said before, the newest first. */
  history: { input: z.object({ threadId: z.string(), id: z.string() }), output: z.array(versionShape) },
  find: {
    input: z.object({ words: z.string().max(200) }),
    output: z.array(z.object({ board: z.string(), title: z.string(), id: z.string(), section: z.enum(SECTIONS), text: z.string(), snippet: z.string(), at: z.number(), now: z.boolean(), gone: z.boolean() })),
  },
  /** `since`: from when the oldest open question waits; null: none is open. */
  counts: { input: z.object({}), output: z.object({ open: z.number(), since: z.number().nullable(), week: z.number(), before: z.number() }) },
  /** The page draws nothing until it has this. */
  config: { input: z.object({}), output: z.object({ language: z.enum(["en", "ru"]) }) },
  boards: {
    input: z.object({}),
    output: z.array(z.object({ threadId: z.string(), title: z.string(), goal: z.string(), updatedAt: z.number(), seenAt: z.number(), pinned: z.number().optional(), /** For lists, which are sorted already: the time of the last news and the line to show. */ at: z.number(), headline: z.string(), items: z.array(itemShape.extend({ /** So many earlier versions are known. */ past: z.number() })) })),
  },
});

/** Boards of work outside bb have other names; their agents fetch the answers with `board answers`. */
const isThread = (threadId: string) => threadId.startsWith("thr_");

/** Threads these plugins start are not the user's work. */
const OTHERS = ["automations", "session-history", "side-chat"];

const asLanguage = (value: string): Language => (value === "ru" ? "ru" : "en");

/** `ask` is replaced in the tests, so that they call no model. */
export default async function plugin(bb: BbPluginApi, ask: (model: string) => Ask = askClaude) {
  const copy = textsFor("en");
  const tg = copy.telegram.settings;
  const settings = bb.settings.define({
    language: {
      type: "select",
      label: copy.settings.language.label,
      description: copy.settings.language.description,
      default: "en",
      options: ["en", "ru"],
      // The choice values are the language codes. Labels are the only way the settings page shows words instead of the codes.
      experimental_optionLabels: { en: copy.settings.language.english, ru: copy.settings.language.russian },
    },
    userName: { type: "string", label: copy.settings.userName.label, description: copy.settings.userName.description, default: "" },
    folder: { type: "string", label: copy.settings.folder.label, description: copy.settings.folder.description, default: "" },
    projects: { type: "string", label: copy.settings.projects.label, description: copy.settings.projects.description, default: "" },
    agentNames: { type: "string", label: copy.settings.agentNames.label, description: copy.settings.agentNames.description, default: "" },
    newThreads: { type: "boolean", label: copy.settings.newThreads.label, description: copy.settings.newThreads.description, default: true },
    sortModel: { type: "string", label: copy.settings.sortModel.label, description: copy.settings.sortModel.description, default: "" },
    botToken: { type: "string", secret: true, label: tg.botToken.label, description: tg.botToken.description, default: "" },
    appUrl: { type: "string", label: tg.appUrl.label, description: tg.appUrl.description, default: "" },
    appPort: { type: "string", label: tg.appPort.label, description: tg.appPort.description, default: "18944" },
    bbUrl: { type: "string", label: tg.bbUrl.label, description: tg.bbUrl.description, default: "" },
    childDelay: { type: "string", label: tg.childDelay.label, description: tg.childDelay.description, default: "60" },
    chatDelay: { type: "string", label: tg.chatDelay.label, description: tg.chatDelay.description, default: "60" },
    toolReminder: { type: "boolean", label: tg.toolReminder.label, description: tg.toolReminder.description, default: true },
    wordsMeanYes: { type: "boolean", label: tg.wordsMeanYes.label, description: tg.wordsMeanYes.description, default: false },
    apiPort: { type: "string", label: tg.apiPort.label, description: tg.apiPort.description, default: "0" },
  });
  const initial = await settings.get();
  // BOARDS_DIR wins so the tests and `board` outside bb do not follow the setting.
  // Empty means boards/ in the plugin's own file directory. There is no stable directory on the plugin API: experimental_dataDir is read-only, and files belong in storage.experimental_directory().
  const dataDir = bb.storage.experimental_directory();
  const configured = process.env.BOARDS_DIR || initial.folder.trim();
  const dir = configured || join(dataDir, "boards");
  let language = asLanguage(initial.language);
  let userName = initial.userName;
  // Kept here because the rules are built synchronously, while the services learn the facts over time.
  let tokenOn = initial.botToken.trim() !== "";
  let linkedAccount = false;
  let refreshMenu = () => {};
  const warn = (error: unknown) => bb.log.warn(error instanceof Error ? error.message : String(error));
  const store = createStore(dir, Date.now, warn);
  const all = () => store.all(warn);
  const changed = () => bb.realtime.publish("changed", null);
  // The page asks for `config` again when it hears `changed`.
  settings.onChange((next) => {
    language = asLanguage(next.language);
    userName = next.userName;
    tokenOn = next.botToken.trim() !== "";
    changed();
    refreshMenu();
  });

  /** A board of a bb thread carries the thread's name, so that it is readable without bb. */
  const name = async (threadId: string) => {
    if (!isThread(threadId)) return;
    const thread = await bb.sdk.threads.get({ threadId }).catch(() => null);
    const title = thread?.title ?? thread?.titleFallback;
    if (title && store.has(threadId)) store.title(threadId, title.slice(0, 200));
  };

  // Agents outside bb write the same files.
  bb.background.service("files", {
    async start(signal) {
      const look = (threadId: string) => { try { if (store.has(threadId)) store.look(threadId); } catch (error) { warn(error); } };
      for (const { threadId } of all()) look(threadId);
      for (const board of all()) await name(board.threadId).catch((error) => bb.log.warn(String(error)));
      let timer: NodeJS.Timeout | undefined;
      const touched = new Set<string>();
      const watcher = watch(dir, (_, file) => {
        if (!file?.endsWith(".md")) return;
        touched.add(file.slice(0, -3));
        clearTimeout(timer);
        timer = setTimeout(() => {
          touched.forEach(look);
          touched.clear();
          changed();
        }, 150);
      });
      await new Promise<void>((resolve) => (signal.aborted ? resolve() : signal.addEventListener("abort", () => resolve(), { once: true })));
      clearTimeout(timer);
      watcher.close();
      store.history.close();
    },
  });

  const sending = new Set<string>();

  /** `files` come only from the bot, which got them from bb itself; a call of the page cannot name any. */
  const deliver = async ({ threadId, answers, general = "" }: { threadId: string; answers: { id: string; words: string; updatedAt: number }[]; general?: string }, files: Attached[] = []) => {
    const errors = textsFor(language).errors;
    const board = store.get(threadId);
    if (!board) throw new Error(errors.noBoard);
    if (sending.has(threadId)) throw new Error(errors.onTheWay);
    const known = answers.flatMap((a) => board.items.filter((i) => i.id === a.id && i.updatedAt === a.updatedAt).map((i) => ({ id: i.id, text: i.text, words: a.words, asked: a.updatedAt, again: i.answer === a.words })));
    // Pressed twice because the reply was lost: the agent has these words already.
    const fresh = known.filter((a) => !a.again);
    const missed = new Set<string>();
    sending.add(threadId);
    try {
      const text = message(fresh, general, language);
      if ((text || files.length) && isThread(threadId))
        await bb.sdk.threads.send({ threadId, mode: "auto", input: [...(text ? [{ type: "text" as const, mentions: [], text }] : []), ...files] });
      for (const { id, words, asked } of fresh) {
        const noted = store.answer(threadId, id, words, asked, !isThread(threadId));
        // A thread has the words with the headline they belong to; a question changed on the way stays open.
        // Outside bb the note is the only way to the agent, so there the words were not taken.
        if (!noted && !isThread(threadId)) missed.add(id);
      }
      if (general.trim() && !isThread(threadId)) store.say(threadId, general.trim());
    } finally {
      sending.delete(threadId);
    }
    changed();
    const sent = known.map((a) => a.id).filter((id) => !missed.has(id));
    return { sent, changed: answers.map((a) => a.id).filter((id) => !sent.includes(id)) };
  };

  const handlers = {
    config: async () => ({ language }),
    boards: async () => {
      const past = store.history.changes();
      return all().sort(byRank).map((b) => ({ ...b, at: lastNews(b), headline: headline(b), items: b.items.map((i) => ({ ...i, past: past.get(b.threadId)?.get(i.id) ?? 0 })) }));
    },
    history: async ({ threadId, id }: { threadId: string; id: string }) => store.history.line(threadId, id),
    find: async ({ words }: { words: string }) => store.history.find(words),
    counts: async () => {
      const waiting = (await Promise.all(all().map(async (b) => {
        const open = b.items.filter((i) => i.section === "need" && !i.answer);
        // Nobody waits in a thread that was put away.
        const away = open.length > 0 && isThread(b.threadId) && (await bb.sdk.threads.get({ threadId: b.threadId }).then((t) => Boolean(t.archivedAt), () => false));
        return away ? [] : open.map((i) => i.updatedAt);
      }))).flat();
      return { open: waiting.length, since: waiting.length ? Math.min(...waiting) : null, ...store.history.done() };
    },
    answered: async ({ threadId, answers }: { threadId: string; answers: { id: string; words: string; updatedAt: number }[] }) => {
      if (store.has(threadId)) for (const { id, words, updatedAt } of answers) store.answer(threadId, id, words, updatedAt);
      bb.realtime.publish("changed", null);
      return null;
    },
    send: (input: Parameters<typeof deliver>[0]) => deliver(input),
    rename: async ({ threadId, title }: { threadId: string; title: string }) => {
      if (!store.has(threadId)) throw new Error(textsFor(language).errors.noBoard);
      if (isThread(threadId)) await bb.sdk.threads.update({ threadId, title });
      store.title(threadId, title);
      changed();
      return null;
    },
    archive: async ({ threadId, on }: { threadId: string; on: boolean }) => {
      if (!isThread(threadId) || !store.has(threadId)) throw new Error(textsFor(language).errors.noThreadBoard);
      await bb.sdk.threads[on ? "archive" : "unarchive"]({ threadId });
      changed();
      return null;
    },
    pin: async ({ threadId, on }: { threadId: string; on: boolean }) => {
      if (!store.has(threadId)) throw new Error(textsFor(language).errors.noBoard);
      store.pin(threadId, on);
      changed();
      return null;
    },
    seen: async ({ threadId, at, id }: { threadId: string; at: number; id?: string }) => {
      store.seen(threadId, at, id);
      bb.realtime.publish("changed", null);
      return null;
    },
  };
  /** Projects where a thread is being begun from the mini app. bb tells its id only afterwards, and its agent may ask for the rules before that. */
  const beginning = new Map<string, number>();
  const create = async ({ projectId, text, files, ...choice }: { projectId: string; providerId?: string; model?: string; reasoningLevel?: string; text: string; files: Attached[] }) => {
    const count = (by: number) => beginning.set(projectId, (beginning.get(projectId) ?? 0) + by);
    count(1);
    try {
      // The user begins it, so it is no thread of a plugin.
      const thread = await bb.sdk.threads.spawn({ projectId, ...choice, origin: "app", environment: { type: "project-default" }, input: [...(text ? [{ type: "text" as const, mentions: [], text }] : []), ...files] });
      store.start(thread.id, thread.title ?? thread.titleFallback ?? (text || files[0]!.name));
      changed();
      return thread.id;
    } finally {
      count(-1);
    }
  };
  /** One after the other, so that two presses at once cannot make two projects of one folder. */
  let making: Promise<unknown> = Promise.resolve();
  const project = (name: string) => {
    const made = making.then(async () => newProject(bb.sdk, projectsFolder((await settings.get()).projects), name));
    making = made.catch(() => {});
    return made;
  };
  bb.rpc.register(rpcContract, handlers);
  bb.agents.contributeInstructions(({ threadId, projectId }) => (store.has(threadId) || beginning.get(projectId) ? rules({ language, userName, telegram: tokenOn && linkedAccount }) : null));
  // The rules reach an agent only when its session begins, so the board must be there before the first turn.
  bb.events.on("thread.created", async ({ thread }) => {
    if (thread.parentThreadId !== null || thread.visibility === "hidden" || OTHERS.includes(thread.originPluginId ?? "") || !(await settings.get()).newThreads) return;
    store.start(thread.id, thread.title ?? thread.titleFallback ?? "");
    changed();
  });
  // After its first answer a thread has a name, and a board if it keeps one. Each is judged once, so what the user moves stays where they put it.
  let sorting: Promise<unknown> = Promise.resolve();
  const sort = async (threadId: string) => {
    const model = (await settings.get()).sortModel.trim();
    const judged = (await bb.storage.kv.get<string[]>("sorted")) ?? [];
    if (!model || judged.includes(threadId)) return;
    const loose = async () => {
      const t = await bb.sdk.threads.get({ threadId });
      return !t.sectionId && !t.pinnedAt && !t.archivedAt ? t : null;
    };
    const thread = await loose();
    if (!thread) return;
    const [sections, threads, projects] = await Promise.all([bb.sdk.threadSections.list(), bb.sdk.threads.list({ limit: 1000 }), bb.sdk.projects.list({})]);
    const nameOf = (t: { title: string | null; titleFallback: string | null }) => t.title ?? t.titleFallback ?? "";
    const places = sections.map((s) => ({ id: s.id, name: s.name, examples: threads.filter((t) => t.sectionId === s.id && !t.parentThreadId).sort((a, b) => b.updatedAt - a.updatedAt).map(nameOf) }));
    const board = store.get(threadId);
    const place = await sectionFor(places, { title: nameOf(thread), project: projects.find((p) => p.id === thread.projectId)?.name ?? "", goal: board?.goal ?? "", lines: board?.items.map((i) => i.text) ?? [] }, ask(model));
    await bb.storage.kv.set("sorted", [...judged, threadId].slice(-1000));
    // The user may have moved or pinned it meanwhile.
    if (place && (await loose())) await bb.sdk.threads.update({ threadId, sectionId: place });
  };
  bb.events.on("thread.idle", ({ thread }) => {
    if (thread.parentThreadId !== null || thread.visibility === "hidden" || thread.sectionId || thread.pinnedAt || OTHERS.includes(thread.originPluginId ?? "")) return;
    // Nobody waits for the model.
    sorting = sorting.then(() => sort(thread.id)).catch(warn);
  });
  bb.events.on("thread.deleted", ({ thread }) => {
    if (!store.has(thread.id)) return;
    store.drop(thread.id);
    bb.realtime.publish("changed", null);
  });

  const thread = { type: "string", description: "Thread id; default: this thread" } as const;
  const idArg = { name: "id", description: "Short name of the line, such as release-16", required: true } as const;
  const change = (input: { options: { thread?: string | undefined } }, ctx: { threadId?: string | undefined }, work: (thread: string) => void) => {
    const id = input.options.thread ?? ctx.threadId;
    if (!id) throw new PluginCliError("no thread: run this in a bb thread or add --thread <id>", { code: "no_thread" });
    try {
      // Lines from another thread carry its name, so that nobody takes them for the words of this one.
      store.as(ctx.threadId === id ? undefined : ctx.threadId, () => work(id));
    } catch (error) {
      if (error instanceof BoardError) throw new PluginCliError(error.message, { code: "board" });
      throw error;
    }
    changed();
    void name(id).catch((error) => bb.log.warn(String(error)));
    return { exitCode: 0, stdout: "ok" };
  };

  // One `bb` command per plugin. The board commands and the Telegram commands share `threadboard`.
  const boardCommands = {
    show: cliCommand({
      summary: "Print the board",
      options: { thread, full: { type: "boolean", description: "With the details of every line" } },
      async run(input, ctx) {
        const id = input.options.thread ?? ctx.threadId;
        const board = id ? store.get(id) : undefined;
        return { exitCode: 0, stdout: board ? asText(board, input.options.full, userName) : "This thread has no board yet. Start one: bb threadboard goal \"<what this thread is for>\"" };
      },
    }),
    goal: cliCommand({
      summary: "Say in one sentence what the thread is for; starts the board",
      positionals: [{ name: "text", description: "One sentence", required: true }],
      options: { thread },
      run: async (input, ctx) => change(input, ctx, (t) => store.goal(t, input.positionals.text)),
    }),
    put: cliCommand({
      summary: "Add a line, or move or reword the line with this id",
      positionals: [
        { name: "section", description: SECTIONS.join(", "), required: true },
        idArg,
        { name: "text", description: "The words; leave out to move a line as it is", required: false },
      ],
      options: {
        thread,
        details: { type: "string", description: `The text behind the line, Markdown, up to ${MAX_DETAILS} characters` },
        options: { type: "string", description: `For section need: ready answers, up to ${MAX_OPTIONS}, separated by |` },
      },
      run: async (input, ctx) =>
        change(input, ctx, (t) => {
          const { details, options } = input.options;
          const { section, id, text } = input.positionals;
          if (!(SECTIONS as readonly string[]).includes(section)) throw new BoardError(`no section "${section}"; there are ${SECTIONS.join(", ")}`);
          store.put(t, section as Section, id, text, { details, options: options?.split("|") });
        }),
    }),
    edit: cliCommand({
      summary: "Replace some words of a line or of its details",
      positionals: [idArg, { name: "from", description: "Words that stand there now", required: true }, { name: "to", description: "New words", required: true }],
      options: { thread },
      run: async (input, ctx) => change(input, ctx, (t) => store.edit(t, input.positionals.id, input.positionals.from, input.positionals.to)),
    }),
    end: cliCommand({
      summary: "Delete the whole board of a thread",
      options: { thread },
      run: async (input, ctx) => change(input, ctx, (t) => store.drop(t)),
    }),
    rm: cliCommand({
      summary: "Remove a line that is no longer true",
      positionals: [idArg],
      options: { thread },
      run: async (input, ctx) => change(input, ctx, (t) => store.remove(t, input.positionals.id)),
    }),
    history: cliCommand({
      summary: "What a line said before, the newest first",
      positionals: [idArg],
      options: { thread, full: { type: "boolean", description: "With the details of every version" } },
      async run(input, ctx) {
        const id = input.options.thread ?? ctx.threadId;
        if (!id) throw new PluginCliError("no thread: run this in a bb thread or add --thread <id>", { code: "no_thread" });
        return { exitCode: 0, stdout: historyText(store.history.line(id, input.positionals.id, 20), input.options.full) };
      },
    }),
    find: cliCommand({
      summary: "Search the lines of all boards, earlier and removed ones too; every word must stand in the line",
      positionals: [{ name: "words", description: "In one pair of quotes; a part of a word is enough", required: true }],
      options: { limit: { type: "string", description: "At most so many lines; default: 10" } },
      run: async (input) => ({ exitCode: 0, stdout: hitsText(store.history.find(input.positionals.words, Math.min(Math.max(Number(input.options.limit) || 10, 1), 100))) }),
    }),
    counts: cliCommand({
      summary: "Open questions, how long the oldest waits, and what was done in the last seven days",
      async run() {
        const { open, since, week, before } = await handlers.counts();
        return { exitCode: 0, stdout: `open questions: ${open}${since === null ? "" : `, the oldest since ${new Date(since).toISOString()}`}\ndone in the last 7 days: ${week}, in the 7 days before: ${before}` };
      },
    }),
  };

  await startBot(bb, {
    // What the mini app sends comes from outside, so it passes the same check as a call of the page.
    boards: {
      boards: handlers.boards,
      history: (threadId, id) => store.history.line(threadId, id),
      find: (words, tidy) => store.history.find(words, 20, tidy),
      answers: () => store.history.answers(),
      counts: handlers.counts,
      has: (threadId) => store.has(threadId),
      create,
      project,
      projectsIn: async () => shortPath(projectsFolder((await settings.get()).projects)),
      send: async ({ files, ...input }) => deliver(rpcContract.send.input.parse(input), files),
      rename: async (input) => handlers.rename(rpcContract.rename.input.parse(input)),
      archive: async (input) => handlers.archive(rpcContract.archive.input.parse(input)),
      pin: async (input) => handlers.pin(rpcContract.pin.input.parse(input)),
      seen: async (input) => handlers.seen(rpcContract.seen.input.parse(input)),
    },
    settings: async () => {
      const s = await settings.get();
      return { botToken: s.botToken, appUrl: s.appUrl, appPort: s.appPort, bbUrl: s.bbUrl, childDelay: s.childDelay, chatDelay: s.chatDelay, toolReminder: s.toolReminder, wordsMeanYes: s.wordsMeanYes, apiPort: s.apiPort, agentNames: s.agentNames };
    },
    language: () => language,
    userName: () => userName,
    setLinked: (on) => { linkedAccount = on; },
    directory: dataDir,
    listen: (fn) => { refreshMenu = fn; },
    summary: `The page of a thread that tells ${userName.trim() || "the user"} where the work stands`,
    boardCommands,
  });
}
