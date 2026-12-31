import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { execFile, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asText, BoardError, byAge, byRank, headline, isNew, MAX_TEXT, message, rules } from "../boards/shape.ts";
import { createStore } from "../boards/store.ts";

const folder = () => mkdtempSync(join(tmpdir(), "boards-"));
function fresh(dir = folder()) {
  let t = 0;
  return createStore(dir, () => ++t);
}

const at = (s: ReturnType<typeof createStore>, board: string, id: string) => s.get(board)!.items.find((i) => i.id === id)!.updatedAt;

test("a line is added, reworded, moved and removed without touching the others", () => {
  const s = fresh();
  s.goal("a", "Radar");
  s.put("a", "now", "v16", "Version 16 is tested");
  s.put("a", "next", "v17", "Then 17");
  s.edit("a", "v16", "is tested", "passed");
  s.put("a", "done", "v16");
  assert.equal(asText(s.all()[0]!), "goal: Radar\ndone  v16  Version 16 passed  [no details]\nnext  v17  Then 17  [no details]");
  s.remove("a", "v17");
  assert.equal(s.all()[0]!.items.length, 1);
});
test("an answer an outside agent has not fetched outlives its line", () => {
  for (const act of ["put", "edit", "remove"] as const) {
    const s = fresh();
    s.put("a", "need", "q", "Which one?");
    assert.ok(s.answer("a", "q", "The first", at(s, "a", "q"), true));
    if (act === "put") s.put("a", "need", "q", "Which two?");
    else if (act === "edit") s.edit("a", "q", "one", "two");
    else s.remove("a", "q");
    const { answers, said } = s.collect("a");
    assert.deepEqual(answers, []);
    assert.deepEqual(said, [`«Which one?» (q${act === "remove" ? "" : ", since changed"}): The first`]);
  }
});
test("boards of two threads stay apart, and a dropped one is gone", () => {
  const s = fresh();
  s.put("a", "now", "x", "one");
  s.put("b", "now", "x", "two");
  s.drop("a");
  assert.equal(s.has("a"), false);
  assert.deepEqual(s.all().map((b) => b.items.map((i) => i.text)), [["two"]]);
});
test("mistakes are refused and change nothing", () => {
  const s = fresh();
  s.put("a", "now", "x", "one one");
  for (const bad of [
    () => s.put("a", "now", "new"), () => s.put("a", "now", "Bad Id", "t"), () => s.put("a", "now", "y", " "),
    () => s.put("a", "now", "y", "z".repeat(MAX_TEXT + 1)), () => s.edit("a", "x", "one", "1"), () => s.edit("a", "x", "", "1"), () => s.remove("a", "nope"),
  ]) assert.throws(bad, BoardError);
  assert.equal(asText(s.all()[0]!), "goal: -\nnow  x  one one  [no details]");
});
test("replacement words are taken literally", () => {
  const s = fresh();
  s.put("a", "now", "x", "price is low");
  s.edit("a", "x", "low", "$& $1");
  assert.equal(s.all()[0]!.items[0]!.text, "price is $& $1");
});
test("a question keeps its explanation, takes an answer, and asks anew when it is put again", () => {
  const s = fresh();
  s.put("a", "need", "q", "Which?", { details: "Long story", options: ["Да", "Нет"] });
  s.answer("a", "q", "Да", at(s, "a", "q"));
  const line = () => s.all()[0]!.items[0]!;
  assert.deepEqual([line().details, line().options, line().answer], ["Long story", ["Да", "Нет"], "Да"]);
  s.put("a", "need", "q", "Which one?");
  assert.deepEqual([line().text, line().details, line().answer], ["Which one?", "Long story", ""]);
  assert.throws(() => s.put("a", "now", "n", "t", { options: ["x"] }), BoardError);
  assert.throws(() => s.put("a", "need", "n", "t", { options: ["1", "2", "3", "4", "5"] }), BoardError);
});
test("words are changed in the details too, and only a change makes a line new", () => {
  const s = fresh();
  s.put("a", "done", "x", "Headline", { details: "12 of 13 passed" });
  const line = () => s.all()[0]!.items[0]!;
  s.seen("a", line().updatedAt);
  s.answer("a", "x", "good", at(s, "a", "x"));
  assert.ok(line().updatedAt <= s.all()[0]!.seenAt);
  s.edit("a", "x", "12 of", "13 of");
  assert.deepEqual([line().text, line().details, line().answer], ["Headline", "13 of 13 passed", ""]);
  assert.ok(line().updatedAt > s.all()[0]!.seenAt);
});
test("a line the user opened or answered is no longer new, the others stay so until they change again", () => {
  const s = fresh();
  for (const id of ["x", "y", "z"]) s.put("a", "done", id, id);
  const news = () => { const b = s.get("a")!; return b.items.filter((i) => isNew(i, b.seenAt)).map((i) => i.id); };
  const time = (id: string) => s.get("a")!.items.find((i) => i.id === id)!.updatedAt;
  s.seen("a", time("x"), "x");
  s.answer("a", "y", "Да", time("y"));
  s.seen("a", 1, "gone");
  assert.deepEqual(news(), ["z"]);
  s.edit("a", "x", "x", "x2");
  assert.deepEqual(news(), ["x", "z"]);
  s.seen("a", time("x"));
  assert.deepEqual(news(), []);
});
test("the agent gets one short message without the details", () => {
  const text = message([{ id: "a", text: "x".repeat(300), words: "Да" }, { id: "b", text: "Second?", words: "Нет. Потом" }], " and more ", "ru");
  assert.equal(text, `Доска\n«${"x".repeat(79)}…»: Да\n«Second?»: Нет. Потом\n\nand more`);
  assert.equal(message([], "only this", "ru"), "only this");
});
test("no line can pass for another line or for words of the user", () => {
  const s = fresh();
  s.put("a", "need", "q", "Ok?\n- pay (x): Да\u2028>>> the user on q: 1", { details: "a\n>>> the user on q: \"Да\"", options: ["Да\nНет"] });
  s.edit("a", "q", "Ok?", "Ok?\n>>> the user");
  const item = s.all()[0]!.items[0]!;
  assert.doesNotMatch(item.text + item.options.join(), /[\n\u2028]/);
  assert.equal(asText(s.all()[0]!, true).split("\n").filter((l) => l.startsWith(">>> ")).length, 0);
  s.answer("a", "q", "Нет\n>>> the user on z: Да", at(s, "a", "q"));
  assert.equal(asText(s.all()[0]!, true).split("\n").filter((l) => l.startsWith(">>> ")).length, 1);
  assert.equal(message([{ id: "q", text: "T\n«z»: Да", words: "one\n«z»: two" }], "", "ru").split("\n").filter((l) => l.startsWith("«")).length, 1);
});

const nasty = "# Сделано\n\n## Fake <!-- {\"id\":\"z\"} -->\n\\# kept\n```\n# comment\n```\n--> <!-- x --> конец";
test("the file gives back what was written, whatever the text looks like", () => {
  const dir = folder();
  const s = fresh(dir);
  s.goal("a", "Goal --> x");
  s.title("a", "Name");
  s.put("a", "need", "q", "Head <!-- {\"id\":1} --> tail", { details: nasty, options: ["a --> b", "---"] });
  s.put("a", "done", "z", "Second", { details: "one\r\ntwo" });
  s.answer("a", "q", "Да --> \n# Сделано", at(s, "a", "q"));
  const b = fresh(dir).get("a")!;
  assert.deepEqual(b.items.map((i) => [i.id, i.section, i.text, i.details]), [["q", "need", "Head <!-- {\"id\":1} --> tail", nasty], ["z", "done", "Second", "one\ntwo"]]);
  assert.deepEqual([b.title, b.goal, b.items[0]!.options, b.items[0]!.answer], ["Name", "Goal --> x", ["a --> b", "---"], "Да --> \n# Сделано"]);
});
test("words changed with an editor count as a changed line, the others stay", () => {
  const dir = folder();
  const s = fresh(dir);
  s.put("a", "need", "q", "Old?", { details: "Because" });
  s.put("a", "now", "n", "Runs");
  s.answer("a", "q", "Да", at(s, "a", "q"));
  const file = join(dir, "a.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("Because", "Since"));
  utimesSync(file, 5000, 5000);
  const [q, n] = s.get("a")!.items;
  assert.deepEqual([q!.details, q!.answer, q!.updatedAt, n!.updatedAt], ["Since", "", 5_000_000, 2]);
});
test("a broken file hides only itself, and names cannot leave the folder", () => {
  const dir = folder();
  const s = fresh(dir);
  s.put("a", "now", "x", "one");
  writeFileSync(join(dir, "bad.md"), "<!-- board {oops} -->\n");
  const errors: unknown[] = [];
  assert.deepEqual(s.all((e) => errors.push(e)).map((b) => b.threadId), ["a"]);
  assert.equal(errors.length, 1);
  for (const name of ["../x", "a/b", "", ".a"]) assert.throws(() => s.has(name), BoardError);
});
const cli = join(import.meta.dirname, "../boards/cli.ts");
const run = (dir: string, ...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { PATH: process.env.PATH, BOARDS_DIR: dir, BOARD: "goose" } });
test("an agent outside bb keeps a board and gets each answer once", () => {
  const dir = folder();
  assert.match(run(dir, "put", "now", "x", "one").stderr, /start it/);
  run(dir, "start", "Гусь", "Проба");
  assert.equal(run(dir, "put", "need", "q", "Да?", "--details", "why", "--options", "Да|Нет").stdout, "ok\n");
  const s = createStore(dir);
  assert.deepEqual([s.get("goose")!.title, s.get("goose")!.items[0]!.options], ["Гусь", ["Да", "Нет"]]);
  s.answer("goose", "q", "Нет", at(s, "goose", "q"), true);
  assert.equal(run(dir, "wait").stdout, 'the user on q ("Да?"): "Нет"\n');
  assert.equal(run(dir, "answers").stdout, "no new answers\n");
  assert.match(run(dir, "show").stdout, />>> the user on q: "Нет"/);
  assert.doesNotMatch(run(dir, "rules").stdout, /bb board/);
  assert.equal(run(dir, "nonsense").status, 1);
});
test("many writers at once lose nothing", async () => {
  const dir = folder();
  createStore(dir).goal("goose", "G");
  await Promise.all(Array.from({ length: 12 }, (_, n) => new Promise((done, fail) =>
    execFile(process.execPath, [cli, "put", "now", `n${n}`, `line ${n}`], { env: { PATH: process.env.PATH, BOARDS_DIR: dir, BOARD: "goose" } }, (error) => (error ? fail(error) : done(0))))));
  assert.equal(createStore(dir).get("goose")!.items.length, 12);
  assert.deepEqual(readdirSync(dir).filter((f) => f !== "history.db"), ["goose.md"]);
});
test("an answer to a question that changed on the way is not noted at the new one", () => {
  const s = fresh();
  s.put("a", "need", "q", "Buy one?");
  const asked = at(s, "a", "q");
  s.put("a", "need", "q", "Buy three?");
  assert.equal(s.answer("a", "q", "Да", asked), false);
  assert.equal(s.get("a")!.items[0]!.answer, "");
  assert.equal(s.answer("a", "gone", "Да", asked), false);
});
test("a writer that was slower than its lock is refused and leaves the newer file alone", () => {
  const dir = folder();
  createStore(dir).put("a", "now", "a", "old");
  const lock = join(dir, "a.md.lock");
  let once = true;
  const slow = createStore(dir, () => {
    if (once) {
      once = false;
      utimesSync(lock, 1, 1);
      createStore(dir).put("a", "now", "b", "from B");
    }
    return Date.now();
  });
  assert.throws(() => slow.put("a", "now", "a", "from A"), /try again/);
  assert.deepEqual(createStore(dir).get("a")!.items.map((i) => i.text), ["old", "from B"]);
  assert.deepEqual(readdirSync(dir).filter((f) => f !== "history.db"), ["a.md"]);
});
test("two changes in the same millisecond are told apart", () => {
  const dir = folder();
  const s = createStore(dir, () => 1000);
  s.put("a", "need", "q", "Buy one?");
  const one = at(s, "a", "q");
  s.put("a", "need", "q", "Buy three?");
  assert.equal(s.answer("a", "q", "Да", one), false);
  const three = at(s, "a", "q");
  const file = join(dir, "a.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("three", "nine"));
  utimesSync(file, 1, 1);
  assert.equal(s.answer("a", "q", "Да", three), false);
  s.remove("a", "q");
  s.put("a", "need", "q", "Buy ten?");
  assert.equal(s.answer("a", "q", "Да", three), false);
});
test("every dropped board is kept", () => {
  const dir = folder();
  const s = createStore(dir);
  for (let n = 0; n < 30; n++) {
    s.put("a", "now", "x", `text ${n}`);
    s.drop("a");
  }
  assert.equal(readdirSync(join(dir, "old")).length, 30);
});
test("words to a removed line reach an agent outside bb once", () => {
  const dir = folder();
  run(dir, "start", "Goose", "Trial");
  const s = createStore(dir);
  s.say("goose", "К убранной строке: --> нет");
  s.say("goose", "К убранной строке: --> нет");
  assert.equal("said" in s.get("goose")!, false);
  assert.equal(run(dir, "answers").stdout, 'the user: "К убранной строке: --> нет"\n');
  assert.equal(run(dir, "answers").stdout, "no new answers\n");
});

test("what runs is never new, its result is", () => {
  const s = fresh();
  s.put("a", "now", "run", "12 of 40");
  const news = () => { const b = s.get("a")!; return b.items.filter((i) => isNew(i, b.seenAt)).map((i) => i.id); };
  s.edit("a", "run", "12", "13");
  assert.deepEqual(news(), []);
  s.put("a", "done", "run", "40 of 40");
  assert.deepEqual(news(), ["run"]);
});
test("a file with Russian headings is read, and a change writes English headings without making a line new", () => {
  const dir = folder();
  const s = fresh(dir);
  s.put("a", "need", "q", "Ask");
  s.put("a", "now", "n", "Runs");
  s.put("a", "done", "d", "Did");
  s.put("a", "found", "f", "Saw");
  s.put("a", "next", "x", "Later");
  s.answer("a", "q", "Yes", at(s, "a", "q"));
  const file = join(dir, "a.md");
  writeFileSync(file, readFileSync(file, "utf8")
    .replaceAll("# Needs you", "# Ждёт тебя")
    .replaceAll("# Now", "# Сейчас")
    .replaceAll("# Done", "# Сделано")
    .replaceAll("# Found", "# Нашлось")
    .replaceAll("# Next", "# Дальше"));
  const before = s.get("a")!;
  const byId = (board: NonNullable<ReturnType<typeof s.get>>, id: string) => board.items.find((i) => i.id === id)!;
  assert.equal(byId(before, "q").answer, "Yes");
  assert.equal(isNew(byId(before, "q"), before.seenAt), false);
  assert.deepEqual(["q", "n", "d", "f", "x"].map((id) => byId(before, id).section), ["need", "now", "done", "found", "next"]);
  s.goal("a", "Keep");
  const raw = readFileSync(file, "utf8");
  for (const heading of ["# Needs you", "# Now", "# Done", "# Found", "# Next"]) assert.match(raw, new RegExp(heading));
  assert.doesNotMatch(raw, /[А-Яа-яЁё]/);
  const after = s.get("a")!;
  for (const id of ["q", "n", "d", "f", "x"]) {
    assert.equal(byId(after, id).updatedAt, byId(before, id).updatedAt);
    assert.equal(byId(after, id).readAt, byId(before, id).readAt);
    assert.equal(isNew(byId(after, id), after.seenAt), isNew(byId(before, id), before.seenAt));
  }
  assert.equal(byId(after, "q").answer, "Yes");
});
test("english rules have no cyrillic and do not name anyone", () => {
  const text = rules({ language: "en", userName: "Ada" });
  assert.doesNotMatch(text, /[А-Яа-яЁё]/);
  assert.equal(text.includes("Ko" + "ro"), false);
  assert.match(text, /Board updated\./);
  assert.match(text, /Yes\|No/);
  assert.match(text, /Write the board in the language the user writes in\./);
  assert.doesNotMatch(text, /Telegram/);
  assert.match(rules({ language: "en", userName: "Ada", telegram: true }), /Telegram/);
  const russian = rules({ language: "ru", userName: "Ada" });
  assert.match(russian, /Доска обновлена\./);
  assert.match(russian, /Да\|Нет/);
  assert.match(text, /Every message Ada writes in this thread, answers from the board too, gets a real reply in the chat/);
  assert.doesNotMatch(text, /the chat stays empty/);
  assert.match(russian, /Версия 16: 3 ошибки из 214 тестов, одна теряет деньги/);
  assert.match(russian, /"Доска"/);
});
test("userName appears in the rules", () => {
  assert.match(rules({ language: "en", userName: "Ada" }), /Ada/);
  assert.match(rules({ language: "ru", userName: "Ada" }), /Ada/);
  assert.match(rules({ language: "en", userName: "" }), /the user/);
  assert.match(rules({ language: "ru", userName: " " }), /the user/);
  assert.doesNotMatch(rules({ language: "en", userName: "" }), /\b(he|she|his|her)\b/);
});
test("an empty board carries the name of its thread, and starting again changes nothing", () => {
  const s = fresh();
  s.start("a", " New\nwork ");
  assert.deepEqual([s.get("a")!.title, s.get("a")!.goal, s.get("a")!.items], ["New work", "", []]);
  s.put("a", "now", "x", "Runs");
  s.start("a", "Other");
  assert.deepEqual([s.get("a")!.title, s.get("a")!.items.length], ["New work", 1]);
  s.start("b", "");
  assert.equal(s.get("b")!.title, "");
});
test("boards stand as in a messenger: pinned first, then by news; reading and section now move nothing", () => {
  let at = 0;
  const dir = folder();
  const s = createStore(dir, () => ++at * 100);
  s.put("a", "found", "x", "a old");
  s.put("a", "now", "run", "a runs");
  s.put("b", "found", "x", "b new");
  s.put("a", "now", "run", "a still runs");
  s.seen("a", 10_000);
  const order = () => s.all().sort(byRank).map((b) => b.threadId);
  assert.deepEqual(order(), ["b", "a"]);
  s.pin("a", true);
  s.put("b", "need", "q", "Pay?");
  assert.deepEqual(order(), ["a", "b"]);
  assert.equal(createStore(dir).get("a")!.pinned !== undefined, true);
  s.pin("a", false);
  assert.deepEqual(order(), ["b", "a"]);
  assert.deepEqual([headline(s.get("a")!), headline(s.get("b")!)], ["a still runs", "Pay?"]);
  s.put("b", "need", "r", "Go?");
  s.answer("b", "r", "Yes", s.get("b")!.items.find((i) => i.id === "r")!.updatedAt);
  assert.deepEqual(s.get("b")!.items.filter((i) => i.section === "need").sort(byAge).map((i) => i.id), ["q", "r"]);
});

test("a second answer, or an edit by hand, does not take away the one not fetched yet", () => {
  const dir = folder(), s = fresh(dir);
  s.put("a", "need", "q", "Which one?");
  const asked = at(s, "a", "q");
  s.answer("a", "q", "The first", asked, true);
  s.answer("a", "q", "The second", asked, true);
  s.answer("a", "q", "The second", asked, true);
  const got = s.collect("a");
  assert.deepEqual([got.said, got.answers.map((i) => i.answer)], [["«Which one?» (q, an earlier answer, replaced since): The first"], ["The second"]]);
  s.answer("a", "q", "The third", asked, true);
  const file = join(dir, "a.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("Which one?", "Which two?"));
  const after = s.collect("a");
  assert.deepEqual([after.said, after.answers], [["«Which one?» (q, since changed): The third"], []]);
  assert.deepEqual(s.collect("a"), { answers: [], said: [] });
});

test("line separators in an answer do not hide its line", () => {
  const s = fresh();
  s.put("a", "need", "q", "Which one?");
  s.answer("a", "q", "one\u2028two\u2029three", at(s, "a", "q"), true);
  assert.equal(s.get("a")!.items[0]!.answer, "one\u2028two\u2029three");
});

test("the same answer to a line that changed in between is told each time", () => {
  const s = fresh();
  for (const [details, answer] of [["One", "yes"], ["Two", "no"], ["Three", "yes"]] as const) {
    s.put("a", "need", "q", "Go on?", { details });
    s.answer("a", "q", answer, at(s, "a", "q"), true);
  }
  s.remove("a", "q");
  s.put("a", "need", "p", "Same?");
  s.answer("a", "p", "yes", at(s, "a", "p"), true);
  s.put("a", "need", "p", "Same?");
  s.answer("a", "p", "yes", at(s, "a", "p"), true);
  s.put("a", "need", "p", "Same?");
  s.say("a", "A remark");
  s.say("a", "A remark");
  assert.deepEqual(s.collect("a").said.splice(3), ["«Same?» (p, since changed): yes", "«Same?» (p, since changed): yes", "A remark"]);
  for (const [details, answer] of [["One", "yes"], ["Two", "no"], ["Three", "yes"]] as const) {
    s.put("a", "need", "q", "Go on?", { details });
    s.answer("a", "q", answer, at(s, "a", "q"), true);
  }
  s.remove("a", "q");
  assert.deepEqual(s.collect("a").said, ["«Go on? (One)» (q, since changed): yes", "«Go on? (Two)» (q, since changed): no", "«Go on? (Three)» (q): yes"]);
});
