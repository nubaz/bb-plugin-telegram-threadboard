import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { openHistory } from "./history.ts";
import { BoardError, MAX_DETAILS, MAX_GOAL, MAX_OPTION, MAX_OPTIONS, MAX_TEXT, oneLine, SECTIONS, TITLES, type Board, type Extra, type Item, type Section } from "./shape.ts";

/** Headings written when the board was kept in Russian. The next save writes TITLES, and must not touch the lines. */
const OLD_TITLES: Record<Section, string> = { need: "Ждёт тебя", now: "Сейчас", next: "Дальше", found: "Нашлось", done: "Сделано" };
const sectionOf = (title: string) => SECTIONS.find((s) => TITLES[s] === title || OLD_TITLES[s] === title);

// The file of a board: Markdown that anybody can read. What the program needs to know stands in comments.

const HEAD = /^<!-- board (\{.*\}) -->$/;
const SECTION = /^# (.+)$/;
const LINE = /^## (.*) <!-- (\{.*\}) -->$/;
const json = (value: unknown) => JSON.stringify(value).replace(/--/g, "-\\u002d").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
/** Details that look like a heading of the file get a backslash, which Markdown does not show. */
const guard = (details: string) => details.replace(/^(\\*)(?=# |## .* <!-- \{)/gm, "\\$1");
const unguard = (details: string) => details.replace(/^\\(\\*)(?=# |## .* <!-- \{)/gm, "$1");
const print = (i: Pick<Item, "section" | "text" | "details" | "options">) => createHash("sha256").update(JSON.stringify([i.section, i.text, i.details, i.options])).digest("hex").slice(0, 12);
/** `untold`: the user's words that no agent has fetched yet; only for boards outside bb. */
type Stored = Item & { untold?: boolean; /** The line as the user answered it, while the answer waits. */ about?: string };
/** `said`: words of the user that belong to no line of the board any more; they wait like `untold`. */
type File = Omit<Board, "items"> & { items: Stored[]; said?: string[] };

/** An answer that an agent outside bb has not fetched yet outlives its line. */
const keepWords = (b: { said?: string[] | undefined }, i: Stored, remark = "") => { if (i.untold && i.answer) b.said = [...(b.said ?? []), `«${i.about ?? i.text}» (${i.id}${remark}): ${i.answer}`]; };

function write(board: File): string {
  const { title, goal, updatedAt, seenAt, pinned, said } = board;
  const out = [`<!-- board ${json({ title, goal, updatedAt, seenAt, ...(pinned ? { pinned } : {}), ...(said?.length ? { said } : {}) })} -->`, "", `**${title || board.threadId}.** ${goal}`, ""];
  for (const section of SECTIONS) {
    const items = board.items.filter((i) => i.section === section);
    if (items.length) out.push(`# ${TITLES[section]}`, "");
    for (const i of items) {
      out.push(`## ${i.text} <!-- ${json({ id: i.id, options: i.options, answer: i.answer, createdAt: i.createdAt, updatedAt: i.updatedAt, print: print(i), ...(i.readAt ? { readAt: i.readAt } : {}), ...(i.by ? { by: i.by } : {}), ...(i.untold ? { untold: true, about: i.about } : {}) })} -->`, "");
      if (i.details) out.push(guard(i.details), "");
    }
  }
  return out.join("\n");
}

function read(threadId: string, text: string, changedAt: number): File {
  const board: File = { threadId, title: "", goal: "", updatedAt: changedAt, seenAt: 0, items: [] };
  let section: Section | undefined;
  let details: string[] | undefined;
  const prints: string[] = [];
  const close = () => {
    const last = board.items.at(-1);
    if (last && details) last.details = unguard(details.join("\n").trim());
    details = undefined;
  };
  for (const row of text.replace(/\r\n/g, "\n").split("\n")) {
    const head = !board.items.length && !section && HEAD.exec(row);
    const title = SECTION.exec(row)?.[1];
    const line = LINE.exec(row);
    if (head) Object.assign(board, JSON.parse(head[1]!));
    else if (title !== undefined && sectionOf(title)) {
      close();
      section = sectionOf(title);
    } else if (line && section) {
      close();
      const { print: mark, ...meta } = JSON.parse(line[2]!) as Item & { print: string };
      board.items.push({ ...meta, section, text: line[1]!, details: "" });
      prints.push(mark);
      details = [];
    } else details?.push(row);
  }
  close();
  // Changed in an editor, without the command: then it is a changed line like any other.
  board.items.forEach((i, n) => {
    if (print(i) === prints[n]) return;
    keepWords(board, i, ", since changed");
    Object.assign(i, { updatedAt: Math.max(changedAt, i.updatedAt + 1), answer: "", untold: undefined, about: undefined, by: undefined });
    board.updatedAt = Math.max(board.updatedAt, i.updatedAt);
  });
  return board;
}

/** Boards as text files in one folder, so that they outlive the program the agents run in. */
export function createStore(dir: string, now: () => number = Date.now, warn: (error: unknown) => void = () => {}) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const history = openHistory(dir, now, warn);
  /** Who writes at this moment; see `as`. */
  let writer: string | undefined;
  const fileOf = (thread: string) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(thread)) throw new BoardError("the name of a board is a short word: letters, digits, - and _");
    return join(dir, `${thread}.md`);
  };
  const load = (thread: string): File | undefined => {
    const file = fileOf(thread);
    try {
      return read(thread, readFileSync(file, "utf8"), Math.floor(statSync(file).mtimeMs));
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return undefined;
      throw new BoardError(`${file} cannot be read: ${(error as Error).message}`);
    }
  };
  /** Several programs write here: bb, the command, other agents. One at a time per board. */
  const locked = <T>(thread: string, work: (own: () => void) => T): T => {
    const lock = `${fileOf(thread)}.lock`;
    const token = randomUUID();
    const mine = () => {
      try {
        return readFileSync(lock, "utf8") === token;
      } catch {
        return false;
      }
    };
    for (let waited = 0; ; waited += 20) {
      try {
        writeFileSync(lock, token, { flag: "wx", mode: 0o600 });
        break;
      } catch (error) {
        if ((error as { code?: string }).code !== "EEXIST") throw error;
        const age = Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
        if (age > 10_000) rmSync(lock, { force: true });
        else if (waited > 3_000) throw new BoardError("the board is being written by somebody else, try again");
        else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
      }
    }
    try {
      // A lock older than 10 seconds is taken over. Whoever was only slow must notice that and not write old text over new.
      return work(() => {
        if (!mine()) throw new BoardError("the board was changed by somebody else meanwhile, nothing was written, try again");
      });
    } finally {
      if (mine()) rmSync(lock, { force: true });
    }
  };
  const save = (board: File, own: () => void) => {
    const file = fileOf(board.threadId);
    const next = `${file}.${randomUUID()}.new`;
    try {
      writeFileSync(next, write(board), { mode: 0o600 });
      own();
      renameSync(next, file);
    } finally {
      rmSync(next, { force: true });
    }
    history.note(board, writer);
  };
  /** The time of a line also tells its versions apart, so no two changes of a board share one. */
  const tick = (board: File) => Math.max(now(), board.updatedAt + 1);
  /** Reads, changes and writes one board; an error in between changes nothing. */
  const change = <T>(thread: string, work: (board: File) => T): T =>
    locked(thread, (own) => {
      const there = load(thread), board = there ?? { threadId: thread, title: "", goal: "", updatedAt: 0, seenAt: 0, items: [] };
      // What somebody else removed in an editor is not the work of this thread.
      if (there && writer) history.note(there);
      const result = work(board);
      save(board, own);
      return result;
    });
  const need = (board: File, id: string): Stored => {
    const found = board.items.find((i) => i.id === id);
    if (!found) throw new BoardError(`no line "${id}" on this board; see: board show`);
    return found;
  };
  const checked = (text: string, max: number) => {
    const clean = text.replace(/\r\n?/g, "\n").trim();
    if (!clean) throw new BoardError("the text is empty");
    if (clean.length > max) throw new BoardError(`the text has ${clean.length} characters, at most ${max} fit; put details into --details or a file`);
    return clean;
  };
  const get = (thread: string): Board | undefined => {
    const board = load(thread);
    if (!board) return undefined;
    const { said: _said, ...rest } = board;
    return { ...rest, items: board.items.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1)).map(({ untold: _, about: _about, ...i }) => i) };
  };

  return {
    get,
    history,
    /** What `work` changes is marked as written by this thread; undefined: by the board's own. */
    as<T>(by: string | undefined, work: () => T): T {
      writer = by;
      try {
        return work();
      } finally {
        writer = undefined;
      }
    },
    /** Notes what was changed past the store: in an editor, or while the history was broken. */
    look: (thread: string) => locked(thread, () => {
      const board = load(thread);
      if (board) history.note(board);
    }),
    /** Writes a whole board as it is; for moving boards from elsewhere. */
    restore: (board: Board) => locked(board.threadId, (own) => save(board, own)),
    has: (thread: string) => statSync(fileOf(thread), { throwIfNoEntry: false }) !== undefined,
    /** An empty board under the name of its thread; the agent fills it. A board that is there stays as it is. */
    start(thread: string, title: string) {
      change(thread, (b) => {
        if (b.updatedAt) return;
        Object.assign(b, { title: oneLine(title).trim().slice(0, MAX_GOAL), updatedAt: tick(b) });
      });
    },
    goal(thread: string, text: string) {
      const goal = checked(oneLine(text), MAX_GOAL);
      change(thread, (b) => Object.assign(b, { goal, updatedAt: tick(b) }));
    },
    /** The name the user sees; it says nothing new, so the time stays. */
    title(thread: string, text: string) {
      const title = checked(oneLine(text), MAX_GOAL);
      if (load(thread)?.title !== title) change(thread, (b) => Object.assign(b, { title }));
    },
    /** Pinning says nothing new either. */
    pin(thread: string, on: boolean) {
      change(thread, (b) => { b.pinned = on ? now() : undefined; });
    },
    /** Creates a line, or changes the one with this id: new words, another section, or both. */
    put(thread: string, section: Section, id: string, text?: string, extra: Extra = {}) {
      if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(id)) throw new BoardError("an id is a short word: a-z, 0-9 and -");
      change(thread, (b) => {
        const old = b.items.find((i) => i.id === id);
        if (text === undefined && !old) throw new BoardError(`"${id}" is new, so it needs a text`);
        const words = text === undefined ? old!.text : checked(oneLine(text), MAX_TEXT);
        if (section !== "need" && extra.options !== undefined) throw new BoardError("ready answers belong to a question: section need");
        const details = extra.details === undefined ? (old?.details ?? "") : checked(extra.details, MAX_DETAILS);
        const options = extra.options === undefined ? (old?.options ?? []) : extra.options.map((o) => checked(oneLine(o), MAX_OPTION));
        if (options.length > MAX_OPTIONS) throw new BoardError(`at most ${MAX_OPTIONS} options; the user can always write an answer of their own`);
        const at = tick(b);
        // A line put again is a new question, so an earlier answer goes.
        if (old) keepWords(b, old, ", since changed");
        const item: Stored = { id, section, text: words, details, options, answer: "", createdAt: old?.createdAt ?? at, updatedAt: at, ...(writer ? { by: writer } : {}) };
        b.items = old ? b.items.map((i) => (i === old ? item : i)) : [...b.items, item];
        b.updatedAt = at;
      });
    },
    /** Replaces words in the line or in the text behind it. */
    edit(thread: string, id: string, from: string, to: string) {
      change(thread, (b) => {
        const old = need(b, id);
        const count = (where: string) => (from ? where.split(from).length - 1 : 0);
        if (count(old.text) + count(old.details) !== 1) throw new BoardError(`"${from}" must stand exactly once in the line and its details; see: board show --full`);
        keepWords(b, old, ", since changed");
        old.text = checked(oneLine(old.text.replace(from, () => to)), MAX_TEXT);
        old.details = old.details && checked(old.details.replace(from, () => to), MAX_DETAILS);
        old.answer = "";
        delete old.untold;
        delete old.about;
        if (writer) old.by = writer;
        else delete old.by;
        old.updatedAt = b.updatedAt = tick(b);
      });
    },
    /** The user has read everything up to this time, or only one line. */
    seen(thread: string, at: number, id?: string) {
      change(thread, (b) => {
        const item = b.items.find((i) => i.id === id);
        if (id === undefined) b.seenAt = Math.max(b.seenAt, at);
        else if (item) item.readAt = Math.max(item.readAt ?? 0, at);
      });
    },
    /** The user's own words do not make the line new to them, so its time stays. False: the line is gone or is no longer the one of `asked`, and nothing was written. */
    answer(thread: string, id: string, text: string, asked: number, untold = false): boolean {
      return change(thread, (b) => {
        const item = b.items.find((i) => i.id === id && i.updatedAt === asked);
        if (!item) return false;
        if (item.answer !== text) keepWords(b, item, ", an earlier answer, replaced since");
        item.answer = text;
        item.readAt = item.updatedAt;
        if (untold) Object.assign(item, { untold: true, about: item.details ? `${item.text} (${oneLine(item.details).slice(0, 300)})` : item.text });
        b.updatedAt = tick(b);
        return true;
      });
    },
    /** Words without a line, for an agent outside bb. Sent twice because the reply was lost, they wait once. */
    say(thread: string, text: string) {
      change(thread, (b) => void (b.said = b.said?.includes(text) ? b.said : [...(b.said ?? []), text]));
    },
    /** The user's words that wait for an agent outside bb; each is given out once. */
    collect(thread: string): { answers: Item[]; said: string[] } {
      const waiting = load(thread);
      if (!waiting?.said?.length && !waiting?.items.some((i) => i.untold)) return { answers: [], said: [] };
      return change(thread, (b) => {
        const said = b.said ?? [];
        delete b.said;
        return { answers: b.items.filter((i) => i.untold).map((i) => (delete i.untold, delete i.about, { ...i })), said };
      });
    },
    remove(thread: string, id: string) {
      change(thread, (b) => {
        const item = need(b, id);
        keepWords(b, item);
        b.items = b.items.filter((i) => i !== item);
        b.updatedAt = tick(b);
      });
    },
    /** The file goes to the folder `old`, it is not deleted. */
    drop(thread: string) {
      const last = load(thread);
      if (!last) return;
      mkdirSync(join(dir, "old"), { recursive: true, mode: 0o700 });
      locked(thread, (own) => {
        let at = Date.now();
        const old = () => join(dir, "old", `${thread}-${at}.md`);
        while (existsSync(old())) at++;
        own();
        renameSync(fileOf(thread), old());
        history.note({ ...last, items: [] }, writer);
      });
    },
    /** A file somebody broke by hand must not hide the other boards. */
    all(broken: (error: unknown) => void = () => {}): Board[] {
      const names = readdirSync(dir).flatMap((f) => (/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.md$/.test(f) ? [f.slice(0, -3)] : []));
      return names.flatMap((name) => {
        try {
          return get(name) ?? [];
        } catch (error) {
          broken(error);
          return [];
        }
      }).sort((a, b) => b.updatedAt - a.updatedAt);
    },
  };
}
export type Store = ReturnType<typeof createStore>;
