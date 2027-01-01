/** The form that begins a new thread: what to do, in which project, with which agent, model and level of thinking. */
import { call, el, growing, joined, say, tg, writer } from "./app.js";
import { attachments } from "./files.js";
import { picker } from "./sheet.js";
import { voice } from "./voice.js";
import w from "./words.js";

const TEXT = "message:new", PROJECT = "new-thread-project";
const kept = (key) => { try { return localStorage.getItem(key) ?? ""; } catch { return ""; } };
const keep = (key, value) => { try { value ? localStorage.setItem(key, value) : localStorage.removeItem(key); } catch {} };

/** `done` gets the id of the new thread and the new state. */
export function newThread(done) {
  const field = el("textarea", { placeholder: w.newThreadPlaceholder, ariaLabel: w.newThreadPlaceholder, maxLength: 10000, value: kept(TEXT), oninput: () => keep(TEXT, field.value) });
  const moveTo = (id) => { keep(PROJECT, id); files.again(); return look({ project: id }); };
  let projectsIn = "", projects = [];
  const project = picker(w.project, () => void moveTo(project.value), { title: w.newProject, label: w.projectName, hint: () => w.projectWhere(projectsIn), action: w.makeProject, failed: w.projectFailed,
    make: async (name, waits) => {
      const { result } = await call("api/project", { name });
      const chosen = waits();
      if (!projects.some((p) => p.id === result.id)) projects = [{ id: result.id, name }, ...projects];
      fill(project, projects, chosen ? result.id : project.value);
      say(result.existed ? w.projectThere : w.projectMade);
      if (chosen) void moveTo(result.id);
    } });
  const provider = picker(w.agent, () => void look({ project: project.value, provider: provider.value })), model = picker(w.model, () => void think()), level = picker(w.level);
  const fill = (row, list, value) => row.fill(list.map((o) => ({ id: o.id, name: o.name ?? w.noProject })), value);
  // An empty choice is a true one: bb then takes what it would take by itself.
  const wait = (...rows) => rows.forEach((s) => fill(s, [{ id: "", name: w.loading }], ""));
  /** A model without levels has no row. */
  const levels = ({ levels: list, level: usual }) => {
    level.hidden = !list?.length;
    fill(level, [...(usual ? [] : [{ id: "", name: w.asUsual }]), ...(list ?? []).map((l) => ({ id: l.id, name: w.levels[l.id] ?? (l.name || l.id[0].toUpperCase() + l.id.slice(1)) }))], usual);
  };
  let asked = 0;
  async function think() {
    const mine = ++asked;
    level.hidden = false;
    wait(level);
    try {
      const { result } = await call("api/levels", { project: project.value, provider: provider.value, model: model.value });
      if (mine === asked) levels(result);
    } catch {
      if (mine === asked) fill(level, [{ id: "", name: w.asUsual }], "");
    }
  }
  async function look(part) {
    const mine = ++asked;
    wait(...(part.provider ? [model, level] : [provider, model, level]));
    level.hidden = false;
    try {
      const { result } = await call("api/choices", part);
      if (mine !== asked) return;
      ({ projectsIn, projects } = result);
      const moved = project.value !== "" && project.value !== result.project;
      fill(project, result.projects, result.project);
      fill(provider, result.providers, result.provider);
      fill(model, result.models, result.model);
      if (result.levels) levels(result);
      else void think();
      if (moved) files.again();
    } catch {
      if (mine !== asked) return;
      for (const s of [provider, model, level]) if (!s.value) fill(s, [{ id: "", name: w.asUsual }], "");
      if (!project.value) say(w.notReached);
    }
  }
  const show = () => { if (!project.value) { wait(project); void look({ project: kept(PROJECT) }); } box.show(true); };
  const open = el("button", { type: "button", textContent: w.newThread, onclick: () => { show(); field.focus(); } });
  const spoken = voice("new", (text) => { field.value = joined(field.value, text); keep(TEXT, field.value); }, () => show());
  // bb keeps files by project, so they are brought again when another one is chosen.
  const files = attachments(() => `project:${project.value}`, () => show());
  let last = {};
  const send = async () => {
    const text = field.value.trim();
    if (!project.value) return say(w.notReached);
    const names = await files.ids();
    if (!names) return;
    if (!text && !names.length) return field.focus();
    const what = { project: project.value, provider: provider.value, model: model.value, level: level.value, text, files: names };
    // The same key for the same words: a second press after a lost reply does not begin a second thread.
    if (last.what !== JSON.stringify(what)) last = { what: JSON.stringify(what), key: crypto.randomUUID() };
    field.disabled = true;
    try {
      const { result, ...next } = await call("api/create", { ...what, key: last.key });
      last = {};
      field.value = "";
      keep(TEXT, "");
      files.clear();
      box.show(false);
      tg?.HapticFeedback?.notificationOccurred("success");
      say(w.threadBegun);
      done(result.id, next);
    } catch { files.again(); say(w.textKept); }
    field.disabled = false;
  };
  const box = writer({ field: growing(TEXT, field), more: el("div", { className: "choose" }, project, provider, model, level), spoken, before: [open], files,
    clear: () => { field.value = ""; keep(TEXT, ""); files.clear(); }, send });
  box.node.classList.add("new");
  if (field.value) show();
  return box.node;
}
