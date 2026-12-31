#!/usr/bin/env node
/** `board`: the same boards for agents that do not run in bb (Goose, Herdr, a plain terminal). English only: it cannot see the plugin settings. */
import { parseArgs } from "node:util";
import { asText, BoardError, displayName, historyText, hitsText, rules, SECTIONS, type Section } from "./shape.ts";
import { createStore, type Store } from "./store.ts";

const HELP = `board <command> [--folder <path>] --board <name>     the name may also stand in $BOARD; a new name starts a new board
                                             files live in $BOARDS_DIR or --folder; one of them is required

  start "<title>" "<goal>"          start a board: what the user calls the work, and what it is for
  put <section> <id> ["<text>"]     add a line, or move or reword it   [--details "<Markdown>"] [--options "Yes|No"]
  edit <id> "<from>" "<to>"         replace some words of a line or of its details
  rm <id>                           remove a line
  show [--full]                     print the board
  history <id> [--full]             what a line said before, the newest first
  find "<words>"                    search the lines of all boards, earlier and removed ones too
  list                              all boards
  answers                           what the user has answered since the last look; each answer comes once
  wait [--minutes 480]              the same, but waits until there is an answer; run it in the background
  end                               put the board away (into the folder "old")
  rules                             how a board is kept; read them once before you start

sections: ${SECTIONS.join(", ")}`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { board: { type: "string" }, folder: { type: "string" }, details: { type: "string" }, options: { type: "string" }, full: { type: "boolean" }, minutes: { type: "string" }, help: { type: "boolean", short: "h" } },
});
const [command, ...args] = positionals;
// BOARDS_DIR wins over --folder, same as inside bb, so tests and this command share one switch.
const dir = process.env.BOARDS_DIR || values.folder;
let store: Store | undefined;
const boards = () => {
  if (!dir) throw new BoardError("Set BOARDS_DIR or pass --folder <path>.");
  return (store ??= createStore(dir, Date.now, (error) => console.error(`history: ${error instanceof Error ? error.message : String(error)}`)));
};
const who = displayName();

const name = () => {
  const board = values.board ?? process.env.BOARD ?? process.env.BB_THREAD_ID;
  if (!board) throw new BoardError("which board? add --board <name> or set $BOARD");
  return board;
};
const existing = () => {
  const board = name();
  if (!boards().has(board)) throw new BoardError(`there is no board "${board}"; start it: board start "<title>" "<goal>" --board ${board}`);
  return board;
};
const arg = (n: number, what: string) => {
  const value = args[n];
  if (value === undefined) throw new BoardError(`${what} is missing; see: board --help`);
  return value;
};
const answers = (board: string) => {
  const { answers, said } = boards().collect(board);
  // The older words first: what stands last counts.
  return [...said.map((words) => `${who}: ${JSON.stringify(words)}`), ...answers.map((i) => `${who} on ${i.id} (${JSON.stringify(i.text)}): ${JSON.stringify(i.answer)}`)].join("\n");
};

async function run(): Promise<string> {
  if (!command || values.help) return HELP;
  switch (command) {
    case "rules": return rules({ language: "en", userName: "" }).replaceAll("`bb threadboard`", "`board`").replaceAll("`bb threadboard --help`", "`board --help`")
      .replace(`- The user's answers come together in one message that begins with "Board": «headline of the line»: their words. Each answer covers only its line; \`bb threadboard show\` gives the id when two headlines are alike.`, `- The user's answers come from \`board wait\` (in the background) or \`board answers\`, by line id. Look before you begin and before you end a piece of work.`);
    case "list": return boards().all((error) => console.error(String(error))).map((b) => `${b.threadId}  ${b.title || b.goal}`).join("\n") || "no boards yet";
    case "start": {
      const [title, goal] = [arg(0, "the title"), arg(1, "the goal")];
      boards().goal(name(), goal);
      boards().title(name(), title);
      return "ok";
    }
    case "show": return asText(boards().get(existing())!, values.full);
    case "put": {
      const section = arg(0, "the section");
      if (!(SECTIONS as readonly string[]).includes(section)) throw new BoardError(`no section "${section}"; there are ${SECTIONS.join(", ")}`);
      boards().put(existing(), section as Section, arg(1, "the id"), args[2], { details: values.details, options: values.options?.split("|") });
      return "ok";
    }
    case "edit": boards().edit(existing(), arg(0, "the id"), arg(1, "the old text"), arg(2, "the new text")); return "ok";
    case "rm": boards().remove(existing(), arg(0, "the id")); return "ok";
    case "history": return historyText(boards().history.line(name(), arg(0, "the id"), 20), values.full);
    case "find": return hitsText(boards().history.find(arg(0, "the words"), 10));
    case "end": boards().drop(existing()); return "ok";
    case "answers": return answers(existing()) || "no new answers";
    case "wait": {
      const board = existing();
      const until = Date.now() + (Number(values.minutes ?? 480) || 480) * 60_000;
      while (Date.now() < until) {
        const found = answers(board);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
      return "no new answers";
    }
    default: throw new BoardError(`no command "${command}"; see: board --help`);
  }
}

try {
  console.log(await run());
} catch (error) {
  if (!(error instanceof BoardError)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}
