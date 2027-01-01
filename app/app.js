import { archiveList, boardCard, boardPage, countsLine, leave, markdown, searchBox } from "./board.js";
import { newThread } from "./newthread.js";
import { closeSheet, sheetOpen } from "./sheet.js";
import { swipeBack } from "./swipe.js";
import { voice } from "./voice.js";
import w from "./words.js";

export const tg = window.Telegram?.WebApp;
const view = document.querySelector("#view"), tabs = document.querySelector("#tabs"), notice = document.querySelector("#notice");

export const icon = (d) => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("aria-hidden", "true");
  svg.append(Object.assign(document.createElementNS(svg.namespaceURI, "path")));
  svg.firstChild.setAttribute("d", d);
  return svg;
};
/** Text always goes in as text: it comes from agents. */
export const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
};

/** A new part of the app is one more entry here. */
const sections = [
  { id: "boards", title: () => w.tabs.boards, key: (b) => (b.at ? when(b.at) : b.counts?.since ? ago(b.counts.since) : ""), icon: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01", list: () => [{ id: "new" }, ...(state.boards?.length || state.archived?.length ? [...(state.counts ? [{ id: "counts", counts: state.counts }] : []), { id: "search" }] : [{ id: "none" }]), ...(state.boards ?? []), ...(state.archived?.length ? [{ id: "archive", archived: state.archived }] : [])],
    item: (b) => (b.id === "new" ? newThread((id, next) => { state = next; openBoard(id); }) : b.id === "none" ? empty(w.emptyBoards) : b.id === "search" ? searchBox(openBoard, (id) => state.boards.some((x) => x.id === id)) : b.counts ? countsLine(b.counts) : b.archived ? archiveList(b.archived, (next) => { state = next; render(); }) : boardCard(b, openBoard, (next) => { state = next; render(); })),
    empty: () => w.emptyBoards },
  { id: "waiting", title: () => w.tabs.waiting, icon: "M21 12a8.5 8.5 0 0 1-12.3 7.6L4 21l1.4-4.7A8.5 8.5 0 1 1 21 12Z", list: () => state.waiting, item: waitingItem,
    empty: () => w.emptyWaiting },
  { id: "answered", title: () => w.tabs.answered, icon: "M5 12.5 10 17.5 19.5 7", list: () => state.answered, item: answeredItem,
    empty: () => w.emptyAnswered },
  { id: "limits", title: () => w.tabs.limits, icon: "M4 17a8 8 0 1 1 16 0M12 17l4-5", loading: () => !limits, list: () => limits.list ?? [], item: limitItem,
    key: (s) => s.windows.map((x) => x.resets && w.resets(x.resets)).join(), empty: () => (limits.list ? w.emptyLimits : w.failedLimits) },
];
/** The last numbers of the subscriptions; only the page Limits asks for them. */
let limits = null;
// A message of the bot opens its board at once.
const wanted = new URLSearchParams(location.search).get("board");
let state = null, current = wanted ? sections[0] : null, opened = wanted, busy = false, noticeTimer;

export function say(text) {
  notice.textContent = text;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.hidden = true), 3500);
}

export async function call(path, body) {
  const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-init-data": tg?.initData ?? "" }, body: JSON.stringify(body ?? {}) });
  if (res.status === 401) throw Object.assign(new Error(), { denied: true });
  if (!res.ok) throw new Error();
  return res.json();
}

/** Returns the code of what came of it; nothing when it did not get there. */
async function answer(item, body) {
  if (busy) return;
  busy = true;
  let answered;
  document.querySelectorAll("main button").forEach((b) => (b.disabled = true));
  try {
    const { result, ...next } = await call("api/answer", { id: item.id, step: item.step, board: opened, ...body });
    answered = result;
    const good = !result?.text || result.code === "delivered" || result.code === "noted" || result.code === "textSent";
    tg?.HapticFeedback?.notificationOccurred(good ? "success" : "warning");
    if (result?.text) say(result.text);
    state = next;
  } catch {
    say(w.notReached);
  }
  busy = false;
  document.querySelectorAll("main button").forEach((b) => (b.disabled = false));
  render();
  return answered;
}

export const when = (ms) => w.time(ms);
export const ago = (ms) => w.ago(ms);
export const openLink = (url) => (tg?.openLink ? tg.openLink(url) : window.open(url));
const header = (item, ms) => [el("h2", { textContent: item.head.title }), el("p", { className: "place" }, `${[item.section ? w.sections[item.section] : item.head.place, item.head.asker && w.asks(item.head.asker.title)].filter(Boolean).join(", ")}, `, el("time", { textContent: when(ms) }))];

/** Fields the user made tall; the page is drawn anew while they stay so. */
const tall = new Set();
/** A text field with a small button in its corner: small at first, half the screen after a press. */
export function growing(key, field) {
  const b = el("button", { type: "button", className: "grow" }, icon("M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7"));
  const look = () => { const on = tall.has(key); field.classList.toggle("tall", on); b.ariaPressed = String(on); b.ariaLabel = on ? w.foldField : w.growField; };
  b.onclick = () => { tall.has(key) ? tall.delete(key) : tall.add(key); look(); field.focus(); field.scrollIntoView({ block: "nearest" }); };
  look();
  return el("div", { className: "field" }, field, b);
}
/** New words go behind those already there. */
export const joined = (old, text) => [old.trim(), text].filter(Boolean).join(" ");

/** The user writes in the chat instead: the bot asks for the words there and this page closes. */
export function chatButton(path, body) {
  const b = el("button", { type: "button", textContent: w.chat });
  b.onclick = async () => {
    b.disabled = true;
    try {
      const { result } = await call(path, body);
      if (result) return tg?.close?.();
      say(w.changedLook);
    } catch { say(w.notReached); }
    b.disabled = false;
  };
  return b;
}

/** A field with one row of buttons below it. Before the user writes, the row holds `before`; then it holds cancel and send. The history and the microphone keep their places. */
export function writer({ field, hint, more, spoken, before, files, clear, send }) {
  const go = el("button", { className: "primary", textContent: w.send });
  const cancel = el("button", { type: "button", textContent: w.cancel, onclick: () => { spoken.drop(); clear(); show(false); } });
  const upper = el("div", { hidden: true }, field, hint && el("p", { className: "hint", textContent: hint }), more, files?.node);
  const row = el("div", { className: "row" }, ...before, cancel, go, ...spoken.buttons);
  const node = el("form", { className: "write" }, upper, row, spoken.history);
  const show = (on) => { upper.hidden = cancel.hidden = go.hidden = !on; before.forEach((b) => (b.hidden = on));
    // Beside cancel and send there is no room for it on a phone, so then it stands in the corner of the field.
    if (files && files.button.parentNode !== (on ? field : row)) on ? field.append(files.button) : go.after(files.button); };
  show(false);
  files?.watch(node);
  node.onsubmit = async (e) => {
    e.preventDefault();
    if (go.disabled) return;
    go.disabled = true;
    // Sent while the recording still runs: it ends, and its words go along.
    const heard = await spoken.finish();
    if (heard !== false) await send(heard);
    go.disabled = false;
  };
  return { node, show, go };
}

/** Own words, folded until asked for. */
function ownWords(item, hint) {
  const field = el("textarea", { placeholder: w.placeholderAgent, ariaLabel: w.ownAnswer, maxLength: 4000 });
  const open = el("button", { className: "quiet", type: "button", textContent: w.writeHere });
  // Words that would allow something wait for a second press of a button that says so. Other words begin anew.
  let seen = null;
  const ask = (words, seal) => { seen = words === null ? null : { words, seal }; box.go.textContent = words === null ? w.send : w.yesWithWords; };
  field.oninput = () => ask(null);
  const spoken = voice(item.thread, (text) => { ask(null); field.value = joined(field.value, text); if (!field.isConnected) say(w.voiceChanged); }, () => box.show(true));
  const box = writer({ field: growing(item.id, field), hint, spoken, before: [chatButton("api/chat", { id: item.id, step: item.step }), open],
    clear: () => { field.value = ""; ask(null); },
    send: async (heard) => {
      if (!field.isConnected) return;
      // A word heard wrongly must not allow anything: the user reads it first.
      if (heard && item.type === "approval") return say(w.checkWords);
      const words = field.value;
      if (!words.trim()) return field.focus();
      const result = await answer(item, { words, twice: item.asksTwice === true, ...(seen?.words === words ? { seal: seen.seal } : {}) });
      ask(result?.code === "confirm" && field.value === words ? words : null, result?.seal);
    } });
  open.onclick = () => { box.show(true); field.focus(); };
  return [box.node];
}

/** What is needed to decide, below the question. */
const why = (text) => (text ? [el("p", { className: "why", textContent: text })] : []);
const formatted = (text) => (text ? [el("div", { className: "text" }, ...markdown(text))] : []);

function waitingItem(item) {
  const box = el("article", {}, ...header(item, item.created));
  const button = (textContent, className, action) => el("button", { type: "button", textContent, className, onclick: () => answer(item, { action }) });
  const elsewhere = () => item.head.link && el("button", { type: "button", textContent: w.openInBb, onclick: () => openLink(item.head.link) });
  if (item.type === "elsewhere") box.append(el("p", { className: "ask", textContent: item.summary }), el("p", { className: "note", textContent: w.answerOnlyInBb }), el("div", { className: "row" }, elsewhere()));
  if (item.type === "approval") {
    box.append(el("p", { className: "ask", textContent: item.summary ?? w.asksPermission }), ...why(item.details),
      el("details", { open: true }, el("summary", { textContent: w.whatRuns }), el("pre", { textContent: item.detail })),
      ...(item.note ? [el("p", { className: "note", textContent: item.note })] : []),
      el("div", { className: "row" }, button(w.no, "no", "no"), item.canAllow ? button(w.yes, "primary", "yes") : elsewhere()),
      ...ownWords(item, item.canAllow ? item.asksTwice ? w.hintAllowAsk : w.hintAllow : w.hintNoAllow));
  }
  if (item.type === "question") {
    const q = item.question;
    const options = q.options.map((o, i) => {
      const b = el("button", { type: "button", onclick: () => answer(item, { action: String(i) }) }, el("span", { textContent: o.label.replace(/\s*\(recommended\)$/i, w.recommended) }), o.description && el("small", { textContent: o.description }), q.multi && icon("M5 12.5 10 17.5 19.5 7"));
      if (q.multi) b.ariaPressed = String(item.chosen.includes(i));
      return b;
    });
    box.append(el("p", { className: "ask", textContent: q.prompt }), ...formatted(q.details), ...(item.steps > 1 ? [el("p", { className: "note", textContent: w.questionOf(item.step + 1, item.steps) })] : []), el("div", { className: "options" }, ...options),
      ...(q.multi && options.length ? [el("div", { className: "row" }, button(w.done, "primary", "done"))] : []), ...(q.freeText ? ownWords(item) : []));
  }
  return box;
}

/** What the opened questions said. An answered question changes no more, so it is asked for once. */
const wholes = new Map();
function wholeQuestion({ questions, details, detail, note }) {
  if (!questions) return [...why(details), el("p", { className: "note", textContent: w.whatRan }), el("pre", { textContent: detail }), ...(note ? [el("p", { className: "note", textContent: note })] : [])];
  return questions.flatMap((q) => [...(questions.length > 1 ? [el("p", { className: "ask", textContent: q.title })] : []), ...formatted(q.details),
    ...(q.options.length ? [el("p", { className: "note", textContent: w.choices }), el("ul", { className: "choices" }, ...q.options.map((o) => el("li", {}, o.label.replace(/\s*\(recommended\)$/i, w.recommended), o.description && el("small", { textContent: o.description }))))] : [])]);
}
function askedFold(item) {
  const body = el("div", {});
  const box = el("details", { className: "asked" }, el("summary", { className: "ask" }, el("span", { textContent: item.asked }), icon("M9 6l6 6-6 6")), body);
  box.ontoggle = async () => {
    if (!box.open || body.childElementCount) return;
    try {
      if (!wholes.has(item.id)) {
        body.textContent = w.loading;
        const { whole } = await call("api/state", { whole: item.id });
        if (!whole) throw new Error();
        wholes.set(item.id, whole);
      }
      body.replaceChildren(...wholeQuestion(wholes.get(item.id)));
    } catch { body.textContent = ""; box.open = false; say(w.notReached); }
  };
  return box;
}

function answeredItem(item) {
  const kind = item.outcome.startsWith("⛔") ? "no" : item.outcome.startsWith("⌛") ? "none" : "yes";
  return el("article", {}, ...header(item, item.answered), item.more ? askedFold(item) : el("p", { className: "ask", textContent: item.asked }), el("p", { className: `outcome ${kind}`, textContent: item.outcome.replace(/^[✅⛔⌛]\s*/u, "") }));
}

function limitItem(s) {
  const name = (x) => [x.model, x.kind ? w.windows[x.kind] : x.label === x.model ? "" : x.label].filter(Boolean).join(" · ");
  return el("article", { className: "limit" }, el("h2", { textContent: s.name }, s.plan && el("small", { textContent: ` ${s.plan}` })),
    s.state !== "ok" ? el("p", { className: "note", textContent: w.limitState[s.state] }) : !s.windows.length && el("p", { className: "note", textContent: w.noWindows }),
    ...s.windows.map((x) => {
      // 100 is said only when nothing is left.
      const used = x.used >= 100 ? 100 : Math.min(99, Math.round(x.used)), fill = el("i");
      fill.style.width = `${used}%`;
      return el("div", { className: `window${used >= 90 ? " low" : ""}` }, el("p", {}, el("span", { textContent: name(x) }), el("b", { textContent: w.used(used) })),
        el("div", { className: "meter", ariaHidden: "true" }, fill), x.resets && el("time", { textContent: w.resets(x.resets) }));
    }));
}

export const empty = ([title, text]) => el("div", { className: "empty" }, el("strong", { textContent: title }), el("span", { textContent: text }));

const go = (section) => { [current, opened] = [section, null]; leave(); scrollTo(0, 0); tg?.HapticFeedback?.selectionChanged(); render(); if (section.id === "limits") void load(); };
function openBoard(id) {
  closeSheet();
  opened = id;
  scrollTo(0, 0);
  tg?.HapticFeedback?.selectionChanged();
  render();
  void load();
}
const closeBoard = () => go(sections[0]);
/** The button Back of Telegram: for an open board and for a sheet above the page. */
export const backButton = () => tg?.BackButton?.[opened || sheetOpen() ? "show" : "hide"]();
tg?.BackButton?.onClick(() => { if (!closeSheet()) closeBoard(); });
swipeBack(view, () => opened !== null, closeBoard);

/** Only what changed is drawn again, so a half-written answer stays. */
let shown = new Map(), shownSection = null;
function put(nodes) {
  const stay = new Set(nodes);
  for (const old of [...view.children]) if (!stay.has(old)) old.remove();
  // What stands in its place is not touched: a field that is moved loses the keyboard.
  nodes.forEach((n, i) => { if (view.children[i] !== n) view.insertBefore(n, view.children[i] ?? null); });
}
const skeleton = () => Array.from({ length: 6 }, () => el("div", { className: "skeleton" }));
function render() {
  // First what waits for the user; without that, the work.
  current ??= state.waiting.length ? sections[1] : sections[0];
  tabs.setAttribute("aria-label", w.sectionsLabel);
  document.title = w.title;
  tabs.replaceChildren(...sections.map((s) => {
    const n = s.id === "waiting" ? state.waiting.length : 0;
    const title = s.title();
    const b = el("button", { type: "button", onclick: () => go(s) }, icon(s.icon), el("span", { textContent: n ? `${title} ${n}` : title }));
    if (s === current) b.setAttribute("aria-current", "page");
    return b;
  }));
  const info = opened && state.boards?.find((b) => b.id === opened);
  if (opened && state.boards && !info) { opened = null; leave(); say(w.boardGone); }
  backButton();
  if (opened) {
    [shown, shownSection] = [new Map(), null];
    return put(info && state.board?.id === opened ? boardPage(info, state.board, closeBoard, (next) => { state = next; render(); }) : skeleton());
  }
  if (current.loading?.()) {
    [shown, shownSection] = [new Map(), null];
    return put(skeleton());
  }
  const items = current.list(), next = new Map();
  for (const item of items) {
    const key = JSON.stringify(item) + (current.key?.(item) ?? "") + document.documentElement.lang, old = shownSection === current && shown.get(item.id);
    next.set(item.id, old && old.key === key ? old : { key, node: current.item(item) });
  }
  const heading = shownSection === current && view.firstChild?.matches("h1") ? view.firstChild : el("h1", { textContent: w.headings[current.id] });
  put(items.length ? [heading, ...[...next.values()].map((x) => x.node)] : [empty(current.empty())]);
  [shown, shownSection] = [next, current];
}

function stopped(title, text) {
  tabs.replaceChildren();
  view.replaceChildren(empty([title, text]));
}

/** Asks for the news. An answer to an older question than the last one is thrown away. */
let asked = 0, heard = 0;
/** The page renews itself; this line says so, and says when it cannot. */
const live = document.querySelector("#live"), [news, utc] = live.children;
/** Agents write their times in UTC; the clock saves the user the sum. */
const tick = () => { const now = new Date().toISOString().slice(11, 16); if (!utc.textContent.includes(now)) utc.textContent = `${now} UTC`; };
tick();
setInterval(tick, 1000);
function showLive() {
  if (!heard) return;
  const cut = Date.now() - heard > 12_000;
  live.hidden = false;
  live.className = cut ? "cut" : "";
  const text = cut ? w.liveCut(new Date(heard).toLocaleTimeString(w.locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })) : w.live;
  if (news.textContent !== text) news.textContent = text;
}
async function load() {
  const mine = ++asked;
  try {
    const next = await call("api/state", { board: opened, limits: current?.id === "limits" });
    if (next.limits) limits = next.limits;
    heard = Date.now();
    if (next.language) document.documentElement.lang = next.language;
    if (!busy && mine === asked) { state = next; render(); }
  } catch (error) {
    if (error.denied) { live.hidden = true; heard = 0; stopped(w.noAccess, w.noAccessBody); return false; }
    if (!state) stopped(w.noLink, w.noLinkBody);
  }
  showLive();
  return true;
}
// Back from another app: at once, not at the next look.
document.addEventListener("visibilitychange", () => { if (!document.hidden && state && !busy) void load(); });
async function refresh() {
  if (!document.hidden && !busy && !(await load())) return;
  setTimeout(refresh, 3000);
}

tg?.ready();
tg?.expand();
tg?.setHeaderColor?.("#0d0e10");
tg?.setBackgroundColor?.("#0d0e10");
tg?.setBottomBarColor?.("#0d0e10");
if (!tg?.initData) stopped(w.openTelegram, w.openTelegramBody);
else {
  view.append(...skeleton());
  refresh();
}
