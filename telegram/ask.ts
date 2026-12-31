/** What bb waits for, in the one shape the messages are made of. No I/O here. */

import type { TelegramTexts } from "../lang/index.ts";

export interface Option { value: string; label: string; description?: string }
export interface Question { id: string; prompt: string; multi: boolean; options: Option[]; freeText: boolean }
export interface Answer { selected: string[]; freeText?: string }

/** How an answer goes back: the provider's own request, or a form of a plugin. */
export type Reply = { via: "resolve" | "respond" | "message"; value: unknown };

export type Ask =
  | { type: "approval"; detail: string; note: string | null; yes: Reply | null; no: Reply }
  /** "message": from a board, which carries the answer itself. */
  | { type: "question"; via: "resolve" | "respond" | "message"; questions: Question[] }
  /** Keys, sign-ins and unknown forms: the user is told, the answer is given in bb. */
  | { type: "elsewhere"; title: string };

/** More than this does not fit a message, and a yes must cover exactly what is shown. */
export const DETAIL_MAX = 2500;

/** Stands for what is hidden, the same in every language. */
export const MASK = "[•••]";
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:sk|pk|rk|ghp|gho|ghs|github_pat|glpat|xox[abpr]|AIza|AKIA|jina|fc|eyJ)[-_A-Za-z0-9.]{16,}/g,
  /\b\d{8,10}:[A-Za-z0-9_-]{30,}/g,
  /(\bBearer\s+)[^\s"'`]{8,}/gi,
  /(:\/\/[^\s:/@]+:)[^\s@/]{3,}(?=@)/g,
  /((?:password|passwd|token|secret|api[_-]?key|пароль|ключ)["'`*]*\s*[:=]\s*["'`]*)(?!\$)[^\s"'`]{6,}/gi,
];

/** Keys stay on the machine; characters that hide or reorder text become visible. */
export function clean(text: string): string {
  const safe = SECRETS.reduce((t, re) => t.replace(re, (_m, label) => `${typeof label === "string" ? label : ""}${MASK}`), text);
  return safe.replace(/(\p{Extended_Pictographic}\ufe0f)|[\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\u202a-\u202e\u2060-\u2069\u2800]/gu, (_m, emoji) => emoji ?? "\u2370").trim();
}

/** Characters nobody sees, or that reorder what is seen. */
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\u2800]|(?![\t\n\r])\p{Cc}|(?! )\p{Zs}/u;
/** The sign that makes an emoji coloured is no hiding place. */
const EMOJI = /(\p{Extended_Pictographic})\ufe0f/gu;
/** A hidden part may be more than a key, `TOKEN=x;rm` for one: such a request gets no yes here. The same when it came masked, or holds characters that cannot be shown. */
const hides = (text: string): boolean => text.includes(MASK) || UNSEEN.test(text.replace(EMOJI, "$1")) || SECRETS.some((re) => text.search(re) >= 0);

type Json = Record<string, any>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** The rights a yes may give, built from what the message shows. Null: there is more to them than is known here. */
function rights(p: unknown): Json | null {
  if (!isRecord(p) || !only(p, ["network", "fileSystem"])) return null;
  const { network = null, fileSystem = null } = p;
  if (network !== null && !(isRecord(network) && only(network, ["enabled"]))) return null;
  if (fileSystem !== null && !(isRecord(fileSystem) && only(fileSystem, ["read", "write"]))) return null;
  const paths = (list: unknown): string[] | null => (list == null ? [] : Array.isArray(list) && list.every((x) => typeof x === "string" && x.trim()) ? list : null);
  const read = paths(fileSystem?.read), write = paths(fileSystem?.write);
  if (!read || !write) return null;
  if (network && network.enabled != null && typeof network.enabled !== "boolean") return null;
  return { network: network && { enabled: network.enabled ?? null }, fileSystem: fileSystem && { read, write } };
}

function permissionText(p: Json, t: TelegramTexts): string {
  const lines: string[] = [];
  if (p.network?.enabled) lines.push(t.network);
  for (const path of p.fileSystem?.read ?? []) lines.push(t.readPath(path));
  for (const path of p.fileSystem?.write ?? []) lines.push(t.writePath(path));
  return lines.join("\n");
}

/** What the item behind a request adds: the changed files, the path, the arguments of a tool. */
export function itemText(items: readonly Json[], t: TelegramTexts): string {
  const lines: string[] = [];
  for (const item of items) {
    if (Array.isArray(item.changes)) for (const c of item.changes) lines.push([t.fileChange(`${c.path}${c.movePath ? ` → ${c.movePath}` : ""}`, c.kind ?? "change"), c.diff].filter(Boolean).join("\n"));
    else if (item.type === "toolCall" && item.arguments !== undefined) lines.push(`${[item.server, item.tool].filter(Boolean).join(".")}: ${JSON.stringify(item.arguments, null, 1)}`);
    else if (typeof item.path === "string") lines.push(t.filePath(item.path));
  }
  return [...new Set(lines)].join("\n");
}

/** Fields that say nothing about what will happen, and those the message shows. Any other field means there is more than is shown. */
const PLAIN = ["id", "type", "status", "approvalStatus", "parentToolCallId", "presentation"];
const SHOWN: Record<string, string[]> = { toolCall: ["server", "tool", "arguments"], fileRead: ["path"], imageView: ["path"], fileChange: ["changes"] };
const only = (o: Json, fields: readonly string[]): boolean => Object.entries(o).every(([k, v]) => v === undefined || v === null || fields.includes(k));

/** Whether the message tells all of what one item will do. Anything not known here counts as untold. */
function told(item: Json): boolean {
  const shown = Object.hasOwn(SHOWN, item.type) ? SHOWN[item.type]! : null;
  if (!shown || !only(item, [...PLAIN, ...shown])) return false;
  if (item.type === "toolCall") return item.arguments !== undefined;
  if (item.type !== "fileChange") return typeof item.path === "string" && item.path !== "";
  // bb often names a changed file without its new content.
  return Array.isArray(item.changes) && item.changes.length > 0
    && item.changes.every((c: Json) => only(c, ["path", "kind", "diff"]) && (c.kind === "delete" || (typeof c.diff === "string" && c.diff !== "")));
}
const whole = (items: readonly Json[], type?: string): boolean => items.length > 0 && items.every((i) => told(i) && (!type || i.type === type));
/** What bb is known to send with each kind of request. `sessionGrant` is for a yes to the whole session, which is never given here. */
const SUBJECT: Record<string, string[]> = {
  command: ["command", "cwd", "actions", "sessionGrant"], file_change: ["writeScope", "sessionGrant"],
  permission_grant: ["toolName", "permissions"], plan: ["plan", "planFilePath"], tool_use: ["tool", "presentation"],
};

/** A permission request, with a yes only when the message shows the whole of it. */
function approval(payload: Json, items: readonly Json[], t: TelegramTexts): Ask {
  const { subject } = payload;
  const extra = itemText(items, t);
  let detail = "";
  let grant: unknown = null;
  let complete = true;
  switch (subject.kind) {
    case "command":
    {
      const run = items.filter((i) => i.type === "commandExecution"), folders = [...new Set([subject.cwd, ...run.map((i) => i.cwd)].filter(Boolean))];
      detail = [subject.command, ...folders.map((f) => t.folder(f)), extra].filter(Boolean).join("\n");
      // Some providers name only the tool here; what it is called with stands in the item.
      if (/^MCP Tool /i.test(subject.command)) complete = whole(items, "toolCall");
      // The item behind a command says when it was cut, that there is more to it, or that something else will run.
      // Without the item nobody knows whether the words above are the command or only the name of a tool.
      else complete = subject.command.trim() !== "" && items.length > 0 && folders.length < 2 && run.every((i) => i.command === subject.command) && items.every((i) => (i.type === "commandExecution" ? only(i, [...PLAIN, "command", "cwd", "description"]) : told(i)));
      break;
    }
    case "file_change":
      detail = [subject.writeScope && t.writePath(subject.writeScope), extra].filter(Boolean).join("\n");
      complete = whole(items, "fileChange");
      break;
    case "permission_grant":
      grant = rights(subject.permissions);
      detail = [subject.toolName, permissionText(subject.permissions, t)].filter(Boolean).join("\n");
      complete = grant !== null && permissionText(subject.permissions, t) !== "";
      break;
    case "plan":
      detail = subject.plan;
      complete = detail.trim() !== "";
      break;
    case "tool_use":
      detail = [subject.presentation?.title ?? subject.tool, subject.presentation?.detail, extra].filter(Boolean).join("\n");
      complete = whole(items);
      break;
    default:
      return { type: "elsewhere", title: t.permissionRequest };
  }
  if (!only(payload, ["kind", "reason", "subject", "availableDecisions"]) || !only(subject, ["kind", "itemId", ...SUBJECT[subject.kind]!])) complete = false;
  const shown = clean(detail);
  const fits = shown.length <= DETAIL_MAX;
  const hidden = hides(detail);
  const offered = payload.availableDecisions.includes("allow_once");
  return {
    type: "approval",
    detail: fits ? shown : `${shown.slice(0, DETAIL_MAX)}…`,
    note: !fits ? t.doesNotFit : !complete ? t.noDetails : hidden ? t.hidden : null,
    yes: fits && complete && !hidden && offered ? { via: "resolve", value: { decision: "allow_once", grantedPermissions: grant } } : null,
    no: { via: "resolve", value: { decision: "deny" } },
  };
}

function questions(raw: unknown): Question[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isRecord).map((q) => ({
    id: String(q.id),
    prompt: String(q.prompt),
    multi: q.multiSelect === true,
    freeText: q.allowFreeText !== false,
    options: (Array.isArray(q.options) ? q.options : []).map((o: Json) => ({ value: String(o.value), label: String(o.label), ...(o.description && o.description !== o.label ? { description: String(o.description) } : {}) })),
  }));
}

/** The permission form of bb's MCP gateway, when it asks a plain yes or no. */
function gateway(data: unknown, t: TelegramTexts): Ask | null {
  if (!isRecord(data) || typeof data.proposalId !== "string" || typeof data.digest !== "string" || data.audience !== null || !Array.isArray(data.rows)) return null;
  // A form that says more than is shown here, or nothing, stays in bb.
  if (!only(data, ["proposalId", "digest", "audience", "title", "rows", "warnings", "reason", "requestedBy", "approveLabel", "destructive", "cardAddress"]) || typeof data.title !== "string" || !data.title.trim() || data.rows.length === 0) return null;
  if (!data.rows.every((r: unknown) => isRecord(r) && only(r, ["label", "value", "detail", "mono"]) && [r.label, r.value].every((v) => typeof v === "string") && (r.detail == null || typeof r.detail === "string"))) return null;
  if (!(data.warnings ?? []).every((w: unknown) => typeof w === "string")) return null;
  const rows = data.rows.map((r: Json) => [`${r.label}: ${r.value}`, r.detail].filter(Boolean).join(". "));
  const text = [data.title, ...rows, ...(data.warnings ?? []), data.cardAddress, data.requestedBy].filter(Boolean).join("\n");
  const detail = clean(text);
  const hidden = hides(text);
  if (detail.length > DETAIL_MAX) return null;
  return {
    type: "approval", detail, note: hidden ? t.hidden : null,
    yes: hidden ? null : { via: "respond", value: { decision: "approve", proposalId: data.proposalId, digest: data.digest } },
    no: { via: "respond", value: { decision: "decline", proposalId: data.proposalId } },
  };
}

export function readAsk(interaction: { origin: Json; payload: Json }, items: readonly Json[] = [], t: TelegramTexts): Ask {
  const { origin, payload } = interaction;
  if (payload.kind === "approval") return approval(payload, items, t);
  if (payload.kind === "user_question") {
    const list = questions(payload.questions);
    if (list.length > 0) return { type: "question", via: "resolve", questions: list };
  }
  if (origin.kind === "plugin" && origin.pluginId === "ask-user-question") {
    const list = questions(isRecord(payload.data) ? payload.data.questions : null);
    if (list.length > 0) return { type: "question", via: "respond", questions: list };
  }
  if (origin.kind === "plugin" && origin.pluginId === "bb--mcp-gateway" && origin.rendererId === "approval") {
    const ask = gateway(payload.data, t);
    if (ask) return ask;
  }
  return { type: "elsewhere", title: clean(String(payload.title ?? t.needAnswer)) };
}

export function answerReply(via: "resolve" | "respond", answers: Record<string, Answer>): Reply {
  return { via, value: via === "resolve" ? { kind: "user_answer", answers } : { answers } };
}
