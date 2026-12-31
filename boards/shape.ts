/** What a board is, without files or bb: the page in the browser uses this too. */

import type { Hit, Version } from "./history.ts";
import { textsFor, type Language } from "../lang/index.ts";

export const SECTIONS = ["need", "now", "done", "found", "next"] as const;
export type Section = (typeof SECTIONS)[number];
/** Written on every save. Older files may still have the Russian headings; the store accepts both. */
export const TITLES: Record<Section, string> = { need: "Needs you", now: "Now", next: "Next", found: "Found", done: "Done" };
/** `details` is the text behind the line, `options` are ready answers of a question, `answer` is what the user wrote on the line. */
export type Item = { id: string; section: Section; text: string; details: string; options: string[]; answer: string; createdAt: number; updatedAt: number; /** The user opened or answered the line as it was at this time. */ readAt?: number | undefined; /** The thread that wrote it, when that is not the thread of the board. */ by?: string | undefined; /** Since when it stands under done; only for the pages, not in the file. */ doneAt?: number | undefined };
/** New to the user: changed after they read the whole board and after they read this line. What runs changes all the time, so section now is never new. */
export const isNew = (item: Item, seenAt: number) => item.section !== "now" && item.updatedAt > Math.max(seenAt, item.readAt ?? 0);
export type Extra = { details?: string | undefined; options?: string[] | undefined };
/** `threadId` is the name of the board and of its file: a bb thread, or any short word for work outside bb. */
export type Board = { threadId: string; title: string; goal: string; updatedAt: number; seenAt: number; /** When the user pinned it. */ pinned?: number | undefined; items: Item[] };

/** When something last happened that the user would look at. An agent that only keeps section now true does not move its board. */
export const lastNews = (b: Board) => (b.items.length ? Math.max(...b.items.map((i) => (i.section === "now" ? i.createdAt : i.updatedAt))) : b.updatedAt);
/** As in a messenger: pinned ones on top in a fixed order, then the latest news first. Reading moves nothing. */
export const byRank = (a: Board, b: Board) => (b.pinned ?? 0) - (a.pinned ?? 0) || lastNews(b) - lastNews(a);
/** The newest line stands first; a question that is answered goes below the open ones. What runs keeps its places. */
export const byAge = (a: Item, b: Item) => (a.section === "now" ? a.createdAt - b.createdAt : (a.section === "need" ? Number(Boolean(a.answer)) - Number(Boolean(b.answer)) : 0) || (b.doneAt ?? b.updatedAt) - (a.doneAt ?? a.updatedAt));
/** The one line that says most about a board in a list: an open question, else the newest unread line, else what runs, else the newest. */
export function headline(b: Board): string {
  const items = [...b.items].sort(byAge);
  return (items.find((i) => i.section === "need" && !i.answer) ?? items.filter((i) => isNew(i, b.seenAt)).sort((x, y) => y.updatedAt - x.updatedAt)[0] ?? items.find((i) => i.section === "now") ?? items.sort((x, y) => y.updatedAt - x.updatedAt)[0])?.text ?? "";
}

/** A line of the board is read at a glance; details belong behind it. */
export const MAX_TEXT = 400;
export const MAX_GOAL = 200;
export const MAX_DETAILS = 6000;
export const MAX_OPTIONS = 4;
export const MAX_OPTION = 80;

/** Headlines and ready answers are one line: a line break in them could pass for another entry. */
export const oneLine = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, " ");

export class BoardError extends Error {}

/** An empty name means the agent was not told one, so it says "the user". Never he or she. */
export const displayName = (userName = "") => userName.trim() || "the user";

export function asText(board: Board, full = false, userName = ""): string {
  const name = displayName(userName);
  const lines = [`goal: ${board.goal || "-"}`];
  for (const section of SECTIONS)
    for (const i of board.items.filter((x) => x.section === section)) {
      lines.push(`${section}  ${i.id}  ${i.text}${i.details ? "" : "  [no details]"}${i.by ? `  [by ${i.by}]` : ""}`);
      if (full && i.details) lines.push(i.details.replace(/^/gm, "    | "));
      // A line of its own that no headline or detail can produce.
      if (i.answer) lines.push(`>>> ${name} on ${i.id}: ${JSON.stringify(i.answer)}`);
    }
  return lines.join("\n");
}

const stamp = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ");
/** For agents: the newest first, only what tells one version from another. */
export const historyText = (versions: Version[], full = false) => versions.map((v) => [`${stamp(v.at)}  ${v.gone ? "removed from " : ""}${v.section}  ${v.text}${v.by ? `  [by ${v.by}]` : ""}`, v.answer && `    answer: ${JSON.stringify(v.answer)}`, full && v.details.replace(/^/gm, "    | ")].filter(Boolean).join("\n")).join("\n") || "nothing noted about this line";
export const hitsText = (hits: Hit[]) => hits.map((h) => `${stamp(h.at)}  ${h.board}${h.title ? ` (${h.title})` : ""}  ${h.gone ? "removed" : h.now ? h.section : "earlier"}  ${h.id}  ${h.text}${h.snippet ? `\n    ${h.snippet}` : ""}`).join("\n") || "nothing found";

/** What the agent gets: the names of the lines and the user's words, never the details it wrote itself. */
export function message(answers: { text: string; id: string; words: string }[], general: string, language: Language): string {
  const short = (t: string) => (t.length > 80 ? `${t.slice(0, 79)}…` : t);
  const lines = answers.map((a) => `«${short(oneLine(a.text)).replace(/[«»]/g, '"')}»: ${a.words.replace(/\r\n?|\n/g, "\n    ")}`);
  const opening = textsFor(language).rules.opening;
  return [lines.length ? `${opening}\n${lines.join("\n")}` : "", general.trim()].filter(Boolean).join("\n\n");
}

/**
 * Given only to threads that have a board; `board rules` prints them for agents outside bb.
 * The rules stay English. Only the quoted phrases follow `language`.
 * `telegram` defaults to false: new lines are marked on the board, and no bot is promised.
 */
export function rules({ language, userName, telegram = false }: { language: Language; userName: string; telegram?: boolean }): string {
  const name = displayName(userName);
  // "the user" is lowercase; at the start of a sentence it takes a capital.
  const Name = name === "the user" ? "The user" : name;
  const phrase = textsFor(language).rules;
  const notice = telegram
    ? `The Telegram bot sends ${name} only the lines of need; everything else waits on the board, marked as new. What must be known at once, such as money at risk or a fault that grows meanwhile, goes into need too, and nothing else that needs no answer.`
    : "New lines are marked as new on the board.";
  return `This thread has a board. ${Name} follows the work on the board and answers there, and also writes to you in the chat when they want to talk. Everything meant for ${name} goes on the board, as complete as a final report would be. Keep it with \`bb threadboard\` (\`bb threadboard --help\`).
- A line is a headline, one sentence. Behind it, in --details, stands the full report to ${name}: result, numbers, why, what follows. ${Name} knows the project: no basics, no history, only this matter.
- The headline carries the result itself, with its number or verdict ("${phrase.example}"), not the name of a topic. No line without details.
- ${Name} does not follow your steps in the thread, so what is missing on the board is lost: every result, also of your child threads, every fault, changed number or plan, and every decision you took without ${name}.
- Sections: need (what only ${name} can decide or give, one question per line, with what each answer leads to and your advice; --options "${phrase.options}" when there are ready answers), now, done, found, next.
- now holds only what runs at this moment: one line per piece of work, two or three sentences on how far it is. Edit it in place; ${name} is not told of these edits. It is no report and no plan: a result or a fault goes at once into a line of its own in done or found, what comes later into next. When the work ends, its line leaves now.
- Change single lines, never rewrite the board: \`put <section> <id>\` moves a line, \`edit\` changes some words. Several commands go into one call with &&, best together with the last step of your work: every call of its own reads your whole context again. Outside now a changed line is shown to ${name} as new, so leave the unchanged ones alone. Remove done lines older than about a week.
- What was on any board before, removed lines too: \`find "<words>"\`, and \`history <id>\` for one line.
- Write the board in the language the user writes in.
- ${Name}'s answers come together in one message that begins with "${phrase.opening}": «headline of the line»: their words. Each answer covers only its line; \`bb threadboard show\` gives the id when two headlines are alike. Act on them, then move or remove those lines.
- ${notice}
- Every message ${name} writes in this thread, answers from the board too, gets a real reply in the chat at the end of the turn: a few plain sentences that answer what was asked or say what came of it. The reply comes besides the board, not instead of it: status, results, faults and questions that need an answer still go into their lines. A turn that ${name} did not begin (a reminder, a message of another agent, finished background work) ends only with "${phrase.updated}" No reports between your steps.`;
}
