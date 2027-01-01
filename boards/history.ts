import { chmodSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import type { Item, Section } from "./shape.ts";

/** A line as it was from `at` on. `gone`: it was removed then. `by`: the thread that wrote it, when that is not the thread of the board. */
export type Version = Pick<Item, "section" | "text" | "details" | "options" | "answer"> & { at: number; gone: boolean; by?: string | undefined };
/** `now`: the line still stands on its board with these words. */
export type Hit = { board: string; title: string; id: string; section: Section; text: string; snippet: string; at: number; now: boolean; gone: boolean };
/** What the user wrote on a line, with the line as it stood then. */
export type Answered = Pick<Item, "id" | "section" | "text" | "details" | "options" | "answer"> & { n: number; board: string; title: string; at: number };
type Row = { n: number; board: string; id: string; at: number; section: Section; text: string; details: string; options: string; answer: string; gone: number; by: string | null };
type Noted = { threadId: string; title: string; items: Item[] };

const WEEK = 7 * 86_400_000;
const FILE = "history.db";
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS versions (n INTEGER PRIMARY KEY AUTOINCREMENT, board TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, section TEXT NOT NULL,
    text TEXT NOT NULL, details TEXT NOT NULL, options TEXT NOT NULL, answer TEXT NOT NULL, gone INTEGER NOT NULL DEFAULT 0, by TEXT, words TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS versions_line ON versions (board, id, n);
  CREATE INDEX IF NOT EXISTS versions_section ON versions (section, board, id, at);
  CREATE TABLE IF NOT EXISTS titles (board TEXT PRIMARY KEY, title TEXT NOT NULL);`;

/** Capital letters, and ё for е, make no difference. The length stays, so a place found here is the same place in the text. */
function fold(text: string): string {
  const low = text.toLowerCase();
  // A few letters have a longer small form; then letter by letter, and those stay as they are.
  return (low.length === text.length ? low : [...text].map((c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join("")).replaceAll("ё", "е");
}

/** The words around the first match, on one line. */
function around(text: string, words: string[]): string {
  const flat = text.replace(/\*\*|`/g, "").replace(/\s+/g, " ").trim(), low = fold(flat), at = Math.min(...words.map((w) => low.indexOf(w)).filter((i) => i >= 0));
  if (!Number.isFinite(at)) return "";
  const from = Math.max(0, at - 60);
  return `${from ? "…" : ""}${flat.slice(from, from + 200)}${flat.length > from + 200 ? "…" : ""}`;
}

/**
 * What every line said before, beside the Markdown files. The files stay the truth: each look compares them with what is noted here,
 * so a change made in an editor or while this was broken is noted at the next look. Nothing here may stop a board: errors are only told.
 */
export function openHistory(dir: string, now: () => number, warn: (error: unknown) => void) {
  const file = join(dir, FILE);
  let open: { db: DatabaseSync; inode: number } | undefined;

  const connect = (): DatabaseSync => {
    // Deleted or replaced while it was open: what is written to the old one is lost.
    if (open && statSync(file, { throwIfNoEntry: false })?.ino === open.inode) return open.db;
    close();
    const sqlite = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite") | undefined;
    if (!sqlite) throw new Error("this Node has no SQLite, so lines have no history");
    writeFileSync(file, "", { flag: "a", mode: 0o600 });
    const db = new sqlite.DatabaseSync(file, { timeout: 1_000 });
    try {
      db.exec(`PRAGMA synchronous = NORMAL; ${SCHEMA}`);
    } catch (error) {
      db.close();
      throw error;
    }
    chmodSync(file, 0o600);
    open = { db, inode: statSync(file).ino };
    return db;
  };
  const close = () => {
    try { open?.db.close(); } catch {}
    open = undefined;
  };
  /** SQLite's own words for a file that is damaged or is no database. */
  const broken = (error: unknown) => [11, 26].includes(Number((error as { errcode?: number }).errcode) & 0xff);
  const guarded = <T>(work: (db: DatabaseSync) => T, otherwise: T): T => {
    try {
      return work(connect());
    } catch (error) {
      warn(error);
      if (!broken(error)) return otherwise;
    }
    try {
      close();
      renameSync(file, `${file}.broken-${now()}`);
      return work(connect());
    } catch (error) {
      warn(error);
      return otherwise;
    }
  };
  const all = (db: DatabaseSync, sql: string, ...values: (string | number)[]) => db.prepare(sql).all(...values) as unknown as Row[];
  const asVersion = (r: Row): Version => ({ at: r.at, section: r.section, text: r.text, details: r.details, options: JSON.parse(r.options) as string[], answer: r.answer, gone: Boolean(r.gone), ...(r.by ? { by: r.by } : {}) });

  return {
    /** Notes what differs from the last look. Call it while the board is locked, so that no older state comes after a newer one. `by`: who removed what is gone; the others carry their writer. */
    note(board: Noted, by?: string): void {
      guarded((db) => {
        db.exec("BEGIN IMMEDIATE");
        try {
          const last = new Map(all(db, "SELECT * FROM versions WHERE n IN (SELECT max(n) FROM versions WHERE board = ? GROUP BY id)", board.threadId).map((r) => [r.id, r]));
          const add = db.prepare("INSERT INTO versions (board, id, at, section, text, details, options, answer, gone, by, words) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
          const words = (i: { text: string; details: string; answer: string }) => fold([i.text, i.details, i.answer].join("\n"));
          for (const i of board.items) {
            const old = last.get(i.id), options = JSON.stringify(i.options);
            last.delete(i.id);
            const same = old && !old.gone && old.section === i.section && old.text === i.text && old.details === i.details && old.options === options;
            if (same && old.answer === i.answer) continue;
            // An answer leaves the time of its line alone, so it brings its own.
            add.run(board.threadId, i.id, same ? now() : i.updatedAt, i.section, i.text, i.details, options, i.answer, 0, i.by ?? null, words(i));
          }
          for (const r of last.values()) if (!r.gone) add.run(r.board, r.id, now(), r.section, r.text, r.details, r.options, r.answer, 1, by ?? null, words(r));
          db.prepare("INSERT INTO titles (board, title) VALUES (?, ?) ON CONFLICT (board) DO UPDATE SET title = excluded.title WHERE title <> excluded.title").run(board.threadId, board.title);
          db.exec("COMMIT");
        } catch (error) {
          try { db.exec("ROLLBACK"); } catch {}
          throw error;
        }
      }, undefined);
    },
    /** The newest first. */
    line: (board: string, id: string, limit = 50): Version[] => guarded((db) => all(db, "SELECT * FROM versions WHERE board = ? AND id = ? ORDER BY n DESC LIMIT ?", board, id, limit).map(asVersion), []),
    /** The answers of the user on all lines, the newest first; each once, also when its line was changed or removed since. */
    answers: (limit = 100): Answered[] => guarded((db) => (all(db, `SELECT v.*, coalesce(t.title, '') AS title FROM versions v LEFT JOIN titles t ON t.board = v.board
      WHERE v.answer <> '' AND NOT v.gone AND v.answer IS NOT (SELECT p.answer FROM versions p WHERE p.board = v.board AND p.id = v.id AND p.n < v.n ORDER BY p.n DESC LIMIT 1)
      ORDER BY v.n DESC LIMIT ?`, limit) as (Row & { title: string })[])
      .map((r) => ({ n: r.n, board: r.board, title: r.title, id: r.id, at: r.at, section: r.section, text: r.text, details: r.details, options: JSON.parse(r.options) as string[], answer: r.answer })), []),
    /** How often each line has changed since it was first seen: board, line, number. */
    changes: (): Map<string, Map<string, number>> => guarded((db) => {
      const out = new Map<string, Map<string, number>>();
      for (const r of all(db, "SELECT board, id, count(*) - 1 AS n FROM versions GROUP BY board, id HAVING count(*) > 1")) out.set(r.board, (out.get(r.board) ?? new Map<string, number>()).set(r.id, r.n));
      return out;
    }, new Map<string, Map<string, number>>()),
    /** Lines in which every word stands, also as part of a longer word; earlier and removed ones too. `tidy` goes over the text before a piece of it is cut out. */
    find(query: string, limit = 20, tidy: (text: string) => string = (t) => t): Hit[] {
      const words = fold(query).split(/\s+/).filter(Boolean).slice(0, 8);
      if (!words.length) return [];
      return guarded((db) => {
        // What stands on a board today comes first, then headlines before details, then the latest. Of each line only the last version that fits.
        const rows = all(db, `SELECT v.*, coalesce(t.title, '') AS title, v.n = (SELECT max(n) FROM versions WHERE board = v.board AND id = v.id) AS newest
          FROM (SELECT max(n) AS n FROM versions WHERE ${words.map((_, i) => `instr(words, ?${i + 1}) > 0`).join(" AND ")} GROUP BY board, id) m
          JOIN versions v ON v.n = m.n LEFT JOIN titles t ON t.board = v.board
          ORDER BY newest AND NOT v.gone DESC, ${words.map((_, i) => `instr(v.words, ?${i + 1}) <= length(v.text)`).join(" AND ")} DESC, v.n DESC LIMIT ?${words.length + 1}`, ...words, limit) as (Row & { title: string; newest: number })[];
        return rows.map((r) => ({ board: r.board, title: tidy(r.title), id: r.id, section: r.section, text: tidy(r.text), snippet: around(tidy(r.details), words) || around(tidy(r.answer), words),
          at: r.at, now: Boolean(r.newest && !r.gone), gone: Boolean(r.gone) }));
      }, []);
    },
    /** Lines that came into section done for the first time: in the last seven days, and in the seven before. */
    done: (): { week: number; before: number } => guarded((db) => {
      const t = now();
      const { week, before } = db.prepare("SELECT coalesce(sum(at > ?), 0) AS week, coalesce(sum(at > ? AND at <= ?), 0) AS before FROM (SELECT min(at) AS at FROM versions WHERE section = 'done' GROUP BY board, id)").get(t - WEEK, t - 2 * WEEK, t - WEEK) as { week: number; before: number };
      return { week, before };
    }, { week: 0, before: 0 }),
    close,
  };
}
export type History = ReturnType<typeof openHistory>;
