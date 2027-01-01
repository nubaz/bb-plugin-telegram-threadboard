/** The boards: one page per piece of work, which its agent keeps true line by line. */
import { ago, call, chatButton, el, growing, joined, empty, icon, openLink, say, tg, when, writer } from "./app.js";
import { voice } from "./voice.js";
import { attachments } from "./files.js";
import w from "./words.js";

const SECTION_IDS = ["need", "now", "done", "found", "next"];
/** So many lines of a section stand open to view at first. */
const SHOWN = 10;

// Markdown as far as agents use it. It is built from nodes, so text can never become a tag.

function inline(text) {
  const out = [];
  let from = 0;
  for (const m of text.matchAll(/\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g)) {
    out.push(text.slice(from, m.index));
    from = m.index + m[0].length;
    if (m[1] !== undefined) out.push(el("strong", {}, ...inline(m[1])));
    else if (m[2] !== undefined) out.push(el("code", { textContent: m[2] }));
    else if (/^https?:\/\//.test(m[4])) out.push(el("a", { href: m[4], textContent: m[3], onclick: (e) => { e.preventDefault(); openLink(m[4]); } }));
    else out.push(m[3]);
  }
  return [...out, text.slice(from)].filter((x) => x !== "");
}

/** Short cells stand as a table. Words that do not fit beside each other on a phone stand below each other: the first cell, then each other one after the name of its column. */
function table([names = [], ...rows]) {
  const wide = names.reduce((sum, name, i) => sum + Math.max(name.length, ...rows.map((r) => (r[i] ?? "").length)), 0);
  if (wide <= 40 || !rows.length) return el("div", { className: "table" }, el("table", {}, ...[names, ...rows].map((cells, i) => el("tr", {}, ...cells.map((c) => el(i ? "td" : "th", {}, ...inline(c)))))));
  return el("dl", { className: "rows" }, ...rows.map((cells) => el("div", {}, el("dt", {}, ...inline(cells[0])),
    ...cells.slice(1).flatMap((c, i) => (c ? [el("dd", {}, names[i + 1] && el("small", { textContent: names[i + 1].replace(/[*`]/g, "") }), ...inline(c))] : [])))));
}

export function markdown(text) {
  const out = [], rows = text.split("\n");
  const take = (test) => { const got = []; while (rows.length && test(rows[0])) got.push(rows.shift()); return got; };
  const item = /^\s*(?:[-*]|\d+[.)])\s+/;
  while (rows.length) {
    const row = rows[0];
    if (!row.trim()) rows.shift();
    else if (row.startsWith("```")) {
      rows.shift();
      out.push(el("pre", { textContent: take((r) => !r.startsWith("```")).join("\n") }));
      rows.shift();
    } else if (/^\s*\|/.test(row)) {
      out.push(table(take((r) => /^\s*\|/.test(r)).filter((r) => !/^[\s|:-]+$/.test(r)).map((r) => r.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replaceAll("\\|", "|")))));
    } else if (item.test(row)) {
      const list = el(/^\s*\d/.test(row) ? "ol" : "ul");
      if (list.tagName === "OL") list.start = parseInt(row, 10);
      for (const r of take((r) => r.trim() && (item.test(r) || /^\s/.test(r)))) {
        if (item.test(r)) list.append(el("li", {}, ...inline(r.replace(item, ""))));
        else list.lastChild.append(" ", ...inline(r.trim()));
      }
      out.push(list);
    } else if (/^#{1,6} /.test(row)) out.push(el("p", {}, el("strong", {}, ...inline(rows.shift().replace(/^#+ /, "")))));
    // The first row is taken in any case, so the loop always moves on.
    else out.push(el("p", {}, ...inline([rows.shift(), ...take((r) => r.trim() && !item.test(r) && !/^(```|\s*\||#{1,6} )/.test(r))].join("\n"))));
  }
  return out;
}

// What the user has written and not sent yet. It stays on the phone until they send all of it at once.

const key = (board) => `drafts:${board}`;
/** Where the phone refuses to store, the page remembers until it is closed. */
const unstored = new Map();
const read = (board) => { try { return JSON.parse(unstored.get(board) ?? localStorage.getItem(key(board)) ?? "{}"); } catch { return {}; } };
const words = (d) => [d?.option, d?.text?.trim()].filter(Boolean).join(". ");
function write(board, id, draft) {
  const all = read(board);
  if (draft && (draft.option || draft.text)) all[id] = draft;
  else delete all[id];
  const text = JSON.stringify(all);
  try { localStorage.setItem(key(board), text); unstored.delete(board); } catch { unstored.set(board, text); }
}

// The list of all boards

/** What the agent does and whether its prompt cache is alive, with the signs of the thread list in bb. */
const SIGNS = { active: "⚡️", warm: "🔥", expiring: "⏳", expired: "❄️", clean: "🌱" };
const sign = (board) => board.sign && el("i", { className: `sign ${board.sign}`, role: "img", ariaLabel: w.signs[board.sign], textContent: SIGNS[board.sign] });

/** All cards are equally high, as in a messenger: name and time, two rows of the line that says most, what waits. */
export function boardCard(board, open, reload) {
  const facts = [board.waits ? el("b", { textContent: w.questionsForYou(board.waits) }) : null, board.busy === null ? null : board.busy ? w.agentWorking : w.agentIdle].filter(Boolean);
  return el("div", { className: `card${board.waits || board.fresh ? " fresh" : ""}` },
    el("button", { type: "button", className: "open", onclick: () => open(board.id) },
      el("strong", {}, sign(board), board.title), el("time", { textContent: day(board.at) }),
      el("span", { className: "headline", textContent: board.headline || w.emptyBoard }),
      el("small", {}, ...facts.flatMap((f, i) => (i ? [" · ", f] : [f]))), board.fresh > 0 && el("i", { className: "count", ariaLabel: w.freshLabel(board.fresh), role: "img", textContent: board.fresh })),
    pinButton(board, reload));
}
/** The time today, else the day. */
const day = (ms) => w.day(ms);

/** A pinned work stands above the others. */
function pinButton(board, reload) {
  const b = el("button", { type: "button", className: "pin", ariaPressed: String(board.pinned), ariaLabel: board.pinned ? w.unpin : w.pin }, icon("M12 16v5M8.5 3.5h7l-1 6 3 3.5v3h-11v-3l3-3.5-1-6Z"));
  b.onclick = async () => {
    b.disabled = true;
    try {
      const next = await call("api/pin", { board: view?.id, pin: board.id, on: !board.pinned });
      tg?.HapticFeedback?.selectionChanged();
      reload(next);
    } catch { say(w.notReachedShort); }
    b.disabled = false;
  };
  return b;
}

/** Archived threads, folded below the boards. */
export function archiveList(list, reload) {
  return el("details", { className: "archive" }, el("summary", { textContent: w.archive(list.length) }), ...list.map((one) => {
    const b = el("button", { type: "button", textContent: w.restore, ariaLabel: w.restoreTitle(one.title) });
    b.onclick = async () => {
      b.disabled = true;
      try { reload(await call("api/restore", { thread: one.id })); say(w.restored); } catch { say(w.notReachedShort); b.disabled = false; }
    };
    return el("div", { className: "row" }, el("span", {}, one.title, el("small", { textContent: when(one.at) })), b);
  }));
}

// What was before, and the search over all boards

function versionList(versions) {
  if (!versions.length) return el("p", { className: "hint", textContent: w.nothingFound });
  return el("ol", { className: "versions" }, ...versions.map((v) => el("li", {},
    el("small", { textContent: `${ago(v.at)} · ${v.gone ? w.removedFrom(w.sections[v.section]) : w.sections[v.section]}` }), el("p", { textContent: v.text }),
    v.answer && el("p", { className: "outcome yes", textContent: w.youAnswered(v.answer) }),
    v.details && el("details", {}, el("summary", { textContent: w.showDetails }), ...markdown(v.details)))));
}

/** A button that fetches what a line said before, and hides it again. */
function versionsButton(board, item) {
  const box = el("div", { hidden: true });
  const b = el("button", { type: "button", className: "quiet", textContent: w.versions(item.past), ariaExpanded: "false" });
  b.onclick = async () => {
    if (box.hidden) {
      b.disabled = true;
      try { box.replaceChildren(versionList((await call("api/history", { board, line: item.id })).result)); box.hidden = false; } catch { say(w.notReachedShort); }
      b.disabled = false;
    } else box.hidden = true;
    b.ariaExpanded = String(!box.hidden);
    b.textContent = box.hidden ? w.versions(item.past) : w.hideVersions;
  };
  return [b, box];
}

/** Stays one node while the list below it is drawn again, so the words and the hits stay. */
export function searchBox(open, exists) {
  const hits = el("div", { className: "hits" });
  let timer, last = 0;
  const field = el("input", { type: "search", placeholder: w.search, ariaLabel: w.search, maxLength: 200, enterKeyHint: "search" });
  const look = async () => {
    const mine = ++last, words = field.value.trim();
    if (!words) return hits.replaceChildren();
    try {
      const { result } = await call("api/find", { words });
      if (mine !== last) return;
      hits.replaceChildren(...(result.length ? result.map((hit) => {
        const box = el("div");
        const node = el("details", { className: "line" }, el("summary", {}, el("span", {}, hit.text, hit.snippet && el("small", { textContent: hit.snippet }),
          el("small", { textContent: [hit.title, hit.gone ? w.removed : hit.now ? w.sections[hit.section] : w.earlier, ago(hit.at)].filter(Boolean).join(" · ") }))), box);
        node.ontoggle = async () => {
          if (!node.open || box.hasChildNodes()) return;
          try {
            const { result: versions } = await call("api/history", { board: hit.board, line: hit.id });
            box.replaceChildren(versionList(versions), exists(hit.board) ? el("button", { type: "button", textContent: w.openBoard, onclick: () => open(hit.board) }) : "");
          } catch { say(w.notReachedShort); node.open = false; }
        };
        return node;
      }) : [el("p", { className: "hint", textContent: w.nothingFound })]));
    } catch { if (mine === last) say(w.notReachedShort); }
  };
  field.oninput = () => { clearTimeout(timer); timer = setTimeout(look, 300); };
  return el("form", { className: "search", onsubmit: (e) => { e.preventDefault(); clearTimeout(timer); void look(); field.blur(); } }, field, hits);
}

export const countsLine = (c) => el("p", { className: "place counts", textContent: w.counts(c.open, c.since === null ? null : ago(c.since), c.week, c.before) });

// The page of one board

/** One line: the headline, and behind it the text of the agent and the answer of the user. */
function lineNode(board, item, isNew, changed, open, opened, speaking) {
  const asks = item.section === "need";
  const draft = () => read(board)[item.id];
  // Words once begun stay with the line as it was then, until the user says that they still hold.
  const set = (part) => {
    const old = draft() ?? {};
    write(board, item.id, { ...(words(old) ? old : { asked: item.updatedAt, about: item.text }), ...part });
    changed();
  };
  const begun = draft();
  const field = el("textarea", { placeholder: asks ? w.answerToAgent : w.commentToAgent, ariaLabel: asks ? w.yourAnswer : w.yourComment, maxLength: 4000, value: begun?.text ?? "", hidden: !(begun?.text || (asks && !item.options.length && !item.answer)) });
  field.oninput = () => { show(true); set({ text: field.value }); };
  const own = el("button", { type: "button", className: "quiet", textContent: w.writeHere, hidden: !field.hidden });
  const cancel = el("button", { type: "button", className: "quiet", textContent: w.cancel, hidden: !begun?.text });
  const chat = chatButton("api/write", { board, line: item.id, updatedAt: item.updatedAt });
  chat.hidden = Boolean(begun?.text);
  const show = (on) => { own.hidden = chat.hidden = on; field.hidden = cancel.hidden = !on; };
  own.onclick = () => { show(true); field.focus(); };
  const spoken = voice(board, (text) => {
    const old = draft();
    field.value = joined(old?.text ?? "", text);
    set({ text: field.value });
    // Spoken to the line as it stood here. Words begun since then to a newer one wait together with these until the user says that they hold.
    if (words(old) && old.asked > item.updatedAt) write(board, item.id, { ...draft(), asked: item.updatedAt, about: item.text });
    // The agent changed the line meanwhile: the new one shows the words.
    if (!field.isConnected) changed(item.id);
  }, () => { show(true); speaking({ id: item.id, finish: spoken.finish }); }, () => speaking(null));
  cancel.onclick = () => { spoken.drop(); field.value = ""; if (draft()) set({ text: "" }); show(false); };
  const options = item.options.map((o) => {
    const b = el("button", { type: "button", ariaPressed: String(begun?.option === o) }, el("span", { textContent: o }), icon("M5 12.5 10 17.5 19.5 7"));
    b.onclick = () => {
      const on = draft()?.option === o;
      options.forEach((x) => (x.ariaPressed = String(x === b && !on)));
      tg?.HapticFeedback?.selectionChanged();
      set({ option: on ? undefined : o });
    };
    return b;
  });
  const held = words(begun) && begun.asked !== item.updatedAt && el("div", { className: "held" },
    el("p", { textContent: w.lineChanged(words(begun)) }),
    el("div", { className: "row" }, el("button", { type: "button", textContent: w.clear, onclick: () => { write(board, item.id, null); changed(item.id); } }),
      el("button", { type: "button", textContent: w.keepAnswer, onclick: () => { const now = draft(); write(board, item.id, now ? { ...now,
        // An answer that is no longer on offer goes along as the user's own words.
        ...(now.option && !item.options.includes(now.option) ? { option: undefined, text: words(now) } : {}), asked: item.updatedAt, about: item.text } : null); changed(item.id); } })));
  const dot = isNew && el("i", { role: "img", ariaLabel: w.newMark });
  return el("details", { className: "line", open: open || Boolean(held) },
    el("summary", { onclick: () => { if (dot?.isConnected) { dot.remove(); opened(); } } }, el("span", { textContent: item.text }), item.section === "done" && el("time", { textContent: when(item.updatedAt) }), dot),
    item.by && el("p", { className: "hint", textContent: w.writtenBy(item.by) }), ...markdown(item.details), item.answer && el("p", { className: "outcome yes", textContent: w.youAnswered(item.answer) }), held,
    options.length > 0 && el("div", { className: "options" }, ...options),
    growing(`${board}/${item.id}`, field), el("div", { className: "row" }, chat, own, cancel, ...spoken.buttons), spoken.history, ...(item.past ? versionsButton(board, item) : []));
}

async function copy(link) {
  try { await navigator.clipboard.writeText(link); } catch {
    // Some versions of Telegram keep the clipboard shut; the old way works there.
    const field = el("textarea", { value: link, readOnly: true });
    field.style.cssText = "position:fixed;top:0;opacity:0";
    document.body.append(field);
    field.select();
    const done = document.execCommand("copy");
    field.remove();
    if (!done) return say(w.copyFailed);
  }
  say(w.linkCopied);
}

let view = null;
export const leave = () => { view = null; };

/** Draws the page. Open lines and what is written stay while the agent changes other lines. */
export function boardPage(info, board, back, reload) {
  if (view?.id !== info.id) view = { id: info.id, lines: new Map(), open: new Map(), body: el("div"), bar: el("div", { className: "send", hidden: true }) };
  const page = view;
  const redraw = (line) => {
    if (page !== view) return;
    // A recording may end long after its line was drawn: the page of today counts, not the one of then.
    if (page.redraw !== redraw) return page.redraw(line);
    if (line) page.lines.delete(line);
    page.shown = null;
    draw();
  };

  Object.assign(page, { redraw, drawBar });

  const unread = (i) => i.section !== "now" && i.updatedAt > Math.max(board.seen, i.readAt ?? 0);

  function drawBar() {
    if (page.drawBar !== drawBar) return page.drawBar();
    const drafts = read(info.id), ids = new Set(board.items.map((i) => i.id));
    const ready = board.items.filter((i) => words(drafts[i.id]) && drafts[i.id].asked === i.updatedAt);
    // Words to a line that is gone. Only a thread of bb can take them.
    const lost = info.busy === null ? [] : Object.entries(drafts).filter(([id, d]) => !ids.has(id) && words(d));
    // A recording to a line counts already: a press ends it and sends its words too.
    const count = ready.length + lost.length + (page.speaking && !words(drafts[page.speaking.id]) ? 1 : 0);
    page.bar.hidden = !count;
    const button = el("button", { type: "button", className: "primary", textContent: w.sendAnswers(count), disabled: Boolean(page.sending) });
    button.onclick = async () => {
      page.sending = button.disabled = true;
      if (page.speaking) {
        const heard = await page.speaking.finish();
        page.sending = false;
        drawBar();
        // Drawn anew with the words that have just come.
        if (heard) page.bar.querySelector("button")?.click();
        return;
      }
      try {
        const { result, ...next } = await call("api/send", { board: info.id, answers: ready.map((i) => ({ id: i.id, words: words(drafts[i.id]), updatedAt: i.updatedAt })),
          general: lost.map(([id, d]) => `${w.removedLine(d.about ?? id)}${words(d)}`).join("\n") });
        // Words typed while it was on its way stay.
        const now = read(info.id);
        for (const id of [...result.sent, ...lost.map(([id]) => id)]) if (JSON.stringify(now[id]) === JSON.stringify(drafts[id])) { write(info.id, id, null); page.lines.delete(id); }
        tg?.HapticFeedback?.notificationOccurred(result.changed.length ? "warning" : "success");
        say(result.changed.length ? w.someChanged : w.delivered);
        document.activeElement?.blur();
        page.shown = null;
        page.sending = false;
        reload(next);
      } catch {
        say(w.answersKept);
        page.sending = false;
        drawBar();
      }
    };
    page.bar.replaceChildren(button);
  }

  /** The name, or the field to change it. `page.name` holds the new words, so they outlive a redraw. */
  function heading() {
    if (page.name === undefined) return el("div", {}, el("h1", { textContent: info.title }), el("div", { className: "tools" },
      el("p", { className: "place" }, sign(info), [info.sign ? w.signs[info.sign] : info.busy === null ? null : info.busy ? w.agentWorkingTitle : w.agentIdleTitle, ago(info.updated)].filter(Boolean).join(" · ")),
      pinButton(info, reload), el("button", { type: "button", ariaLabel: w.rename, onclick: () => { page.name = info.title; redraw(); page.body.querySelector("input").focus(); } }, icon("M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4")),
      info.link && el("button", { type: "button", ariaLabel: w.copyLink, onclick: () => void copy(info.link) }, icon("M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"))));
    const field = el("input", { value: page.name, maxLength: 200, ariaLabel: w.newTitle, enterKeyHint: "done", oninput: () => { page.name = field.value; } });
    const close = () => { page.name = undefined; field.blur(); redraw(); };
    const save = el("button", { className: "primary", textContent: w.save });
    const form = el("form", {}, field, el("div", { className: "row" }, el("button", { type: "button", textContent: w.cancel, onclick: close }), save));
    form.onsubmit = async (e) => {
      e.preventDefault();
      const title = field.value.trim();
      if (!title || title === info.title) return close();
      save.disabled = true;
      try {
        const next = await call("api/rename", { board: info.id, title });
        close();
        reload(next);
      } catch { say(w.titleKept); save.disabled = false; }
    };
    return form;
  }

  function archiving() {
    if (!page.archive) return el("button", { type: "button", className: "quiet", textContent: w.archiveButton, onclick: () => { page.archive = true; redraw(); page.body.lastChild.scrollIntoView({ block: "center" }); } });
    const yes = el("button", { type: "button", className: "no", textContent: w.archiveDo });
    yes.onclick = async () => {
      yes.disabled = true;
      try {
        const next = await call("api/archive", { board: info.id });
        back();
        reload(next);
        say(w.archived);
      } catch { say(w.notReachedShort); yes.disabled = false; }
    };
    return el("div", { className: "held" }, el("p", { textContent: w.archiveAsk([w.archiveQuestion, info.busy && w.archiveBusy, board.ownFiles && w.archiveFiles, board.ownFiles === null && w.archiveFilesUnknown, w.archiveBack]) }),
      el("div", { className: "row" }, el("button", { type: "button", textContent: w.keep, onclick: () => { page.archive = false; redraw(); } }), yes));
  }

  /** Words that belong to no line; they go at once and leave the collected answers alone. */
  function composer() {
    const place = `message:${info.id}`;
    const save = () => { try { field.value ? localStorage.setItem(place, field.value) : localStorage.removeItem(place); } catch {} };
    const field = el("textarea", { placeholder: w.newMessagePlaceholder, ariaLabel: w.newMessage, maxLength: 10000, oninput: save });
    try { field.value = localStorage.getItem(place) ?? ""; } catch {}
    const open = el("button", { type: "button", textContent: w.newMessage, onclick: () => { box.show(true); field.focus(); } });
    const spoken = voice(info.id, (text) => { field.value = joined(field.value, text); save(); }, () => box.show(true));
    // Work outside bb has no thread that could take files.
    const files = info.busy === null ? null : attachments(info.id, () => box.show(true));
    let last = {};
    const send = async () => {
      const text = field.value.trim();
      const names = files ? await files.ids() : [];
      if (!names) return;
      if (!text && !names.length) return field.focus();
      // The same key for the same message: a second press after a lost reply does not send it twice.
      const what = JSON.stringify([text, names]);
      if (last.what !== what) last = { what, key: crypto.randomUUID() };
      field.disabled = true;
      try {
        const { result: _, ...next } = await call("api/send", { board: info.id, answers: [], general: text, key: last.key, ...(names.length ? { files: names } : {}) });
        last = {};
        field.value = "";
        save();
        files?.clear();
        box.show(false);
        tg?.HapticFeedback?.notificationOccurred("success");
        say(w.delivered);
        reload(next);
      } catch { files?.again(); say(w.textKept); }
      field.disabled = false;
    };
    const box = writer({ field: growing(place, field), spoken, before: [open], files, clear: () => { field.value = ""; save(); files?.clear(); }, send });
    box.show(Boolean(field.value));
    return box.node;
  }

  /** One press for all sections. */
  function foldAll() {
    const ids = SECTION_IDS.filter((id) => board.items.some((i) => i.section === id)), any = ids.some((id) => page.open.get(id));
    return ids.length > 0 && el("button", { type: "button", className: "quiet fold", textContent: any ? w.foldAll : w.unfoldAll, onclick: () => { ids.forEach((id) => page.open.set(id, !any)); redraw(); if (any) scrollTo(0, 0); } });
  }

  function draw() {
    // The bar changes with every letter, so it is drawn apart from the lines.
    const mark = JSON.stringify([info, board, ago(info.updated), document.documentElement.lang]);
    const typing = page.body.contains(document.activeElement) && document.activeElement.matches("textarea, input");
    // A field that is moved loses the keyboard: the news wait until the user has written.
    if (page.shown === mark || (typing && page.shown)) return drawBar();
    page.shown = mark;
    const line = (item) => {
      const isNew = unread(item), markOf = (n) => JSON.stringify([{ ...item, readAt: 0 }, n, item.section === "done" && when(item.updatedAt)]), mark = markOf(isNew), old = page.lines.get(item.id);
      if (old?.mark === mark) return old.node;
      const node = lineNode(info.id, item, isNew, (id) => (id ? redraw(id) : drawBar()), old?.node.open ?? (item.section === "need" && !item.answer), async () => {
        // The line stays as it stands under the user's finger; only its dot and the counts go.
        page.lines.get(item.id).mark = markOf(false);
        try { reload(await call("api/seen", { board: info.id, line: item.id, at: item.updatedAt })); } catch {}
      }, (one) => { page.speaking = one; drawBar(); });
      page.lines.set(item.id, { mark, node });
      return node;
    };
    const section = (id) => {
      const title = w.sections[id];
      const items = board.items.filter((i) => i.section === id);
      if (!items.length) return null;
      // The newest line stands first, and reading moves nothing. An answered question goes below the open ones; what runs keeps its places.
      if (id !== "now") items.sort((a, b) => (id === "need" ? Boolean(a.answer) - Boolean(b.answer) : 0) || b.updatedAt - a.updatedAt);
      const rest = page.more?.has(id) ? 0 : Math.max(0, items.length - SHOWN);
      const count = id === "need" ? items.filter((i) => !i.answer).length : items.length, news = items.filter(unread).length;
      // All are folded at first: the numbers beside the names say where to look.
      const folded = !page.open.get(id);
      const head = el("button", { type: "button", ariaExpanded: String(!folded), onclick: () => { page.open.set(id, folded); redraw(); } },
        icon("m9 5 7 7-7 7"), el("span", { textContent: count ? w.sectionCount(title, count) : title }), news > 0 && el("small", { textContent: w.freshCount(news) }));
      return el("section", {}, el("h2", {}, head), ...(folded ? [] : items.slice(0, items.length - rest).map(line)),
        !folded && rest > 0 && el("button", { type: "button", className: "quiet", textContent: w.showMore(rest), onclick: () => { (page.more ??= new Set()).add(id); redraw(); } }));
    };
    const gone = Object.entries(read(info.id)).filter(([id, d]) => !board.items.some((i) => i.id === id) && words(d));
    const fresh = board.items.filter(unread).length;
    page.body.replaceChildren(...[
      !tg?.BackButton && el("button", { type: "button", className: "quiet", textContent: w.allWork, onclick: back }),
      heading(),
      ...gone.map(([id, d]) => el("div", { className: "held" }, el("p", { textContent: w.lineRemoved(d.about ?? id, words(d)) }), el("button", { type: "button", textContent: w.clear, onclick: () => { write(info.id, id, null); redraw(); } }))),
      (page.composeLang === document.documentElement.lang ? page.compose : (page.composeLang = document.documentElement.lang, page.compose = composer())), foldAll(),
      ...SECTION_IDS.map(section), !board.items.length && empty(w.emptyBoardPage),
      fresh > 0 && el("button", { type: "button", className: "read", textContent: w.markRead(fresh), onclick: async () => {
        try { reload(await call("api/seen", { board: info.id, at: Math.max(...board.items.map((i) => i.updatedAt)) })); } catch { say(w.notReachedRead); }
      } }),
      SECTION_IDS.some((id) => page.open.get(id)) && foldAll(),
      info.busy !== null && archiving(),
    ].filter(Boolean));
    drawBar();
  }
  draw();
  return [page.body, page.bar];
}
