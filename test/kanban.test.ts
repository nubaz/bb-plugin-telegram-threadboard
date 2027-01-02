import assert from "node:assert/strict";
import { test } from "node:test";
import { cards, columnOf, groups, matches, type Work } from "../boards/kanban.ts";
import type { Board, Item, Section } from "../boards/shape.ts";

let clock = 1000;
const item = (section: Section, text: string, over: Partial<Item> = {}): Item => ({ id: text, section, text, details: "", options: [], answer: "", createdAt: ++clock, updatedAt: clock, ...over });
const board = (threadId: string, items: Item[], over: Partial<Board> = {}): Board => ({ threadId, title: threadId, goal: "", updatedAt: clock, seenAt: 0, items, ...over });
const work = (id: string, over: Partial<Work> = {}): Work => ({ id, displayTitle: id, projectId: "p1", sectionId: null, parentThreadId: null, providerId: "codex", status: "idle", updatedAt: 5, isArchived: false, isHidden: false, isPinned: false, hasPendingInteraction: false, ...over });

test("an open question outweighs work, work outweighs plans, and the rest is done", () => {
  const all = [item("need", "q"), item("now", "n"), item("next", "x"), item("done", "d")];
  assert.equal(columnOf(all, true, false), "need");
  assert.equal(columnOf([{ ...all[0]!, answer: "yes" }, ...all.slice(1)], false, false), "now");
  assert.equal(columnOf(all.slice(2), true, false), "now");
  assert.equal(columnOf(all.slice(2), false, false), "next");
  assert.equal(columnOf(all.slice(3), false, false), "done");
  assert.equal(columnOf([], false, true), "need");
});

test("a card shows the line of its own column, never a question that is answered", () => {
  const [a] = cards([work("thr_a")], [board("thr_a", [item("need", "old question", { answer: "yes" }), item("done", "result"), item("next", "plan")])], "mine");
  assert.deepEqual([a!.column, a!.line, a!.questions], ["next", "plan", 0]);
  const [b] = cards([work("thr_b", { status: "active" })], [board("thr_b", [item("done", "result")])], "mine");
  assert.deepEqual([b!.column, b!.line, b!.busy], ["now", "result", true]);
});

test("my threads: no children, nothing archived or hidden, but threads without a board and work outside bb", () => {
  const works = [work("thr_a"), work("thr_kid", { parentThreadId: "thr_a", status: "active" }), work("thr_old", { isArchived: true }), work("thr_hid", { isHidden: true })];
  const boards = [board("mac-work", [item("done", "x")]), board("thr_gone", [item("need", "nobody waits")])];
  const mine = cards(works, boards, "mine");
  assert.deepEqual(mine.map((c) => c.id).sort(), ["mac-work", "thr_a"]);
  const a = mine.find((c) => c.id === "thr_a")!;
  assert.deepEqual([a.children, a.column], [1, "now"]);
  assert.ok(cards(works, boards, "all").some((c) => c.id === "thr_kid"));
});

test("groups follow the sidebar, a place that is gone counts as none, empty ones are left out", () => {
  const all = cards([work("thr_a", { sectionId: "s2" }), work("thr_b"), work("thr_c", { sectionId: "deleted" }), work("thr_d", { sectionId: "s1" })], [], "mine");
  const shown = (by: "section" | "project" | "none", places: { id: string; name: string }[]) => groups(all, by, places, "rest").map((g) => [g.name, g.cards.length]);
  assert.deepEqual(shown("section", [{ id: "s1", name: "One" }, { id: "s2", name: "Two" }, { id: "s3", name: "Three" }]), [["One", 1], ["Two", 1], ["rest", 2]]);
  assert.deepEqual(shown("project", [{ id: "p1", name: "P" }]), [["P", 4]]);
  assert.deepEqual(shown("none", []), [["rest", 4]]);
});

test("every word must be found in the name or the line", () => {
  const [c] = cards([work("thr_a", { displayTitle: "Радар 17" })], [board("thr_a", [item("done", "Тесты прошли")])], "mine");
  assert.equal(matches(c!, "радар тесты"), true);
  assert.equal(matches(c!, "радар город"), false);
});
