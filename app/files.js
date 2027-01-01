/** Files that go with a message: chosen, pasted or dropped. Each is brought to bb at once, and the message then only names it. */
import { el, icon, say, tg } from "./app.js";
import w from "./words.js";

const MOST_BYTES = 35 * 1024 * 1024, MOST_FILES = 10;

/** `thread` is its id, or a function when it can change. `begin` is called when a file comes in, `after` when the list changes. */
export function attachments(thread, begin) {
  let list = [];
  const shown = el("ul", { className: "files", hidden: true });
  const pick = el("input", { type: "file", multiple: true, hidden: true, onchange: () => { add([...pick.files]); pick.value = ""; } });
  const button = el("button", { type: "button", className: "mic", ariaLabel: w.attach, onclick: () => pick.click() }, icon("m20 11.5-8.2 8.2a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8"));

  async function bring(one) {
    const res = await fetch(`api/attach?thread=${encodeURIComponent(typeof thread === "function" ? thread() : thread)}&id=${one.id}&name=${encodeURIComponent(one.name)}`, { method: "POST", headers: { "content-type": one.file.type || "application/octet-stream", "x-init-data": tg?.initData ?? "" }, body: one.file });
    if (!res.ok) throw new Error();
  }
  /** `there` becomes true when bb has it. */
  function start(one) {
    one.node.className = "going";
    const mine = one.there = bring(one).then(() => { if (one.there === mine) one.node.className = ""; return true; }, () => {
      // Begun anew meanwhile: only the last try counts.
      if (list.includes(one) && one.there === mine) { remove(one); say(w.fileFailed(one.name)); }
      return false;
    });
  }
  function remove(one) {
    list = list.filter((x) => x !== one);
    if (one.url) URL.revokeObjectURL(one.url);
    one.node.remove();
    shown.hidden = !list.length;
  }
  function add(files) {
    if (!files.length) return;
    begin();
    for (const file of files) {
      if (list.length >= MOST_FILES) { say(w.tooManyFiles(MOST_FILES)); break; }
      if (file.size > MOST_BYTES) { say(w.fileTooBig(file.name)); continue; }
      const one = { id: crypto.randomUUID(), file, name: file.name || "file", url: /^image\/(png|jpeg|gif|webp)$/.test(file.type) ? URL.createObjectURL(file) : null };
      one.node = el("li", {}, one.url && el("img", { src: one.url, alt: "" }), el("span", { textContent: one.name }),
        el("button", { type: "button", ariaLabel: w.removeFile(one.name), onclick: () => remove(one) }, icon("M6 6l12 12M18 6 6 18")));
      start(one);
      list.push(one);
      shown.append(one.node);
    }
    shown.hidden = !list.length;
  }
  return {
    button, node: el("div", {}, pick, shown),
    /** Takes the files out of a paste or a drop; words are left to the field. */
    watch(form) {
      form.addEventListener("paste", (e) => {
        const files = [...(e.clipboardData?.files ?? [])];
        // A copied piece of a table or a document carries its picture along; there the words are meant.
        if (!files.length || e.clipboardData.getData("text/plain")) return;
        e.preventDefault();
        add(files);
      });
      form.addEventListener("dragover", (e) => { if (e.dataTransfer?.types.includes("Files")) e.preventDefault(); });
      form.addEventListener("drop", (e) => { if (e.dataTransfer?.files.length) { e.preventDefault(); add([...e.dataTransfer.files]); } });
    },
    /** Waits for what is still on its way. Null: one did not arrive, and the user has been told. */
    ids: async () => { const sent = [...list], there = await Promise.all(sent.map((one) => one.there)); return there.includes(false) ? null : sent.map((one) => one.id); },
    /** The message did not get there; perhaps bb began anew and has forgotten the files. Their names stay, so nothing is sent twice. */
    again: () => list.forEach(start),
    clear: () => list.slice().forEach(remove),
  };
}
