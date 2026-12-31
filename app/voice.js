/** The microphone and the history of what the user has said to a thread. */
import { call, el, icon, say, tg, when } from "./app.js";
import w from "./words.js";

// A recording stays on the phone until the server has it: without a connection it would be lost otherwise.

const memory = new Map();
const base = new Promise((resolve) => {
  try {
    const ask = indexedDB.open("recordings", 1);
    ask.onupgradeneeded = () => ask.result.createObjectStore("unsent", { keyPath: "id" });
    ask.onsuccess = () => resolve(ask.result);
    ask.onerror = () => resolve(null);
  } catch { resolve(null); }
});
/** Runs one step on the phone's store; without a store the page remembers by itself until it is closed. */
async function store(mode, work, instead) {
  const db = await base;
  if (!db) return instead();
  try {
    return await new Promise((resolve, reject) => {
      const ask = work(db.transaction("unsent", mode).objectStore("unsent"));
      ask.onsuccess = () => resolve(ask.result);
      ask.onerror = () => reject(ask.error);
    });
  } catch { return instead(); }
}
const keep = (one) => { memory.set(one.id, one); return store("readwrite", (s) => s.put(one), () => {}); };
const drop = (id) => { memory.delete(id); return store("readwrite", (s) => s.delete(id), () => {}); };
const unsent = async (thread) => {
  const kept = await store("readonly", (s) => s.getAll(), () => []);
  return [...new Map([...memory.values(), ...kept].map((one) => [one.id, one])).values()].filter((one) => one.thread === thread).sort((a, b) => b.at - a.at);
};

/** Sends a recording; from then on the server has it, understood or not. */
async function send(one) {
  const res = await fetch(`api/hear?thread=${encodeURIComponent(one.thread)}`, { method: "POST", headers: { "content-type": one.sound.type, "x-init-data": tg?.initData ?? "" }, body: one.sound });
  if (!res.ok) throw new Error();
  const { text } = await res.json();
  void drop(one.id);
  return text;
}

/** One recording at a time. */
let recorder = null;
/** What came of a recording: its words are in the field, or not. */
const [TAKEN, FAILED] = [true, false];
/**
 * The microphone: a press begins, the next one ends, and the words go to `take`. They stand in a text field first, so the user sees them before they go.
 * `begin` is called when the recording runs, `after` when it is over.
 */
function micButton(thread, take, begin, after) {
  const face = [icon("M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3ZM6 11.5a6 6 0 0 0 12 0M12 17.5V21"), el("span", { hidden: true })];
  const b = el("button", { type: "button", className: "mic", ariaLabel: w.dictate }, ...face);
  const look = (state, text = "") => { b.className = `mic ${state}`; face[0].style.display = text ? "none" : ""; face[1].hidden = !text; face[1].textContent = text; };
  const idle = () => { look(""); b.ariaLabel = w.dictate; b.disabled = false; };
  let work = null, dropped = false;
  b.onclick = () => {
    if (recorder) return recorder.owner === b ? recorder.stop() : say(w.stopOther);
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return say(w.noMic);
    dropped = false;
    work = record().finally(() => { work = null; });
  };
  async function record() {
    b.disabled = true;
    // Stopped before the microphone was on: then it ends as soon as it is.
    let early = false, stream, result = FAILED;
    recorder = { owner: b, stop() { early = true; } };
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const media = new MediaRecorder(stream), parts = [], since = Date.now();
      media.ondataavailable = (e) => e.data.size && parts.push(e.data);
      const done = new Promise((resolve) => (media.onstop = resolve));
      media.start(1000);
      begin();
      const show = () => { const s = Math.floor((Date.now() - since) / 1000); look("on", `■ ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`); };
      // Five minutes, or the page was left: what was said is kept.
      const clock = setInterval(() => (Date.now() - since > 300_000 || !b.isConnected ? recorder?.stop() : show()), 500);
      recorder.stop = () => media.state !== "inactive" && media.stop();
      show();
      b.ariaLabel = w.stopRecording;
      b.disabled = false;
      if (early) recorder.stop();
      await done;
      clearInterval(clock);
      recorder = null;
      stream.getTracks().forEach((t) => t.stop());
      b.disabled = true;
      look("on", "…");
      const one = { id: crypto.randomUUID(), thread, at: since, sound: new Blob(parts, { type: media.mimeType || parts[0]?.type || "audio/mp4" }) };
      await keep(one);
      // Called off: the recording stays in the history on the phone.
      if (dropped) result = TAKEN;
      else {
        const text = await send(one);
        if (text) { take(text); result = TAKEN; }
        else say(w.notUnderstood);
      }
    } catch (error) {
      say(error?.name === "NotAllowedError" ? w.micDenied : stream ? w.recordingKept : w.micFailed);
    }
    if (recorder?.owner === b) recorder = null;
    stream?.getTracks().forEach((t) => t.stop());
    idle();
    after();
    return result;
  }
  return {
    button: b,
    /** Ends a recording that still runs. True: its words are in the field; false: they are not; null: there was none. */
    finish: async () => { if (!work) return null; if (recorder?.owner === b) recorder.stop(); return work; },
    drop: () => { if (!work) return; dropped = true; if (recorder?.owner === b) recorder.stop(); },
  };
}

/** The microphone with its history: a press on an earlier recording puts its words into the field again. */
export function voice(thread, take, begin = () => {}, after = () => {}) {
  const history = el("div", { className: "history", hidden: true });
  const open = el("button", { type: "button", className: "mic", ariaLabel: w.history, ariaExpanded: "false" }, icon("M4 12a8 8 0 1 0 2.6-5.9L4 8.5M4 4v4.5h4.5M12 8v4.5l3 1.8"));
  const use = (text) => { begin(); take(text); after(); toggle(false); };
  const entry = ({ at, words, again }) => {
    const b = el("button", { type: "button" }, el("small", { textContent: when(at) }), el("span", { textContent: words || w.notUnderstoodYet }));
    b.onclick = async () => {
      if (words) return use(words);
      b.disabled = true;
      const text = await again().catch(() => null);
      if (text) return use(text);
      say(text === null ? w.recordingKeptShort : w.stillNotUnderstood);
      if (!history.hidden) void fill();
    };
    return b;
  };
  async function fill() {
    const local = (await unsent(thread)).map((one) => ({ at: one.at, words: "", again: () => send(one) }));
    let kept = [], cut = false;
    try { kept = (await call("api/recordings", { thread })).result.map((one) => ({ ...one, again: async () => (await call("api/again", { id: one.id })).result })); } catch { cut = true; }
    const all = [...local, ...kept];
    history.replaceChildren(...all.map(entry), ...(cut ? [el("p", { className: "note", textContent: w.historyOffline })] : all.length ? [] : [el("p", { className: "note", textContent: w.historyEmpty })]));
  }
  function toggle(on) { history.hidden = !on; open.ariaExpanded = String(on); if (on) void fill(); }
  open.onclick = () => toggle(history.hidden);
  const mic = micButton(thread, take, begin, () => { if (!history.hidden) void fill(); after(); });
  return { buttons: [open, mic.button], history, finish: mic.finish, drop: mic.drop };
}
