import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { historyText, hitsText } from "../boards/shape.ts";
import { createStore } from "../boards/store.ts";

const dir = (process.env.BOARDS_DIR = mkdtempSync(join(tmpdir(), "boards-history-")));
const { default: plugin } = await import("../server.ts");
const folder = () => mkdtempSync(join(tmpdir(), "boards-h-"));
const DAY = 86_400_000;
const at = (s: ReturnType<typeof createStore>, board: string, id: string) => s.get(board)!.items.find((i) => i.id === id)!.updatedAt;

test("every state of a line is kept: words, section, answer, removal; reading and pinning are no change", () => {
  let t = 1_000;
  const s = createStore(folder(), () => ++t);
  s.put("a", "need", "q", "Which one?", { details: "Two are there", options: ["One", "Two"] });
  s.put("a", "next", "other", "Later");
  s.answer("a", "q", "One", at(s, "a", "q"));
  s.seen("a", t);
  s.pin("a", true);
  s.edit("a", "q", "Which one", "Which of them");
  s.put("a", "done", "q", "It is the first");
  s.remove("a", "q");
  const versions = s.history.line("a", "q");
  assert.deepEqual(versions.map((v) => [v.section, v.text, v.answer, v.gone]), [
    ["done", "It is the first", "", true], ["done", "It is the first", "", false], ["need", "Which of them?", "", false], ["need", "Which one?", "One", false], ["need", "Which one?", "", false]]);
  assert.deepEqual(versions.map((v) => v.at), [...versions.map((v) => v.at)].sort((x, y) => y - x));
  assert.deepEqual([...s.history.changes().get("a")!], [["q", 4]]);
  assert.match(historyText(versions), /removed from done {2}It is the first\n.*\n.*\n.*Which one\?\n {4}answer: "One"\n/);
});

test("the answers of all lines stand together, the newest first, also when the line has changed or is gone", () => {
  let t = 1_000;
  const s = createStore(folder(), () => ++t);
  s.title("a", "Exchange");
  s.put("a", "done", "x", "Fees are checked", { details: "No difference" });
  s.put("a", "found", "y", "A gap");
  s.answer("a", "x", "Check again", at(s, "a", "x"));
  s.answer("a", "y", "Mend it", at(s, "a", "y"));
  s.put("a", "now", "x", "Checking again");
  s.remove("a", "y");
  s.answer("a", "x", "Good", at(s, "a", "x"));
  // Noted again without a new answer: still one.
  s.look("a");
  assert.deepEqual(s.history.answers().map((a) => [a.title, a.id, a.section, a.text, a.answer]), [
    ["Exchange", "x", "now", "Checking again", "Good"], ["Exchange", "y", "found", "A gap", "Mend it"], ["Exchange", "x", "done", "Fees are checked", "Check again"]]);
  assert.equal(s.history.answers(1).length, 1);
});

test("the search finds parts of words in any case, earlier and removed lines too, and says which", () => {
  let t = 1_000;
  const s = createStore(folder(), () => ++t);
  s.title("a", "Биржа");
  s.put("a", "done", "keys", "Ключи биржи сменены", { details: "Счёт проверен. ".repeat(20) + "**Осталось 100%** и под_чёркивание." });
  s.put("a", "found", "old", "Ошибка в расчёте");
  s.edit("a", "old", "Ошибка в расчёте", "Всё верно");
  s.put("b", "found", "gone", "Ошибка в отчёте");
  s.remove("b", "gone");
  const ids = (words: string) => s.history.find(words).map((h) => [h.id, h.now, h.gone]);
  assert.deepEqual(ids("БИРЖ ключ"), [["keys", true, false]]);
  assert.deepEqual(ids("ошибка"), [["gone", false, true], ["old", false, false]]);
  assert.deepEqual(ids("счет проверен"), [["keys", true, false]]);
  assert.deepEqual(ids("100% под_ч"), [["keys", true, false]]);
  assert.deepEqual([ids("%"), ids("100_"), ids("нет такого"), ids("  ")], [[["keys", true, false]], [], [], []]);
  const [hit] = s.history.find("осталось");
  assert.ok(hit!.snippet.includes("Осталось 100%") && hit!.snippet.length < 210 && hit!.title === "Биржа");
  assert.match(hitsText(s.history.find("ошибка")), /b {2}removed {2}gone {2}Ошибка в отчёте\n.*a \(Биржа\) {2}earlier {2}old/);
  assert.equal(s.history.find("о", 1).length, 1);
  // What is hidden is hidden before the text is cut.
  assert.equal(s.history.find("осталось", 20, (x) => x.replace("Осталось", "•"))[0]!.snippet, "");
});

test("done counts a line once, in the week it was first done", () => {
  let t = 100 * DAY;
  const s = createStore(folder(), () => ++t);
  s.put("a", "done", "early", "x");
  t += 6 * DAY;
  s.put("a", "done", "one", "x");
  s.put("a", "now", "one", "again");
  t += 6 * DAY;
  s.put("a", "done", "one", "x");
  s.put("a", "done", "two", "x");
  s.remove("a", "two");
  assert.deepEqual(s.history.done(), { week: 2, before: 1 });
});

test("a line changed in an editor is noted at the next look, once", () => {
  const where = folder(), s = createStore(where), file = join(where, "a.md");
  s.put("a", "found", "x", "Before");
  writeFileSync(file, readFileSync(file, "utf8").replace("Before", "After"));
  s.look("a");
  s.look("a");
  assert.deepEqual(s.history.line("a", "x").map((v) => v.text), ["After", "Before"]);
});

test("each version names the thread that wrote its words, whoever caused the look", () => {
  let t = 1_000;
  const where = folder(), s = createStore(where, () => ++t), file = join(where, "a.md");
  const by = (id: string) => s.history.line("a", id).map((v) => [v.text, v.answer, v.gone, v.by]);
  s.as("thr_b", () => s.put("a", "need", "q", "Theirs?"));
  s.answer("a", "q", "Yes", at(s, "a", "q"));
  assert.deepEqual(by("q"), [["Theirs?", "Yes", false, "thr_b"], ["Theirs?", "", false, "thr_b"]]);
  s.put("a", "found", "x", "Before");
  s.put("a", "found", "cut", "Cut in the editor");
  writeFileSync(file, readFileSync(file, "utf8").replace("Before", "After").replace("## Theirs?", "## Changed?").replace(/## Cut in the editor.*\n/, ""));
  s.as("thr_c", () => s.put("a", "found", "new", "New"));
  assert.deepEqual(by("x")[0], ["After", "", false, undefined]);
  assert.deepEqual(by("q")[0], ["Changed?", "", false, undefined]);
  assert.deepEqual(by("cut")[0], ["Cut in the editor", "", true, undefined]);
  s.as("thr_c", () => s.remove("a", "x"));
  assert.deepEqual([by("new")[0]![3], by("x")[0]![3]], ["thr_c", "thr_c"]);
});

test("a damaged or deleted history costs only the history", () => {
  const where = folder(), told: unknown[] = [], s = createStore(where, Date.now, (e) => told.push(e)), file = join(where, "history.db");
  s.put("a", "found", "x", "One");
  assert.equal(statSync(file).mode & 0o777, 0o600);
  s.history.close();
  writeFileSync(file, "this is no database, whatever its name says. ".repeat(100));
  s.put("a", "found", "x", "Two");
  assert.equal(s.get("a")!.items[0]!.text, "Two");
  assert.deepEqual(s.history.line("a", "x").map((v) => v.text), ["Two"]);
  assert.equal(told.length, 1);
  assert.equal(readdirSync(where).filter((f) => f.startsWith("history.db.broken-")).length, 1);
  rmSync(file);
  s.put("a", "found", "x", "Three");
  assert.deepEqual(s.history.line("a", "x").map((v) => v.text), ["Three"]);
  // Neither a database nor a place for one.
  const blocked = folder(), b = createStore(blocked, Date.now, (e) => told.push(e));
  rmSync(join(blocked, "history.db"), { force: true });
  createStore(join(blocked, "history.db"));
  b.put("a", "found", "x", "Four");
  assert.equal(b.get("a")!.items[0]!.text, "Four");
  assert.deepEqual([b.history.line("a", "x"), b.history.find("four"), b.history.done()], [[], [], { week: 0, before: 0 }]);
});

test("two programs that write at the same time lose no version", async () => {
  const where = folder(), script = join(import.meta.dirname, "../boards/cli.ts");
  createStore(where).goal("a", "x");
  const run = (...args: string[]) => new Promise<string>((done, fail) => execFile(process.execPath, [script, ...args, "--board", "a"], { env: { ...process.env, BOARDS_DIR: where } }, (error, out, err) => (error || err ? fail(error ?? new Error(err)) : done(out))));
  await Promise.all(Array.from({ length: 8 }, (_, n) => run("put", "found", n % 2 ? "x" : "y", `Text ${n}`)));
  const s = createStore(where);
  assert.deepEqual([...s.history.line("a", "x"), ...s.history.line("a", "y")].map((v) => v.text).sort(), Array.from({ length: 8 }, (_, n) => `Text ${n}`));
  assert.match(await run("find", "text 3"), /Text 3/);
  assert.equal((await run("history", "x")).trim().split("\n").length, 4);
});

test("in bb: commands and calls for history, search and counts; a line from another thread carries its name", async () => {
  const host = createFakePluginHost({ pluginId: "threadboard", sdk: { threads: { get: async ({ threadId }: { threadId: string }) => ({ id: threadId, title: threadId, archivedAt: threadId === "thr_away" ? 5 : null }) } } as any });
  await plugin(host.bb);
  const cli = async (args: string[], threadId?: string) => { const r = await host.harness.behavior.runCli(args, threadId ? { threadId } : undefined) as { stdout: string }; return r.stdout; };
  await cli(["put", "need", "own", "Mine?"], "thr_a");
  await cli(["put", "need", "foreign", "Theirs?", "--thread", "thr_a"], "thr_b");
  await cli(["put", "need", "left", "Forgotten?"], "thr_away");
  await cli(["put", "done", "ready", "Ready"], "thr_a");
  assert.match(await cli(["show"], "thr_a"), /own {2}Mine\? {2}\[no details\]\nneed {2}foreign {2}Theirs\? {2}\[no details\] {2}\[by thr_b\]/);
  const list = await host.harness.behavior.callRpc("boards", {}) as { threadId: string; items: { id: string; by?: string; past: number }[] }[];
  assert.deepEqual(list.find((b) => b.threadId === "thr_a")!.items.map((i) => [i.id, i.by, i.past]), [["own", undefined, 0], ["foreign", "thr_b", 0], ["ready", undefined, 0]]);
  // Its own thread takes the line over.
  await cli(["edit", "foreign", "Theirs", "Ours"], "thr_a");
  assert.equal(createStore(dir).get("thr_a")!.items.find((i) => i.id === "foreign")!.by, undefined);
  assert.match(await cli(["history", "foreign"], "thr_a"), /Ours\?\n.*Theirs\? {2}\[by thr_b\]$/);
  assert.match(await cli(["find", "THEIRS"]), /thr_a.*earlier {2}foreign/);
  // The question in the archived thread is nobody's.
  const counts = await host.harness.behavior.callRpc("counts", {}) as { open: number; since: number; week: number };
  assert.deepEqual([counts.open, counts.week, counts.since <= Date.now()], [2, 1, true]);
  assert.match(await cli(["counts"]), /^open questions: 2, the oldest since .*\ndone in the last 7 days: 1, in the 7 days before: 0$/);
  await host.harness.lifecycle.dispose();
});
