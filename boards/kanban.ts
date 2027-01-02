/** Where a piece of work stands on the page of all boards. Without files or bb, like shape.ts. */
import { byAge, isNew, lastNews, type Board, type Item } from "./shape.ts";

export const COLUMNS = ["need", "now", "next", "done"] as const;
export type Column = (typeof COLUMNS)[number];
/** What the page knows of a thread of bb. */
export type Work = { id: string; displayTitle: string; projectId: string; sectionId: string | null; parentThreadId: string | null; providerId: string; status: string; updatedAt: number; isArchived: boolean; isHidden: boolean; isPinned: boolean; hasPendingInteraction: boolean };
export type Card = { id: string; title: string; column: Column; line: string; questions: number; fresh: number; busy: boolean; children: number; at: number; pinned: number; providerId: string; sectionId: string | null; projectId: string | null };
export type Scope = "mine" | "all";
export type Grouping = "section" | "project" | "none";

export const isBusy = (status: string) => status === "active" || status === "starting" || status === "stopping";

/** An open question outweighs everything. What runs comes before what is planned, and a board with neither rests in the last column. */
export function columnOf(items: Item[], busy: boolean, asked: boolean): Column {
  if (asked || items.some((i) => i.section === "need" && !i.answer)) return "need";
  if (busy || items.some((i) => i.section === "now")) return "now";
  return items.some((i) => i.section === "next") ? "next" : "done";
}

/** The newest line of the card's own column; a resting one shows its last result. */
function lineOf(items: Item[], column: Column): string {
  const sorted = [...items].sort(byAge);
  const open = sorted.filter((i) => !(i.section === "need" && i.answer));
  return (open.find((i) => i.section === column) ?? open.find((i) => i.section === "done" || i.section === "found") ?? open[0])?.text ?? "";
}

/**
 * `mine`: the threads the user leads, which nobody put away, with or without a board.
 * `all`: also the threads that other threads started.
 * A board of work outside bb has no thread and always belongs to the user; one whose thread is archived or gone stays out.
 */
export function cards(works: Work[], boards: Board[], scope: Scope): Card[] {
  const board = new Map(boards.map((b) => [b.threadId, b]));
  const children = new Map<string, number>();
  for (const w of works) if (w.parentThreadId && !w.isArchived && isBusy(w.status)) children.set(w.parentThreadId, (children.get(w.parentThreadId) ?? 0) + 1);
  const card = (id: string, title: string, b: Board | undefined, w: Work | undefined): Card => {
    const items = b?.items ?? [];
    const busy = w ? isBusy(w.status) : false;
    const kids = children.get(id) ?? 0;
    const column = columnOf(items, busy || kids > 0, w?.hasPendingInteraction ?? false);
    return {
      id, title, column, line: lineOf(items, column), busy, children: kids,
      questions: Math.max(items.filter((i) => i.section === "need" && !i.answer).length, w?.hasPendingInteraction ? 1 : 0),
      fresh: items.filter((i) => isNew(i, b!.seenAt)).length,
      at: items.length ? lastNews(b!) : (w?.updatedAt ?? b!.updatedAt),
      pinned: b?.pinned ?? 0, providerId: w?.providerId ?? "", sectionId: w?.sectionId ?? null, projectId: w?.projectId ?? null,
    };
  };
  const shown = works.filter((w) => !w.isArchived && !w.isHidden && (scope === "all" || !w.parentThreadId));
  return [
    ...shown.map((w) => card(w.id, w.displayTitle, board.get(w.id), w)),
    ...boards.filter((b) => !b.threadId.startsWith("thr_")).map((b) => card(b.threadId, b.title || b.threadId, b, undefined)),
  ].sort((a, b) => b.pinned - a.pinned || b.at - a.at);
}

export type Group = { key: string; name: string; cards: Card[] };
const keyOf = (c: Card, by: Grouping) => (by === "section" ? c.sectionId : by === "project" ? c.projectId : null) ?? "";

/** In the order of the sidebar; what has no place comes last. Groups without cards are left out. */
export function groups(all: Card[], by: Grouping, places: { id: string; name: string }[], rest: string): Group[] {
  const known = new Set(places.map((p) => p.id));
  return [...places, { id: "", name: rest }]
    .map(({ id, name }) => ({ key: id, name, cards: all.filter((c) => (known.has(keyOf(c, by)) ? keyOf(c, by) : "") === id) }))
    .filter((g) => g.cards.length > 0);
}

/** Every word must stand in the name or in the line that is shown. */
export const matches = (c: Card, words: string) => words.toLowerCase().split(/\s+/).every((w) => `${c.title} ${c.line}`.toLowerCase().includes(w));
