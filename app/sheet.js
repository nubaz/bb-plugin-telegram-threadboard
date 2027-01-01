/** A row that shows a choice, and the sheet that comes up from below to change it. The browser's own list looks different on every phone. */
import { backButton, el, icon, tg } from "./app.js";
import w from "./words.js";

const FAR = 80;
// One sheet for the whole page: it stays in the page, so that it can also slide away.
let sheet, from = null;

/** Closes the sheet; false when none was open. */
export function closeSheet() {
  if (!sheet?.open) return false;
  sheet.close();
  return true;
}
export const sheetOpen = () => sheet?.open === true;

function make() {
  sheet = el("dialog", { className: "sheet" });
  // The sheet has no edge of its own around its content, so a press on itself is one beside it.
  sheet.onclick = (e) => { if (e.target === sheet) sheet.close(); };
  const rest = () => { from = null; sheet.style.transition = sheet.style.transform = ""; };
  sheet.addEventListener("touchstart", (e) => {
    const list = sheet.querySelector(".sheet-list");
    if (e.target.matches("input")) return;
    // A list that is scrolled down goes back up first.
    if (e.touches.length === 1 && !(list?.contains(e.target) && list.scrollTop > 0)) from = { x: e.touches[0].clientX, y: e.touches[0].clientY, moved: false };
  }, { passive: true });
  sheet.addEventListener("touchmove", (e) => {
    if (!from) return;
    const y = e.touches[0].clientY - from.y;
    if (!from.moved) {
      if (Math.abs(y) < 8) return;
      if (y < 0 || e.touches.length > 1) return void (from = null);
      from.moved = true;
      sheet.style.transition = "none";
    }
    e.preventDefault();
    sheet.style.transform = `translateY(${Math.max(0, y)}px)`;
  }, { passive: false });
  sheet.addEventListener("touchend", (e) => {
    const go = from?.moved && e.changedTouches[0].clientY - from.y > FAR;
    rest();
    if (go) sheet.close();
  });
  sheet.addEventListener("touchcancel", rest);
  // A phone lays its keyboard over the page, so the sheet stands on top of the keyboard.
  const seen = window.visualViewport;
  const lift = () => { sheet.style.bottom = `${Math.max(0, Math.round(window.innerHeight - seen.height - seen.offsetTop))}px`; sheet.style.maxHeight = `${Math.round(seen.height * .75)}px`; };
  for (const change of seen ? ["resize", "scroll"] : []) seen.addEventListener(change, lift);
  document.body.append(sheet);
}

const head = (text, ...more) => el("div", { className: "sheet-head" }, el("h2", { id: "sheet-title", textContent: text }), ...more);

/** Asks for the name of something new, in the sheet that is open. `make` gets the name and a function that says whether the user still waits for it; when it fails, the words stay. */
function askName({ title, label, hint, action, failed, make }) {
  const note = el("p", { className: "note", textContent: hint() });
  const field = el("input", { type: "text", maxLength: 60, placeholder: label, ariaLabel: label, autocomplete: "off", enterKeyHint: "done", oninput: () => { go.disabled = !field.value.trim(); } });
  const go = el("button", { className: "primary", textContent: action, disabled: true });
  const form = el("form", { className: "sheet-form" }, field, note, el("div", { className: "row" }, el("button", { type: "button", textContent: w.cancel, onclick: () => sheet.close() }), go));
  // The user may have closed it, or opened another one, meanwhile.
  const waits = () => form.isConnected && sheet.open;
  form.onsubmit = async (e) => {
    e.preventDefault();
    const name = field.value.trim();
    if (!name || go.disabled) return;
    go.disabled = field.disabled = true;
    try {
      await make(name, waits);
      if (waits()) sheet.close();
    } catch {
      note.textContent = failed;
      note.setAttribute("role", "alert");
      if (!waits()) return;
      go.disabled = field.disabled = false;
      field.focus();
    }
  };
  sheet.replaceChildren(head(title), form);
  field.focus();
}

/** `value` is the chosen id. `fill` with one entry without an id only says something, such as that the list is on its way. `add` puts a first entry above the list that asks for the name of a new one. */
export function picker(label, changed, add) {
  let list = [];
  const shown = el("span", { className: "chosen" });
  const row = el("button", { type: "button", ariaHasPopup: "dialog" }, el("span", { textContent: label }), shown, icon("M9 6l6 6-6 6"));
  row.fill = (next, value) => {
    list = next;
    const one = list.find((o) => o.id === value);
    row.value = one?.id ?? "";
    shown.textContent = one?.name ?? "";
    row.disabled = !list.some((o) => o.id);
  };
  row.onclick = () => {
    if (!sheet) make();
    const options = list.map((o) => {
      const b = el("button", { type: "button", onclick: () => {
        sheet.close();
        if (o.id === row.value) return;
        row.fill(list, o.id);
        tg?.HapticFeedback?.selectionChanged();
        changed?.();
      } }, el("span", { textContent: o.name }), icon("M5 12.5 10 17.5 19.5 7"));
      if (o.id === row.value) { b.setAttribute("aria-current", "true"); b.autofocus = true; }
      return b;
    });
    sheet.setAttribute("aria-labelledby", "sheet-title");
    sheet.replaceChildren(head(label), ...(add ? [el("button", { type: "button", className: "sheet-add", onclick: () => askName(add) }, icon("M12 5v14M5 12h14"), el("span", { textContent: add.title }))] : []), el("div", { className: "sheet-list" }, ...options));
    // Without this the phone would bring the keyboard back when the sheet closes.
    document.activeElement?.blur();
    sheet.onclose = () => { backButton(); tg?.enableVerticalSwipes?.(); row.focus({ preventScroll: true }); };
    sheet.showModal();
    backButton();
    // Telegram takes a finger drawn down as a wish to close the whole app.
    tg?.disableVerticalSwipes?.();
    sheet.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest" });
  };
  return row;
}
