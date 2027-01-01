import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Answered } from "../boards/history.ts";
import type { TelegramTexts } from "../lang/index.ts";
import { answerReply, clean, type Answer, type Ask, type Reply } from "./ask.ts";
import { content, download, telegram, TelegramError, type Api } from "./telegram.ts";
import { serveApi, serveApp, signedUser, type AppApi } from "./web.ts";
import { answerText, cancel, card, closed, cut, parts, type Head, type Message } from "./view.ts";

/** The bot itself. It knows nothing of the system the agents run in: that is the host's part. */

/** The tests go faster. */
export const pace = { tick: 3_000, /** A button of a question that has just changed does not count: the finger was on its way to the old one. */ changed: 5_000, /** Words take longer to write. */ words: 60_000, /** So long words to a changed question are shown once more with the question as it is now. */ look: 15 * 60_000 };
const KEEP_MS = 7 * 86_400_000;
/** The same question asked again so soon gets the answer it has. */
const ANSWER_MS = 2 * 86_400_000;
/** So long a link for an account works. */
const LINK_MS = 60 * 60_000;
/** What was asked, before anything in it was hidden: two texts that look alike on the card are not the same question. */
export const print = (...what: unknown[]): string => createHash("sha256").update(JSON.stringify(what)).digest("hex");
/** Words that begin like this are a no, in either language, also behind a sign or a quotation mark. */
export const REFUSAL = /^[^\p{L}\d]*(?:(?:нет|no|nope|nah|not|не|ни|никогда|нельзя|стоп|стой|подожди|подождите|погоди|погодите|хватит|cancel|deny|reject|refuse|stop|wait|do not|don['’]?t|never)(?![\p{L}\d])|никак|отмен|отклон|отказ|откаж|запре|запрещ|останов)/u;
/** The whole message is a no, with no words of its own. */
export const PLAIN_NO = /^(do not|don['’]?t|never|refuse|deny|not|нет|no|не надо|не нужно|нельзя|стоп|отмена|отмени|отменить|отменяй|stop|cancel|запрещаю)$/;
/** The whole message is a yes, with no words of its own. */
export const PLAIN_YES = /^(да|ок|ok|yes|разрешаю|sure|go ahead|allow)$/;
/** Somewhere in the words there is a no: what they mean is for the user to say, by a second press. */
export const DOUBT = /(?<![\p{L}\d])(?:не|нет|ни|нельзя|против|стоп|стой|рано|потом|позже|позднее|завтра|пока|никогда|никто|ничего|ничто|no|nope|nah|not|never|against|later|tomorrow|skip|hold|postpone|stop|wait|cancel|deny|(?:никак|отлож|отстав|подожд|погод|отмен|отклон|отказ|откаж|запре|останов|хватит|refus|reject|forbid)\p{L}*|\p{L}+n['’]?t)(?![\p{L}\d])/u;
/** Signs without a word say nothing for certain. */
const WORDLESS = /^[^\p{L}]*$/u;
/** Longer words stay in the chat beside the card. */
const WORDS_SHOWN = 2500;
/** A card the user began, to say something to a line of a board: nobody waits for it. */
export const NOTE = "note:";
/** So long a bare text belongs to what the user last chose to write to. */
const WRITING_MS = 15 * 60_000;
/** The voice service tells the format by the ending of the name alone; without a right one it answers with an error. */
const recording = (sound: ArrayBuffer | Buffer, type: string) => {
  const plain = type.split(";")[0]!.trim().toLowerCase();
  const ending = { "audio/ogg": "ogg", "audio/opus": "ogg", "audio/webm": "webm", "video/webm": "webm", "audio/mp4": "m4a", "video/mp4": "mp4", "audio/x-m4a": "m4a", "audio/m4a": "m4a", "audio/aac": "m4a", "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav" }[plain] ?? "ogg";
  return new File([new Uint8Array(sound)], `voice.${ending}`, { type: plain });
};
/** The size Telegram gives out to bots. */
const VOICE_BYTES = 20_000_000;
/** Recordings are found again this long; the sound is kept only while it has not been understood. */
const HISTORY_MS = 30 * 86_400_000;

/** What a step tells the user. Code is what the program looks at; the text is only shown. */
export type ReplyCode = "delivered" | "noted" | "already" | "missed" | "textLost" | "textLostBb" | "textSent" | "cancelled" | "dead" | "pick" | "onlyBb" | "buttons" | "empty" | "quiet" | "voiceStale" | "changed" | "confirm" | "waits" | "tooLong" | "other";
export interface Told { code: ReplyCode; text: string; /** Comes back with the words when the user confirms them in the mini app. */ seal?: string }
const told = (code: ReplyCode, text: string): Told => ({ code, text });

interface Owner { id: number }
interface Link { code: string; until: number; bot: string }
export interface Row {
  id: number; thread: string; interaction: string; /** 0: the card has no message in this chat yet, it is sent at the next look. */ message: number | null; prompt: number | null; /** What the message `prompt` shows and would send. */ words: string | null; /** Since when the message shows this step, when it was not the first. */ stood: number;
  state: "open" | "busy" | "done"; step: number; head: string; ask: string; summary: string | null; answers: string; chosen: string;
  created: number; outcome: string | null; answered: number | null; reminded: number;
}

export const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });

export const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What better-sqlite3 and node:sqlite have in common. */
export interface Db {
  prepare(sql: string): { get(...args: any[]): unknown; all(...args: any[]): unknown[]; run(...args: any[]): { changes: number | bigint; lastInsertRowid: number | bigint } };
  exec(sql: string): unknown;
}
export interface Kv { get<T>(key: string): Promise<T | undefined | null>; set(key: string, value: any): Promise<unknown>; delete(key: string): Promise<unknown> }
export interface Settings { botToken: string; appUrl: string; appPort: string; bbUrl: string; childDelay: string; chatDelay: string; toolReminder: boolean; wordsMeanYes: boolean; apiPort: string; agentNames: string }

/** A place questions come from. */
export interface Source {
  /** Its cards have keys that begin with this. The empty prefix takes the rest. */
  prefix: string;
  /** Carries the answer. Throws when it did not arrive: the card stays open. Returns an outcome when the answer no longer fits. */
  deliver(row: Row, reply: Reply | null, words: string): Promise<string | void>;
  /** The outcome when nobody waits for an answer any more, otherwise null. */
  look?(row: Row): Promise<string | null>;
  /** False: what waits is no longer what the card shows, so neither a yes nor an answer must count. */
  same?(row: Row): Promise<boolean>;
  /** The user's own words on a permission request. */
  tell?(row: Row, text: string): Promise<void>;
}

export interface Host {
  db: Db;
  kv: Kv;
  log: { info(text: string): void; warn(text: string): void };
  settings(): Promise<Settings>;
  /** Read when a text is made, so a language change applies to the next message. */
  texts(): TelegramTexts;
  /** "en" or "ru", read the same way. */
  language(): "en" | "ru";
  userName(): string;
  /** The account is linked. The host keeps this for the rules, which are built synchronously. */
  setLinked(on: boolean): void;
  /** The plugin's own folder, where `api-token` is kept. */
  directory: string;
  sources: Source[];
  /** Brings a message to whoever `to` names, and wakes them. Without it answers are only fetched. */
  carry?(to: string, text: string): Promise<void>;
  /** Why nobody named `to` waits any more, or null. */
  stale?(to: string): Promise<string | null>;
  headOf?(to: string): Promise<Head>;
  /** Turns a recording into text. Without it the bot takes only typed words. */
  hear?(file: File): Promise<string>;
  /** Connected or linked: look for what was missed. */
  ready?(): Promise<void>;
  /** More for the mini app than the questions. */
  app?: { attach?: AppApi["attach"]; /** What the user wrote on lines of boards. */ answers?(): Answered[]; state(body: any): Promise<object>; calls: Record<string, (body: any) => Promise<unknown>> };
}

export const MIGRATIONS = [
  `CREATE TABLE asks (id INTEGER PRIMARY KEY AUTOINCREMENT, thread TEXT NOT NULL, interaction TEXT NOT NULL UNIQUE, message INTEGER, prompt INTEGER,
      state TEXT NOT NULL DEFAULT 'open', step INTEGER NOT NULL DEFAULT 0, head TEXT NOT NULL, ask TEXT NOT NULL, summary TEXT,
      answers TEXT NOT NULL DEFAULT '{}', chosen TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL)`,
    "ALTER TABLE asks ADD COLUMN outcome TEXT",
    "ALTER TABLE asks ADD COLUMN answered INTEGER",
    "ALTER TABLE asks ADD COLUMN reminded INTEGER NOT NULL DEFAULT 0",
    "CREATE TABLE endings (thread TEXT PRIMARY KEY, text TEXT NOT NULL, at INTEGER NOT NULL, due INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0)",
    "CREATE TABLE recordings (id INTEGER PRIMARY KEY AUTOINCREMENT, thread TEXT NOT NULL, at INTEGER NOT NULL, words TEXT NOT NULL DEFAULT '', type TEXT NOT NULL, sound BLOB)",
    "ALTER TABLE asks ADD COLUMN words TEXT",
    "ALTER TABLE asks ADD COLUMN stood INTEGER NOT NULL DEFAULT 0",
    // Where a bare text goes: the user chose to write to this step, at this time. Apart from the cards, so that it outlives them.
    "CREATE TABLE aim (one INTEGER PRIMARY KEY CHECK (one = 1), id INTEGER NOT NULL, step INTEGER NOT NULL, at INTEGER NOT NULL)",
];

/** One question an agent asks without waiting. */
export interface Asked { question: string; details?: string; options?: string[]; to?: string; from?: string; again?: boolean; asker?: { id: string; title: string } | undefined }
export interface AskState { id: number; state: "open" | "answered" | "closed"; answer: string | null; repeated?: boolean }

const apiBase = () => process.env.THREADBOARD_TELEGRAM || "https://api.telegram.org";

export function createCore(host: Host) {
  const { db } = host;
  const byId = db.prepare("SELECT * FROM asks WHERE id = ?");
  const known = db.prepare("SELECT 1 FROM asks WHERE interaction = ?");
  const claim = db.prepare("UPDATE asks SET state = 'busy' WHERE id = ? AND state = 'open'");
  const setState = db.prepare("UPDATE asks SET state = ? WHERE id = ?");
  const t = () => host.texts();
  /** The name agents use. Empty means "the user", with a capital only at the start of a sentence. */
  const who = () => {
    const name = host.userName().trim() || "the user";
    return { name, Name: name === "the user" ? "The user" : name };
  };

  const rowOf = (id: number) => byId.get(id) as Row | undefined;
  const openRows = () => db.prepare("SELECT * FROM asks WHERE state = 'open' AND message IS NOT NULL ORDER BY id").all() as Row[];

  let api: Api | null = null;
  let bot: string | null = null;
  let botToken: string | null = null;
  let trouble: string | null = "not started";
  /** After a reload the database is closed under a send that is still under way. */
  let live = true;

  /** Grows when the bot or the account changes: what was sent before that has a number of the old chat. */
  let era = 0;

  const owner = () => host.kv.get<Owner>("owner");

  /** Everything under way that may still write to the chat. Another bot, or another account, begins only when all of it has ended: a number of the old chat must never be used in the new one. */
  const running = new Set<Promise<unknown>>();
  function tracked<A extends unknown[], T>(work: (...args: A) => Promise<T>): (...args: A) => Promise<T> {
    return (...args) => {
      const mine = work(...args), quiet = mine.catch(() => {}).then(() => void running.delete(quiet));
      running.add(quiet);
      return mine;
    };
  }
  const settled = () => Promise.all([...running]);
  const ready = async () => api !== null && live && (await owner()) != null;
  const isKnown = (key: string) => known.get(key) !== undefined;
  const syncLinked = async () => host.setLinked((await owner()) != null);

  /** Cards whose last change arrived in Telegram. */
  const shown = new Set<number>();

  /** Takes a message out of the chat; it may be gone or too old already. */
  async function erase(message: number | null | undefined, from = era): Promise<void> {
    const me = await owner();
    if (api && me && message && from === era) await api("deleteMessage", { chat_id: me.id, message_id: message }).catch(() => {});
  }

  /** The changes of one message go one after the other: an older one must not arrive last. */
  const turns = new Map<number, Promise<unknown>>();
  function inTurn<T>(message: number, work: () => Promise<T>): Promise<T> {
    const mine = (turns.get(message) ?? Promise.resolve()).then(work);
    const quiet = mine.catch(() => {}).then(() => { if (turns.get(message) === quiet) turns.delete(message); });
    turns.set(message, quiet);
    return mine;
  }

  /** `now` makes the text when its turn has come; null: there is nothing to change any more. False: nobody knows what the message shows now. */
  async function edit(row: Row, now: () => Message | null): Promise<boolean> {
    const from = era;
    if (!row.message) return false;
    return inTurn(row.message, async () => {
      const me = await owner();
      if (!api || !me || from !== era) return false;
      const message = now();
      if (!message) return true;
      try {
        shown.delete(row.id);
        await api("editMessageText", { chat_id: me.id, message_id: row.message, ...content(message) });
        shown.add(row.id);
        return true;
      } catch (error) {
        if (/not modified/.test(why(error))) return true;
        host.log.warn(`edit: ${why(error)}`);
        return false;
      }
    });
  }

  /** Shows an open card as it stands. When its message cannot be changed the card comes as a new one: words must never go to a question the user has not seen. */
  async function show(id: number): Promise<void> {
    const row = rowOf(id);
    const now = () => { const at = rowOf(id); return at?.state === "open" && at.message === row!.message ? cardOf(at) : null; };
    if (!row || row.state !== "open" || (await edit(row, now))) return;
    if (Number(db.prepare("UPDATE asks SET message = 0 WHERE id = ? AND state = 'open' AND message = ?").run(id, row.message).changes) !== 1) return;
    await erase(row.message);
    await resend();
  }
  const cardOf = (row: Row) => card(row.id, JSON.parse(row.head), JSON.parse(row.ask), t(), row.step, row.summary, JSON.parse(row.chosen));

  let resending = false;
  /** Sends the open cards that have no message in this chat. What cannot be sent now is tried again. */
  async function resend(): Promise<void> {
    if (resending || !(await ready())) return;
    resending = true;
    try {
      for (const { id } of openRows().filter((r) => r.message === 0)) {
        const row = rowOf(id);
        if (row?.state !== "open" || row.message !== 0) continue;
        const from = era, sent = await say(...asSent(cardOf(row))).catch((error) => {
          // One card that Telegram does not take must not hold up the others.
          if (!(error instanceof TelegramError) || error.code !== 400) throw error;
          host.log.warn(`resend: ${why(error)}`);
          return undefined;
        });
        if (sent === undefined) continue;
        if (!sent || from !== era) break;
        // Answered or gone on to the next question meanwhile: then this message shows the wrong one.
        if (Number(db.prepare("UPDATE asks SET message = ? WHERE id = ? AND state = 'open' AND message = 0 AND step = ? AND chosen = ?").run(sent.message_id, row.id, row.step, row.chosen).changes) !== 1) await erase(sent.message_id);
        else stand(row.id);
      }
      // Words whose message could not be sent wait here and are shown now.
      for (const { id } of openRows()) {
        const row = rowOf(id);
        if (row?.state === "open" && row.message && row.words && !row.prompt && !confirming.has(id)) await confirm(row, row.words);
      }
    } catch (error) {
      host.log.warn(`resend: ${why(error)}`);
    } finally {
      resending = false;
    }
  }
  /** From now on the message shows the step the card is at. */
  const stand = (id: number) => db.prepare("UPDATE asks SET stood = ? WHERE id = ?").run(Date.now(), id);
  const asSent = (message: Message): [string, object] => { const { text, ...rest } = content(message); return [text, rest]; };

  /** Another bot or another account: the numbers of messages mean other messages there, so no open card keeps its own. */
  function strand(): void {
    db.prepare("DELETE FROM asks WHERE state != 'done' AND interaction LIKE ?").run(`${NOTE}%`);
    db.exec("UPDATE asks SET message = 0, prompt = NULL, words = NULL WHERE state != 'done' AND message IS NOT NULL");
    aim(null);
    asked.clear();
    era++;
  }

  const say = async (text: string, extra: object = {}, from = era) => {
    const me = await owner();
    return api && me && from === era ? api<{ message_id: number }>("sendMessage", { chat_id: me.id, text, ...extra }) : null;
  };

  async function finish(row: Row, outcome: string): Promise<void> {
    db.prepare("UPDATE asks SET state = 'done', outcome = ?, answered = ? WHERE id = ?").run(outcome, Date.now(), row.id);
    // Read anew: the bot may have changed while the answer was on its way.
    const now = rowOf(row.id) ?? row, from = era;
    await edit(now, () => closed(JSON.parse(row.head), JSON.parse(row.ask), row.summary, outcome, t()));
    await erase(now.prompt, from);
  }

  /** Closes an open card. False when it was answered in the meantime. */
  async function close(row: Row, outcome: string): Promise<boolean> {
    if (Number(claim.run(row.id).changes) !== 1) return false;
    await finish(row, outcome);
    return true;
  }

  /** Sends the card of a question. Without a message the row goes again, so that the next look tries once more. */
  async function post(to: string, key: string, head: Head, ask: Ask, summary: string | null = null): Promise<number> {
    const me = await owner();
    if (!api || !me) throw new Error(t().cli.notLinked);
    const id = Number(db.prepare("INSERT INTO asks (thread, interaction, head, ask, summary, created) VALUES (?, ?, ?, ?, ?, ?)").run(to, key, JSON.stringify(head), JSON.stringify(ask), summary, Date.now()).lastInsertRowid);
    const from = era;
    try {
      const sent = await api<{ message_id: number }>("sendMessage", { chat_id: me.id, ...content(card(id, head, ask, t(), 0, summary)) });
      db.prepare("UPDATE asks SET message = ? WHERE id = ?").run(from === era ? sent.message_id : 0, id);
      return id;
    } catch (error) {
      if (live) db.prepare("DELETE FROM asks WHERE id = ? AND message IS NULL").run(id);
      throw error;
    }
  }

  /** The question took the place of another shortly before `at`: the user may have been answering what stood there. The time stands in the row, so it survives a restart. */
  const placeOf = (row: Row): number => (JSON.parse(row.head) as Head).first ?? row.id;
  const justChanged = (row: Row, ms: number, at = Date.now()) => (JSON.parse(row.head) as Head).changed === true && at - row.created < ms;

  /** A changed question takes the place of the old one in the same message, so the chat brings nothing new. The card is a new one: the old buttons are dead. Null: the old one was answered in the meantime. */
  async function change(row: Row, key: string, ask: Ask, mark?: string, asker?: Head["asker"]): Promise<number | null> {
    const me = await owner();
    if (!api || !me || Number(claim.run(row.id).changes) !== 1) return null;
    const head: Head = { ...(JSON.parse(row.head) as Head), changed: false, asker, first: placeOf(row), ...(mark ? { print: mark } : {}) }, now: Head = { ...head, changed: true };
    const from = era;
    // The old question ends before the message changes: from here on nothing can answer it, whatever becomes of the edit.
    db.prepare("UPDATE asks SET state = 'done', message = NULL WHERE id = ?").run(row.id);
    const id = Number(db.prepare("INSERT INTO asks (thread, interaction, head, ask, created) VALUES (?, ?, ?, ?, ?)").run(row.thread, key, JSON.stringify(now), JSON.stringify(ask), Date.now()).lastInsertRowid);
    try {
      if (!row.message) throw new Error("no message yet");
      const message = row.message;
      await inTurn(message, async () => {
        if (!api || from !== era) throw new Error("the bot has changed");
        await api("editMessageText", { chat_id: me.id, message_id: message, ...content(card(id, now, ask, t())) });
      });
    } catch (error) {
      if (!live) throw error;
      // The user deleted the message, or nobody knows what it shows now: it goes, and the question comes as a new one.
      host.log.warn(`change: ${why(error)}`);
      db.prepare("UPDATE asks SET head = ?, message = 0 WHERE id = ?").run(JSON.stringify(head), id);
      await erase(row.message, from);
      await erase(row.prompt, from);
      await resend();
      return id;
    }
    db.prepare("UPDATE asks SET message = ?, created = ? WHERE id = ?").run(from === era ? row.message : 0, Date.now(), id);
    await erase(row.prompt, from);
    return id;
  }

  // Questions asked by command: the agent works on, the answer comes to it

  const own: Source = {
    prefix: "ask:",
    async deliver(row, _reply, words) {
      const q = (JSON.parse(row.ask) as Extract<Ask, { type: "question" }>).questions[0]!;
      const { asker } = JSON.parse(row.head) as Head, { title, details } = parts(q.prompt);
      const { name, Name } = who();
      const agent = t().agent;
      // The user's words come first and what an agent wrote is quoted, so that no question can carry an answer of its own.
      const shown = details ? agent.shown(asker ? agent.askingThread : agent.question, name, details.replace(/^/gm, "> ")) : "";
      const whoAsked = asker ? asker.id === "outside" ? agent.programAsked : agent.threadAsked(asker.id) : agent.youAsked;
      if (row.thread && host.carry) await host.carry(row.thread, agent.answered(Name, words, whoAsked, title, shown));
    },
    look: async (row) => (row.thread && host.stale ? host.stale(row.thread) : null),
  };
  const sources = [own, ...host.sources].sort((a, b) => b.prefix.length - a.prefix.length);
  const sourceOf = (row: Row) => sources.find((s) => row.interaction.startsWith(s.prefix))!;

  const stateOf = (row: Row): AskState => ({ id: row.id, state: row.state !== "done" ? "open" : row.outcome?.startsWith("✅") ? "answered" : "closed", answer: row.state === "done" ? (row.outcome ?? "").replace(/^\S+\s/, "") : null });

  /** Asks once: the same question of the same agent is not sent again while it waits or when it was just answered. */
  let asking: Promise<unknown> = Promise.resolve();
  /** One after the other: two calls at once would both find the same old card. */
  function ask(input: Asked): Promise<AskState> {
    const next = asking.then(() => tracked(askNow)(input));
    asking = next.catch(() => {});
    return next;
  }
  async function askNow({ question, details = "", options = [], to = "", from = "", again = false, asker }: Asked): Promise<AskState> {
    const mark = print(question, details, options);
    const title = clean(question).replace(/\s+/g, " ");
    // One line each: a line break in a button could pass for more words of the user.
    options = options.map((o) => clean(o).replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " "));
    const copy = t();
    if (!title) throw new Error(copy.cli.emptyQuestion);
    if (title.length > 200) throw new Error(copy.cli.longQuestion);
    const shown = clean(details);
    if (shown.length > 1500) throw new Error(copy.cli.longDetails);
    if (options.length > 6 || options.some((o) => !o.trim() || o.length > 60) || new Set(options).size !== options.length) throw new Error(copy.cli.badOptions);
    const prompt = [title, shown].filter(Boolean).join("\n\n");
    const same = (db.prepare("SELECT * FROM asks WHERE interaction LIKE 'ask:%' AND thread = ? AND created > ? ORDER BY id DESC").all(to, Date.now() - KEEP_MS) as Row[])
      .filter((row) => {
        const head = JSON.parse(row.head) as Head;
        return head.asker?.id === asker?.id && (asker?.id !== "outside" || head.asker?.title === asker.title) && (to || head.title === (clean(from) || copy.agentName));
      })
      .find((row) => (JSON.parse(row.ask) as Extract<Ask, { type: "question" }>).questions[0]!.prompt.split("\n\n")[0] === title);
    // The user answered what stood on the card: other details or other answers make another question.
    const was = same && (JSON.parse(same.ask) as Extract<Ask, { type: "question" }>).questions[0]!;
    const equal = was?.prompt === prompt && JSON.stringify(was.options.map((o) => o.label)) === JSON.stringify(options.map(clean)) && (JSON.parse(same!.head) as Head).print === mark;
    if (same && equal && (same.state !== "done" || (!again && same.outcome?.startsWith("✅") && (same.answered ?? 0) > Date.now() - ANSWER_MS))) return { ...stateOf(same), repeated: true };
    const head: Head = { ...(to && host.headOf ? await host.headOf(to) : { title: clean(from) || copy.agentName, place: "", link: null }), ...(asker ? { asker } : {}), print: mark };
    const key = `ask:${randomBytes(8).toString("hex")}`, card: Ask = { type: "question", via: "message", questions: [{ id: "q", prompt, multi: false, freeText: true, options: options.map((label, i) => ({ value: String(i), label: clean(label) })) }] };
    const id = (same && !equal && same.state === "open" ? await change(same, key, card, mark, asker) : null) ?? (await post(to, key, head, card));
    return stateOf(rowOf(id)!);
  }

  const lookUp = (id: number): AskState | null => {
    const row = rowOf(id);
    return row?.interaction.startsWith("ask:") ? stateOf(row) : null;
  };

  /** Takes a question back that needs no answer any more. */
  const drop = tracked(async (id: number): Promise<boolean> => {
    const row = rowOf(id);
    return row !== undefined && sourceOf(row).prefix !== "" && close(row, t().answerNoLongerNeeded);
  });

  /** Closes the cards nobody waits for. */
  async function follow(): Promise<void> {
    for (const row of openRows()) {
      const outcome = await sourceOf(row).look?.(row).catch((error) => (host.log.warn(`${row.interaction}: ${why(error)}`), null));
      if (outcome) await close(row, outcome);
    }
  }

  async function tell(row: Row, verdict: string, words: string): Promise<boolean> {
    const asked = JSON.parse(row.ask) as Ask;
    const { Name } = who();
    try {
      await sourceOf(row).tell!(row, t().agent.permission(Name, verdict, asked.type === "approval" ? asked.detail.slice(0, 300) : "", words));
      return true;
    } catch (error) {
      host.log.warn(`${row.thread}: words not delivered, ${why(error)}`);
      return false;
    }
  }

  /** Carries one answer to whoever asked. The first answer counts, wherever it came from. */
  async function deliver(row: Row, reply: Reply | null, words: string, outcome: string, note?: { verdict: string; words: string }): Promise<Told> {
    const copy = t();
    if (Number(claim.run(row.id).changes) !== 1) return told("already", copy.already);
    const source = sourceOf(row);
    let other: string | void, early = false;
    try {
      const { type, yes } = JSON.parse(row.ask) as { type: Ask["type"]; yes?: Reply | null };
      // The same question may have got other words meanwhile.
      if (type === "question" && source.same && !(await source.same(row))) {
        await finish(row, copy.requestChanged);
        return told("other", copy.requestChanged.replace(/^\S+\s/, ""));
      }
      if (yes && JSON.stringify(reply) === JSON.stringify(yes)) {
        if (source.same && !(await source.same(row))) {
          await finish(row, copy.requestChanged);
          return told("other", copy.requestChanged.replace(/^\S+\s/, ""));
        }
        // The words go first: a condition that did not arrive must not leave the agent with a bare yes.
        if (note) {
          // Answered in bb meanwhile: then the words are about nothing.
          if (await source.look?.(row)) throw new Error("no longer waits");
          if (!(await tell(row, note.verdict, note.words))) throw new Error("the words did not arrive");
          early = true;
          note = undefined;
          // Sending took time; bb itself does not compare what is allowed with what was shown.
          if (source.same && !(await source.same(row))) {
            await tell(row, copy.agent.notPassed, words);
            await finish(row, copy.requestChanged);
            return told("other", copy.requestChanged.replace(/^\S+\s/, ""));
          }
        }
      }
      other = await source.deliver(row, reply, words);
    } catch (error) {
      host.log.warn(`${row.interaction}: answer not taken, ${why(error)}`);
      const now = await source.look?.(row).catch(() => null);
      if (early) await tell(row, copy.agent.notPassed, words);
      if (now) {
        await finish(row, now);
        return told("already", copy.already);
      }
      setState.run("open", row.id);
      return told("missed", copy.missed);
    }
    if (note && !(await tell(row, note.verdict, note.words))) {
      await finish(row, `${outcome}\n\n${copy.textNotReached}`);
      return told("textLost", copy.textLost);
    }
    await finish(row, other || outcome);
    return other ? told("other", other.replace(/^\S+\s/, "")) : told("delivered", copy.delivered);
  }

  /** Keeps the answer to one question and goes to the next one or delivers all. */
  async function takeAnswer(row: Row, ask: Extract<Ask, { type: "question" }>, answer: Answer): Promise<Told> {
    const copy = t();
    const answers = { ...JSON.parse(row.answers), [ask.questions[row.step]!.id]: answer };
    const step = row.step + 1;
    if (step < ask.questions.length) {
      const moved = db.prepare("UPDATE asks SET state = 'busy', answers = ?, step = ?, chosen = '[]', prompt = NULL, words = NULL WHERE id = ? AND state = 'open' AND step = ?").run(JSON.stringify(answers), step, row.id, row.step);
      if (Number(moved.changes) !== 1) return told("already", copy.already);
      // Nothing can answer the next question before the message shows it.
      const next = rowOf(row.id)!, from = era;
      let there = false;
      try {
        await erase(row.prompt, from);
        there = await edit(next, () => cardOf(next));
      } finally {
        // Whatever went wrong, the card opens again; without a message it is sent anew.
        if (live) db.prepare(`UPDATE asks SET state = 'open', stood = ?${there ? "" : ", message = 0"} WHERE id = ? AND state = 'busy'`).run(Date.now(), row.id);
      }
      if (!there) {
        await erase(next.message, from);
        await resend();
      }
      return told("noted", copy.noted);
    }
    const words = ask.questions.map((q) => answerText(q, answers[q.id], copy)).join("; ");
    return deliver(row, ask.via === "message" ? null : answerReply(ask.via, answers), words, `✅ ${words}`);
  }

  async function press(row: Row, step: number, action: string): Promise<Told> {
    const copy = t();
    const ask = JSON.parse(row.ask) as Ask;
    if (row.state !== "open" || step !== row.step || ask.type === "elsewhere") return told("already", copy.already);
    if (action === "cancel") {
      if (aimedAt()?.id === row.id) aim(null);
      if (row.interaction.startsWith(NOTE)) await forget(row);
      else {
        db.prepare("UPDATE asks SET prompt = NULL, words = NULL WHERE id = ?").run(row.id);
        await erase(row.prompt);
      }
      return told("cancelled", copy.cancelled);
    }
    if (action === "own") {
      // Everything below belongs to the bot of this moment. The older choice ends at once: when this one fails, no bare text goes back to it.
      const from = era;
      aim({ ...NOBODY, at: Date.now() });
      const once = (await host.settings()).wordsMeanYes;
      const hint = ask.type === "approval" ? ask.yes ? once ? copy.hintAllow : copy.hintAllowAsk : copy.hintNoAllow : copy.hintAnswer;
      const sent = await say(hint, { reply_parameters: { message_id: row.message, allow_sending_without_reply: true }, reply_markup: { inline_keyboard: [[cancel(row.id, step, copy)]] } }, from);
      await erase(row.prompt, from);
      // Meanwhile another bot or account, or the next question: this message must not take answers for it.
      if (!sent || from !== era) return told("already", copy.already);
      if (Number(db.prepare("UPDATE asks SET prompt = ?, words = NULL WHERE id = ? AND step = ? AND state = 'open'").run(sent.message_id, row.id, step).changes) !== 1) {
        await erase(sent.message_id, from);
        return told("already", copy.already);
      }
      // What was promised here holds, whatever becomes of the setting.
      db.prepare("UPDATE asks SET head = ? WHERE id = ?").run(JSON.stringify({ ...(JSON.parse(rowOf(row.id)!.head) as Head), twice: !once }), row.id);
      aim(ask.type === "question" ? { id: row.id, step, at: Date.now() } : null);
      return told("quiet", "");
    }
    if (ask.type === "approval") {
      // Words of the user wait for their own press: a bare yes would leave them behind.
      if (action === "yes" && ask.yes && row.words) return told("waits", copy.wordsWait);
      if (action === "yes" && ask.yes) return deliver(row, ask.yes, "", copy.yesMark);
      if (action === "no") return deliver(row, ask.no, "", copy.noMark);
      return told("dead", copy.dead);
    }
    const q = ask.questions[row.step]!;
    const chosen: string[] = JSON.parse(row.chosen);
    if (action === "done" && q.multi) return chosen.length > 0 ? takeAnswer(row, ask, { selected: chosen }) : told("pick", copy.pick);
    const option = /^\d+$/.test(action) ? q.options[Number(action)] : undefined;
    if (!option) return told("dead", copy.dead);
    if (!q.multi) return takeAnswer(row, ask, { selected: [option.value] });
    const next = chosen.includes(option.value) ? chosen.filter((v) => v !== option.value) : [...chosen, option.value];
    db.prepare("UPDATE asks SET chosen = ? WHERE id = ?").run(JSON.stringify(next), row.id);
    await show(row.id);
    return told("quiet", "");
  }

  /** Words on a permission request mean yes, unless they begin with a no. The user must have seen that they do: by the setting, or by a second press (`sure`). */
  async function judge(row: Row, ask: Extract<Ask, { type: "approval" }>, words: string, sure: boolean, twice: boolean): Promise<Told> {
    const copy = t();
    const plain = words.toLowerCase().replace(/\s+/g, " ").replace(/[.!\s]+$/, "");
    if (PLAIN_NO.test(plain)) return deliver(row, ask.no, "", copy.noMark);
    if (REFUSAL.test(plain)) return deliver(row, ask.no, words, copy.noWithWords(words), { verdict: copy.agent.refused, words });
    // A yes covers only what the message showed; without that the request stays open.
    if (!ask.yes) return (await tell(row, copy.agent.undecided, words)) ? told("textSent", copy.textSent) : told("textLostBb", copy.textLostBb);
    if (PLAIN_YES.test(plain)) return row.words && !sure ? told("waits", copy.wordsWait) : deliver(row, ask.yes, "", copy.yesMark);
    if (!sure && (twice || (JSON.parse(row.head) as Head).twice || !(await host.settings()).wordsMeanYes || DOUBT.test(plain) || WORDLESS.test(plain))) return told("confirm", copy.confirmFirst);
    return deliver(row, ask.yes, words, copy.yesWithWords(words), { verdict: copy.agent.allowed, words });
  }

  /** Typed words, from the chat or the mini app. */
  async function takeWords(row: Row, words: string, sure = false, twice = false): Promise<Told> {
    const ask = JSON.parse(row.ask) as Ask;
    if (ask.type === "elsewhere") return told("onlyBb", t().onlyBb);
    if (ask.type === "approval") return judge(row, ask, words, sure, twice);
    return ask.questions[row.step]!.freeText ? takeAnswer(row, ask, { selected: JSON.parse(row.chosen), freeText: words }) : told("buttons", t().buttons);
  }

  /** The question or line the user last chose to write to. Never a permission: words to that count only as a reply to its message. */
  function aim(to: { id: number; step: number; at: number } | null): void {
    // Written at once, so that no older choice comes back after a restart.
    if (to) db.prepare("INSERT OR REPLACE INTO aim (one, id, step, at) VALUES (1, ?, ?, ?)").run(to.id, to.step, to.at);
    else db.exec("DELETE FROM aim");
  }
  /** The user has turned to something that is not there, or takes no bare text: the next one goes nowhere. */
  const NOBODY = { id: -1, step: 0 };
  const aimedAt = () => (db.prepare("SELECT id, step, at FROM aim").get() as { id: number; step: number; at: number } | undefined) ?? null;

  /** The user goes from the mini app to the chat to answer there: the bot asks for the words. */
  const begin = tracked(async (id: number, step: number): Promise<boolean> => {
    const row = rowOf(id);
    if (!row || row.state !== "open" || row.step !== step) return false;
    return (await press(row, step, "own")).code === "quiet";
  });

  /** The same for something nobody asked about. Only one such card stands in the chat; one left without words goes. */
  async function note(to: string, key: string, head: Head, prompt: string): Promise<void> {
    for (const row of openRows().filter((r) => r.interaction.startsWith(NOTE))) await forget(row);
    const id = await post(to, `${NOTE}${key}:${randomBytes(4).toString("hex")}`, { ...head, note: true }, { type: "question", via: "message", questions: [{ id: "q", prompt, multi: false, freeText: true, options: [] }] });
    aim({ id, step: 0, at: Date.now() });
  }

  async function forget(row: Row): Promise<void> {
    if (Number(claim.run(row.id).changes) !== 1) return;
    setState.run("done", row.id);
    const from = era;
    await erase(row.message, from);
    await erase(row.prompt, from);
  }

  /** Everything the mini app shows. */
  async function appState(body: any) {
    const { wordsMeanYes } = await host.settings();
    const show = (row: Row) => {
      const ask = JSON.parse(row.ask) as Ask;
      const question = ask.type === "question" ? ask.questions[row.step]! : null;
      return {
        id: row.id, step: row.step, thread: row.thread, head: JSON.parse(row.head) as Head, type: ask.type, created: row.created, ...(row.summary ? { summary: parts(row.summary).title, details: parts(row.summary).details } : { summary: null, details: "" }),
        ...(ask.type === "approval" ? { detail: ask.detail, note: ask.note, canAllow: ask.yes !== null, asksTwice: !wordsMeanYes } : {}),
        ...(ask.type === "elsewhere" ? { summary: ask.title } : {}),
        ...(question && ask.type === "question" ? { question: { prompt: parts(question.prompt).title, details: parts(question.prompt).details, multi: question.multi, freeText: question.freeText, options: question.options.map((o) => ({ label: clean(o.label), description: clean(o.description ?? "") })) },
          chosen: question.options.flatMap((o, i) => ((JSON.parse(row.chosen) as string[]).includes(o.value) ? [i] : [])), steps: ask.questions.length } : {}),
      };
    };
    const done = db.prepare("SELECT * FROM asks WHERE state = 'done' AND outcome IS NOT NULL ORDER BY answered DESC LIMIT 50").all() as Row[];
    const lines = (host.app?.answers?.() ?? []).filter((l) => l.at > Date.now() - KEEP_MS);
    // An answer to a line may have had a card in the chat too. The line knows the words also when they were written on the board, so it stands for both.
    const onLine = (row: Row) => lines.some((l) => [`board:${l.board}:${l.id}:`, `${NOTE}${l.board}:${l.id}:`].some((k) => row.interaction.startsWith(k)) && l.at >= row.created && l.at <= row.answered! + 5_000);
    return {
      language: host.language(),
      ...(await host.app?.state(body)),
      // Who asked first is answered first, and a new question does not push away the one being read.
      waiting: openRows().filter((r) => !r.interaction.startsWith(NOTE)).sort((a, b) => placeOf(a) - placeOf(b)).map(show),
      answered: [...lines.map((l) => ({ id: `line:${l.n}`, head: { title: clean(l.title || l.board), place: "", link: null }, section: l.section, asked: clean(l.text), more: Boolean(l.details || l.options.length), outcome: `✅ ${clean(l.answer)}`, answered: l.at as number | null })), ...done.filter((row) => !onLine(row)).map((row) => {
        const ask = JSON.parse(row.ask) as Ask;
        const asked = ask.type === "question" ? ask.questions.map((q) => parts(q.prompt).title).join("\n") : ask.type === "approval" ? (row.summary && parts(row.summary).title) ?? ask.detail.slice(0, 200) : ask.title;
        return { id: row.id, head: JSON.parse(row.head) as Head, asked, more: whole(row) !== null, outcome: clean(row.outcome!), answered: row.answered };
      })].sort((a, b) => b.answered! - a.answered!).slice(0, 50),
      // The page asks every few seconds; the long texts go only for the one the user opens.
      ...(typeof body?.whole === "string" ? { whole: lines.filter((l) => `line:${l.n}` === body.whole).map((l) => ({ questions: [{ title: clean(l.text), details: clean(l.details), options: l.options.map((o) => ({ label: clean(o), description: "" })) }] }))[0] ?? null } : {}),
      ...(Number.isInteger(body?.whole) ? { whole: done.filter((row) => row.id === body.whole).map(whole)[0] ?? null } : {}),
    };
  }

  /** Everything an answered card had said, beyond its headline. Null: that was all. */
  function whole(row: Row) {
    const ask = JSON.parse(row.ask) as Ask;
    if (ask.type === "approval") return { details: row.summary ? parts(row.summary).details : "", detail: ask.detail, note: ask.note };
    if (ask.type !== "question") return null;
    const questions = ask.questions.map((q) => ({ ...parts(q.prompt), options: q.options.map((o) => ({ label: clean(o.label), description: clean(o.description ?? "") })) }));
    return questions.some((q) => q.details || q.options.length) ? { questions } : null;
  }

  /** Words the mini app was asked to confirm, by card. The page cannot say by itself that the user has seen them. */
  const asked = new Map<number, { words: string; seal: string }>();

  /** One answer from the mini app: a button or words. */
  async function appAnswer(body: any): Promise<Told> {
    const row = rowOf(Number(body?.id));
    if (!row || row.state !== "open" || row.step !== body.step) return told("already", t().already);
    if (typeof body.words === "string" && body.words.trim()) {
      const words = body.words.trim();
      if (words.length > 4000) return told("tooLong", t().longAnswer);
      const before = asked.get(row.id);
      const result = await takeWords(row, words, before !== undefined && before.words === words && before.seal === body.seal, body.twice !== false);
      if (result.code === "confirm") {
        // Only an answer that arrived brings the seal, so a repeated request confirms nothing.
        const seal = randomBytes(8).toString("hex");
        asked.set(row.id, { words, seal });
        return { ...result, seal };
      }
      if (result.code !== "missed") asked.delete(row.id);
      return result;
    }
    return typeof body.action === "string" && body.action !== "own" ? press(row, row.step, body.action) : told("empty", t().empty);
  }

  /** The button beside the message field of the chat. */
  async function menuButton(): Promise<void> {
    const me = await owner();
    const { appUrl } = await host.settings();
    if (!api || !me || !appUrl) return;
    await api("setChatMenuButton", { chat_id: me.id, menu_button: { type: "web_app", text: t().menuOpen, web_app: { url: appUrl } } }).catch((error) => host.log.warn(why(error)));
  }

  async function write(message: any): Promise<void> {
    const copy = t();
    const to = message.reply_to_message?.message_id as number | undefined;
    const all = openRows(), open = all.filter((r) => r.message), voice = message.voice ?? message.audio;
    // Words take time to write and to arrive. What counts is when they were sent. Telegram names only the second.
    const wrote = message.date ? message.date * 1000 : Date.now();
    const last = aimedAt(), aimed = last && wrote - last.at < WRITING_MS ? last : null;
    const chosen = aimed ? open.find((r) => r.id === aimed.id) : undefined;
    // A reply turns away from the older choice, also when its card is closed or takes no words.
    if (to !== undefined) aim({ ...NOBODY, at: Date.now() });
    // What the user was writing to is closed or has changed, or these words were sent before the choice: they are not for whatever else is open. The choice stays, so that a third message goes nowhere either.
    if (to === undefined && aimed && (!chosen || wrote + 1000 <= aimed.at)) return void (await say(copy.whichOne));
    // A bare text may be meant for anything, so it never decides about a permission: that takes a button or a reply. A recording is shown to the user first.
    // A card that is being answered, changed, or goes to its next question is not here now, but the words may be meant for it.
    const busy = db.prepare("SELECT 1 FROM asks WHERE state = 'busy' OR (state = 'open' AND message IS NULL AND head LIKE '%\"changed\":true%')").get() !== undefined;
    const only = open.length === 1 && !busy && (voice || (JSON.parse(open[0]!.ask) as Ask).type !== "approval") ? open[0] : undefined;
    // A reply names its request. A bare text belongs to what the user has just chosen to write to, or to the only request there is.
    const row = to !== undefined ? open.find((r) => r.message === to || r.prompt === to) : chosen ?? only;
    if (!row) return void (await say(to !== undefined || open.length === 0 ? copy.closedQuestion : busy ? copy.whichOne : open.length === 1 ? copy.unclear : copy.several));
    const asks = JSON.parse(row.ask) as Ask;
    // What the user writes next without a reply is more of this answer, not one to another card.
    // Without a reply that matters only while the same card has more questions: a later card may be answered at once.
    if (asks.type === "question" && (to !== undefined || row.step + 1 < asks.questions.length)) aim({ id: row.id, step: row.step, at: Date.now() });
    // A text sent before the question was there cannot be its answer (Telegram counts whole seconds).
    if (wrote + 1000 <= row.stood || justChanged(row, pace.words, wrote) || (to === undefined && wrote + 1000 < row.created)) return void (await say(copy.changedNow));
    // Words of somebody else, or perhaps to the question as it was: the user sees them beside the question and presses.
    const foreign = Boolean(message.forward_origin ?? message.forward_date ?? message.via_bot), unsure = foreign || justChanged(row, pace.look, wrote)
      // The same second: nobody knows which came first.
      || wrote < row.stood
      // The next step of what the user was writing to: more of the last answer, or this one?
      || (to === undefined && aimed !== null && aimed.step !== row.step) || (to === undefined && aimed !== null && wrote < aimed.at);
    // They must not push out the user's own words that still wait.
    if (foreign && row.words) return void (await say(copy.wordsWait));
    if (voice && host.hear) return hear(row, voice, unsure, String(message.caption ?? "").trim());
    if (typeof message.text !== "string" || !message.text.trim()) return void (await say(host.hear ? copy.onlyTextVoice : copy.onlyText));
    const typed = message.text.trim();
    // A yes to the message that shows waiting words means those words.
    const agreed = !foreign && row.words && to === row.prompt && PLAIN_YES.test(typed.toLowerCase().replace(/[.!\s]+$/, ""));
    if (unsure && !agreed && asks.type !== "elsewhere") return confirm(row, typed);
    const from = era;
    const result = await (agreed ? takeWords(row, row.words!, true) : takeWords(row, typed));
    if (result.code === "confirm") return confirm(row, typed, false, from);
    if (result.code !== "delivered" && result.code !== "noted") return void (await say(result.text));
    // The card shows the question with the answer; the same words below it only repeat them.
    if (shown.has(row.id) && message.text.length <= WORDS_SHOWN) await erase(message.message_id);
  }

  /** Turns a recording into text and keeps it in the history of its thread. The sound is written down first, so it survives a voice service that fails. */
  async function listen(thread: string, sound: ArrayBuffer | Buffer, type: string): Promise<string> {
    db.prepare("DELETE FROM recordings WHERE at < ?").run(Date.now() - HISTORY_MS);
    const { lastInsertRowid } = db.prepare("INSERT INTO recordings (thread, at, type, sound) VALUES (?, ?, ?, ?)").run(thread, Date.now(), type, Buffer.from(new Uint8Array(sound)));
    return understand(Number(lastInsertRowid));
  }

  /** The words of a kept recording; "" when nothing was understood. */
  async function understand(id: number): Promise<string> {
    const one = db.prepare("SELECT words, type, sound FROM recordings WHERE id = ?").get(id) as { words: string; type: string; sound: Uint8Array | null } | undefined;
    if (!one?.sound || !host.hear) return one?.words ?? "";
    const words = await host.hear(recording(Buffer.from(one.sound), one.type)).then((text) => clean(text).trim(), (error) => (host.log.warn(`voice: ${why(error)}`), ""));
    if (words) db.prepare("UPDATE recordings SET words = ?, sound = NULL WHERE id = ?").run(words, id);
    return words;
  }

  /** What the user has said to one thread, the newest first. */
  const recordings = (thread: string) => db.prepare("SELECT id, at, words FROM recordings WHERE thread = ? ORDER BY id DESC LIMIT 200").all(thread);

  /** Shows words that wait for a second press, as a reply to their card. They stand in the row until they are delivered or called off. */
  const confirming = new Set<number>();
  async function confirm(row: Row, words: string, spoken = false, from = era): Promise<void> {
    if (from !== era) return;
    if (words.length > 3000) return void (await say(t().tooLong));
    // Kept first: when the message cannot be sent now, the next look sends it.
    if (Number(db.prepare("UPDATE asks SET prompt = NULL, words = ? WHERE id = ? AND step = ? AND state = 'open'").run(words, row.id, row.step).changes) !== 1) return void (await say(t().closedQuestion));
    // At once, or the look of `resend` shows the same words a second time.
    confirming.add(row.id);
    try {
      await erase(row.prompt, from);
      await showWords(row, words, spoken);
    } finally {
      confirming.delete(row.id);
    }
  }
  async function showWords(row: Row, words: string, spoken: boolean): Promise<void> {
    const copy = t(), ask = JSON.parse(row.ask) as Ask;
    const from = era;
    const yes = ask.type === "approval" && ask.yes && !REFUSAL.test(words.toLowerCase());
    const text = ask.type === "question" ? copy.sendWords(cut(parts(ask.questions[row.step]!.prompt).title, 300), words) : spoken || !yes ? copy.heard(words) : copy.wrote(words);
    let sent;
    try {
      sent = await say(text, { reply_parameters: { message_id: row.message, allow_sending_without_reply: false },
      reply_markup: { inline_keyboard: [[{ text: yes ? copy.yesTheseWords : copy.sendToAgent, callback_data: `${row.id}.${row.step}.heard` }], [cancel(row.id, row.step, copy)]] } });
    } catch (error) {
      // The user has deleted the card. A yes without it would stand alone, so the card comes again first.
      if (!(error instanceof TelegramError) || error.code !== 400) throw error;
      if (!/repl/i.test(error.message)) {
        // Telegram does not take these words at all: trying again would never end.
        db.prepare("UPDATE asks SET words = NULL WHERE id = ? AND words = ?").run(row.id, words);
        return void (await say(copy.tooLong));
      }
      db.prepare("UPDATE asks SET message = 0 WHERE id = ? AND state = 'open' AND message = ?").run(row.id, row.message);
      return;
    }
    if (!sent || from !== era) return;
    // Answered meanwhile in the mini app: these words must not wait at the next question.
    if (Number(db.prepare("UPDATE asks SET prompt = ? WHERE id = ? AND step = ? AND state = 'open' AND words = ?").run(sent.message_id, row.id, row.step, words).changes) !== 1) await erase(sent.message_id);
  }

  /** The recording stays in the chat: the card shows what was understood, and the user can compare. */
  async function hear(row: Row, voice: any, unsure: boolean, caption: string): Promise<void> {
    const copy = t();
    const { type } = JSON.parse(row.ask) as Ask, permission = type === "approval", from = era;
    if (voice.file_size > VOICE_BYTES) return void (await say(copy.voiceTooLong));
    let words = "";
    try {
      const { file_path } = await api!<{ file_path: string }>("getFile", { file_id: voice.file_id });
      words = await listen(row.thread, await download(apiBase(), botToken!, file_path), voice.mime_type ?? "audio/ogg");
    } catch (error) {
      host.log.warn(`voice: ${why(error)}`);
    }
    if (!words) return void (await say(copy.voiceUnknown));
    // Understanding took time: the card may have another prompt, another step or another chat by now.
    const now = rowOf(row.id);
    if (from !== era || now?.state !== "open" || now.step !== row.step) return void (await say(copy.closedQuestion));
    row = now;
    words = [words, caption].filter(Boolean).join("\n");
    // A word heard wrongly must not allow anything: the user sees the words first, as in the text field of bb. A no needs no second look.
    if (type !== "elsewhere" && (unsure || (permission && !REFUSAL.test(words.toLowerCase())))) return confirm(row, words, true);
    const result = await takeWords(row, words);
    if (result.code !== "delivered" && result.code !== "noted") await say(copy.heardAgain(result.text, words).slice(0, 4000));
  }

  async function handle(update: any): Promise<void> {
    const me = await owner();
    const { callback_query: query, message } = update;
    if (message?.chat?.type === "private" && !me) {
      const link = await host.kv.get<Link>("code");
      if (!link?.code || link.bot !== bot || !(Date.now() < link.until) || message.text !== `/start ${link.code}`) return;
      await host.kv.delete("code");
      strand();
      await settled();
      await host.kv.set("owner", { id: message.from.id } satisfies Owner);
      host.setLinked(true);
      host.log.info("linked to its owner");
      await say(t().linkedHello);
      await menuButton();
      return host.ready?.();
    }
    if (!me) return;
    if (query) {
      if (query.from.id !== me.id || query.message?.chat?.id !== me.id) return;
      const [id, step, action] = String(query.data ?? "").split(".");
      const row = rowOf(Number(id)), at = query.message.message_id as number;
      const words = action === "heard" && row?.prompt === at && row.state === "open" && row.step === Number(step) ? row.words ?? undefined : undefined;
      const result = !row || !action ? told("already", t().already)
        : action === "heard" ? words === undefined ? told("voiceStale", t().voiceStale) : await takeWords(row, words, true)
        : row.message === null || (action !== "cancel" && justChanged(row, pace.changed)) ? told("changed", t().changedNow)
        : row.message === at || (action === "cancel" && row.prompt === at) ? await press(row, Number(step), action) : told("already", t().already);
      await api!("answerCallbackQuery", { callback_query_id: query.id, text: result.text.slice(0, 200) }).catch(() => {});
    } else if (message?.from?.id === me.id && message.chat.id === me.id && !String(message.text ?? "").startsWith("/start")) await write(message);
  }

  /** Talks to Telegram until the signal. A token that appears later starts it; until then nothing is sent. */
  async function runTelegram(signal: AbortSignal): Promise<void> {
      let current = "";
      while (!signal.aborted) {
        try {
          const token = (await host.settings()).botToken.trim();
          const base = apiBase();
          await syncLinked();
          if (!token) {
            [api, bot, botToken, trouble, current] = [null, null, null, "no bot token yet", ""];
            await sleep(5_000, signal);
            continue;
          }
          if (current !== `${base} ${token}`) {
            // The old token ends here, also when the new one does not work.
            [api, bot, botToken, current] = [null, null, null, ""];
            const next = telegram(base, token);
            const me = await next<{ id?: number; username: string }>("getMe", {}, signal);
            bot = me.username;
            // Another bot counts its updates and its messages from other numbers.
            const id = String(me.id ?? me.username);
            if ((await host.kv.get<string>("bot")) !== id) {
              strand();
              for (const key of ["offset", "handling"]) await host.kv.delete(key);
              await host.kv.set("bot", id);
            }
            await settled();
            [api, botToken, current] = [next, token, `${base} ${token}`];
            // Stopped in the middle of an answer: Telegram does not send it again, and nobody knows how far it got.
            if (await host.kv.get("handling")) {
              await say(t().restarted);
              await host.kv.delete("handling");
            }
            await menuButton();
            await host.ready?.();
          }
          trouble = null;
          // An answer that broke off: Telegram does not bring it again, so the user has to know.
          if ((await host.kv.get("broken")) && (await say(t().brokeOff))) await host.kv.delete("broken");
          const offset = (await host.kv.get<number>("offset")) ?? 0;
          for (const update of await api!<any[]>("getUpdates", { offset, timeout: 25, allowed_updates: ["message", "callback_query"] }, signal)) {
            // Moved on first: an update that fails must not come back for ever.
            // The token was changed while this answer was on its way: the old bot decides nothing any more.
            if ((await host.settings()).botToken.trim() !== token) break;
            await host.kv.set("handling", update.update_id);
            await host.kv.set("offset", update.update_id + 1);
            await handle(update).catch(async (error) => {
              host.log.warn(`update: ${why(error)}`);
              await host.kv.set("broken", true);
            });
            await host.kv.delete("handling");
          }
        } catch (error) {
          if (signal.aborted) return;
          trouble = why(error);
          host.log.warn(trouble);
          await sleep(Math.max(3, error instanceof TelegramError ? error.retryAfter : 0) * 1000, signal);
        }
      }
  }

  /** Serves `open` until `still` is false, or the service stops. */
  async function serveWhile(signal: AbortSignal, still: () => Promise<boolean>, open: (signal: AbortSignal) => Promise<void>): Promise<void> {
    const inner = new AbortController();
    const timer = setInterval(() => {
      void still().then((ok) => { if (!ok) inner.abort(); }).catch(() => inner.abort());
    }, 5_000);
    const stop = () => inner.abort();
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
    try {
      await open(inner.signal);
    } finally {
      clearInterval(timer);
      signal.removeEventListener("abort", stop);
    }
  }

  /** The mini app, the only part the public address leads to. Idle until there is a token and a port. */
  async function runApp(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const settings = await host.settings();
      const port = Number(settings.appPort) || 0;
      if (!settings.botToken.trim() || !port) {
        await sleep(5_000, signal);
        continue;
      }
      try {
        const same = async () => {
          const now = await host.settings();
          return Boolean(now.botToken.trim()) && (Number(now.appPort) || 0) === port;
        };
        await serveWhile(signal, same, (inner) => serveApp(port, inner, {
          language: () => host.language(),
          allowed: async (initData) => {
            const me = await owner();
            // A signature made with a token that has just been replaced is worth nothing, even before Telegram knows the new one.
            return botToken !== null && (await host.settings()).botToken.trim() === botToken && me != null && signedUser(initData, botToken) === me.id;
          },
          state: appState,
          ...(host.hear ? { hear: listen } : {}),
          ...(host.app?.attach ? { attach: host.app.attach } : {}),
          calls: { answer: tracked(appAnswer), recordings: async (body) => recordings(String(body?.thread)), again: async (body) => understand(Number(body?.id)), chat: async (body) => begin(Number(body?.id), body?.step), ...host.app?.calls },
        }));
      } catch (error) {
        if (signal.aborted) return;
        host.log.warn(`app: ${why(error)}`);
        await sleep(5_000, signal);
      }
    }
  }

  /** 32 random bytes, hex, mode 0600. Created when the port is on and the file is missing. */
  async function apiTokenFile(): Promise<string> {
    const path = join(host.directory, "api-token");
    // Too short a key opens nothing, so such a file is made anew.
    if ((await readFile(path, "utf8").catch(() => "")).trim().length < 32) {
      await mkdir(host.directory, { recursive: true });
      await writeFile(path, randomBytes(32).toString("hex"), { mode: 0o600 });
      await chmod(path, 0o600);
    }
    return path;
  }

  /** The door for programs on this machine: `ask`, `state`, `drop`, `list`. A port of its own, never made public. */
  async function runApi(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const { apiPort, botToken: token } = await host.settings();
      const port = Number(apiPort) || 0;
      if (!token.trim() || !port) {
        await sleep(5_000, signal);
        continue;
      }
      const file = await apiTokenFile();
      try {
        const same = async () => {
          const now = await host.settings();
          return Boolean(now.botToken.trim()) && (Number(now.apiPort) || 0) === port;
        };
        await serveWhile(signal, same, (inner) => serveApi(port, inner, {
          allowed: async (given) => {
            const right = Buffer.from((await readFile(file, "utf8").catch(() => "")).trim()), have = Buffer.from(given);
            return right.length >= 32 && right.length === have.length && timingSafeEqual(right, have);
          },
          calls: {
            // Whoever has the token names itself in `from`; `asker` comes only from the host, which knows the thread.
            ask: ({ question, details, options, to, from, again }) => ask({ question, details, options, to, from, again,
              // A thread of the host is asked for by a program outside it: the card and the message say so.
              ...(to && host.headOf ? { asker: { id: "outside", title: t().outsideProgram(clean(String(from ?? "")) || t().unnamedProgram) } } : {}) }),
            state: async ({ id }) => lookUp(Number(id)),
            drop: async ({ id }) => ({ dropped: lookUp(Number(id)) !== null && (await drop(Number(id))) }),
            list: async () => status(),
          },
        }));
      } catch (error) {
        if (signal.aborted) return;
        host.log.warn(`api: ${why(error)}`);
        await sleep(5_000, signal);
      }
    }
  }

  /** Keeps the cards true. The host adds its own looks. */
  async function runWatch(signal: AbortSignal, looks: (() => unknown)[] = []): Promise<void> {
    signal.addEventListener("abort", () => (live = false));
    // A restart in the middle of sending or answering leaves these behind.
    // A question asked by command would be lost for good; the others are found again where they come from.
    db.exec("UPDATE asks SET message = 0 WHERE message IS NULL AND state = 'open' AND interaction LIKE 'ask:%'; DELETE FROM asks WHERE message IS NULL; UPDATE asks SET message = 0 WHERE state = 'busy' AND step > 0; UPDATE asks SET state = 'open' WHERE state = 'busy'");
    for (; !signal.aborted; await sleep(pace.tick, signal)) {
      try {
        await syncLinked();
        await tracked(resend)();
        await farewell();
        await tracked(follow)();
        for (const look of looks) await look();
        db.prepare("DELETE FROM asks WHERE state = 'done' AND created < ?").run(Date.now() - KEEP_MS);
      } catch (error) {
        host.log.warn(`watch: ${why(error)}`);
      }
    }
  }

  const status = async () => ({ bot, trouble, linked: (await owner()) != null, open: openRows().map((r) => ({ id: r.id, from: (JSON.parse(r.head) as Head).title, to: r.thread, key: r.interaction })) });

  /** The one-time link that ties the bot to the account that opens it. */
  async function link(): Promise<string> {
    const copy = t();
    if (await owner()) throw new Error(copy.cli.alreadyLinked);
    if (!bot) throw new Error(copy.cli.notConnected(trouble ?? ""));
    // A new one every time: a link that was shown once and never used must not work for whoever finds it.
    const code = randomBytes(12).toString("hex");
    await host.kv.set("code", { code, until: Date.now() + LINK_MS, bot } satisfies Link);
    return `https://t.me/${bot}?start=${code}`;
  }

  const unlink = async () => {
    const me = await owner();
    if (me) await host.kv.set("former", me);
    await host.kv.delete("code");
    await host.kv.delete("owner");
    host.setLinked(false);
    await farewell();
  };

  /** Told to the account that lost the bot, so that nobody can take it over unseen. Kept until Telegram has taken or refused it. */
  async function farewell(): Promise<void> {
    const former = await host.kv.get<Owner>("former");
    if (!api || !former) return;
    try {
      await api("sendMessage", { chat_id: former.id, text: t().unlinked });
    } catch (error) {
      host.log.warn(`farewell: ${why(error)}`);
      // The account has blocked the bot or is gone; anything else is tried again.
      if (!(error instanceof TelegramError) || ![400, 403].includes(error.code)) return;
    }
    await host.kv.delete("former");
  }

  return { ask, lookUp, drop, post: tracked(post), change: tracked(change), begin, note: tracked(note), erase, close: tracked(close), openRows, isKnown, ready, alive: () => live, menuButton, status, link, unlink, apiTokenFile, runTelegram, runApp, runApi, runWatch };
}
