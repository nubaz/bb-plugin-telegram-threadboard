import type { TelegramTexts } from "../lang/index.ts";
import { clean, type Answer, type Ask, type Question } from "./ask.ts";

export interface Head { title: string; place: string; link: string | null; /** The number of the first card of a question that was reworded since: it keeps its place among those that wait. */ first?: number; /** The user began this card, to write to a line of a board. */ note?: boolean; /** This question took the place of another in the same message. */ changed?: boolean; /** The user was told that words need a second press, so they do. */ twice?: boolean; /** What was asked, before anything was hidden. */ print?: string; /** The thread that really asks, when it is not the one the answer goes to. */ asker?: { id: string; title: string } }
export interface Button { text: string; callback_data?: string; url?: string }
export interface Message { text: string; buttons: Button[][] }

export const esc = (t: string): string => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export const cut = (t: string, n: number): string => (t.length <= n ? t : `${t.slice(0, n - 1).trimEnd()}…`);
const label = (text: string, hint: string): string => text.replace(/\s*\(recommended\)\s*$/i, hint);

/** Where it comes from, small and last: the question is what counts. */
const from = (h: Head, t: TelegramTexts): string => `<i>${esc([cut(clean(h.title), 60), h.place.split(",")[0]!, h.changed ? t.changed : "", h.asker ? t.asks(cut(clean(h.asker.title), 60)) : ""].filter(Boolean).join(" · "))}</i>`;
const open = (h: Head, t: TelegramTexts): Button[][] => (h.link ? [[{ text: t.openInBb, url: h.link }]] : []);

/** The question itself and what is needed to decide. Agents often write both as one paragraph. */
export function parts(text: string): { title: string; details: string } {
  const [first = "", ...rest] = clean(text).split("\n");
  if (rest.join("").trim() || first.length <= 140) return { title: first.trim(), details: rest.join("\n").trim() };
  const sentences = first.match(/[^.!?]+(?:[.!?]+(?!\s|$)[^.!?]*)*[.!?]*\s*/g) ?? [first];
  const at = sentences.findLastIndex((s) => s.trim().endsWith("?"));
  if (at < 0 || sentences.length === 1) return { title: cut(first, 140), details: first };
  return { title: sentences[at]!.trim(), details: sentences.filter((_, i) => i !== at).join("").trim() };
}

/** The chat of Telegram has no tables here: a row becomes a line that begins with its first cell. */
export function untable(text: string): string {
  const cells = (row: string) => row.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replaceAll("\\|", "|"));
  return text.replace(/^[ \t]*\|.*\|[ \t]*\n[ \t]*\|[ \t:|-]+\|[ \t]*(?:\n[ \t]*\|.*)*/gm, (block) => {
    const [names, , ...rows] = block.split("\n").map(cells);
    return rows.map(([first, ...rest]) => `• ${first}: ${rest.flatMap((c, i) => (c ? [rest.length > 1 && names![i + 1] ? `${names![i + 1]!.toLowerCase()} ${c}` : c] : [])).join("; ")}`).join("\n");
  });
}

function body(ask: Ask, step: number, summary: string | null, chosen: readonly string[], t: TelegramTexts): string[] {
  if (ask.type === "elsewhere") return [`<b>${esc(cut(ask.title, 400))}</b>`, t.answerOnlyInBb];
  if (ask.type === "approval") {
    const { title, details } = parts(summary ?? t.asksPermission);
    // Never folded: a yes covers all of it.
    return [`<b>${esc(cut(title, 200))}</b>`, esc(cut(details, 700)), `<blockquote>${esc(ask.detail)}</blockquote>`, ask.note ? esc(ask.note) : ""];
  }
  const q = ask.questions[step]!;
  const { title, details } = parts(q.prompt);
  // The buttons already name the answers: only what they do not say stands in the text.
  const told = q.options.filter((o) => o.description), room = Math.floor(1400 / Math.max(1, told.length));
  // All of them together must leave room for the question: Telegram takes 4096 characters.
  const lines = told.map((o) => `<b>${esc(cut(clean(label(o.label, t.recommended)), Math.min(100, Math.ceil(room / 3))))}</b>: ${esc(cut(clean(o.description!), Math.min(250, Math.floor(room / 2))))}`);
  const count = ask.questions.length > 1 ? `${step + 1}/${ask.questions.length}. ` : "";
  return [`<b>${count}${esc(cut(title, 300))}</b>`, esc(cut(untable(details), 1500)), untable(details).length > 1500 ? t.cutHere : "", lines.join("\n"), q.multi && chosen.length === 0 ? t.chooseSeveral : ""];
}

export const cancel = (id: number, step: number, t: TelegramTexts): Button => ({ text: t.cancel, callback_data: `${id}.${step}.cancel` });

export function card(id: number, h: Head, ask: Ask, t: TelegramTexts, step = 0, summary: string | null = null, chosen: readonly string[] = []): Message {
  const key = (action: string) => `${id}.${step}.${action}`;
  const text = [...body(ask, step, summary, chosen, t), from(h, t)].filter(Boolean).join("\n\n");
  if (ask.type === "elsewhere") return { text, buttons: open(h, t) };
  if (h.note) return { text: [...body(ask, step, summary, chosen, t), t.writeHere, from(h, t)].filter(Boolean).join("\n\n"), buttons: [[cancel(id, step, t)]] };
  const own: Button[] = [{ text: t.ownAnswer, callback_data: key("own") }];
  if (ask.type === "approval") {
    const answers: Button[] = [...(ask.yes ? [{ text: t.yesButton, callback_data: key("yes") }] : []), { text: t.noButton, callback_data: key("no") }];
    return { text, buttons: [answers, own, ...(ask.yes ? [] : open(h, t))] };
  }
  const q = ask.questions[step]!;
  const rows: Button[][] = q.options.map((o, i) => [{ text: `${chosen.includes(o.value) ? "✔️ " : ""}${cut(clean(label(o.label, t.recommended)), 90)}`, callback_data: key(String(i)) }]);
  if (q.multi && q.options.length > 0) rows.push([{ text: t.done, callback_data: key("done") }]);
  return { text, buttons: [...rows, ...(q.freeText ? [own] : [])] };
}

/** The same message after the answer: what was asked and what came of it, no buttons. */
export function closed(h: Head, ask: Ask, summary: string | null, outcome: string, t: TelegramTexts): Message {
  const asked = ask.type === "question" ? ask.questions.map((q) => cut(parts(q.prompt).title, 300)).join("\n") : ask.type === "approval" ? (summary ? parts(summary).title : cut(ask.detail, 200)) : ask.title;
  return { text: [`<b>${esc(cut(asked, 900))}</b>`, esc(cut(clean(outcome.replaceAll(t.recommended, "")), 2700)), from(h, t)].join("\n\n"), buttons: [] };
}

export function answerText(q: Question, a: Answer | undefined, t: TelegramTexts): string {
  if (!a) return t.noAnswer;
  const picked = q.options.filter((o) => a.selected.includes(o.value)).map((o) => o.label);
  return [...picked, a.freeText].filter(Boolean).join("; ") || t.noAnswer;
}
