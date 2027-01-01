/** A row that shows a choice, and the sheet that comes up from below to change it. The browser's own list looks different on every phone. */
import { backButton, el, icon, tg } from "./app.js";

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
    // A list that is scrolled down goes back up first.
    if (e.touches.length === 1 && !(list.contains(e.target) && list.scrollTop > 0)) from = { x: e.touches[0].clientX, y: e.touches[0].clientY, moved: false };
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
  document.body.append(sheet);
}

/** `value` is the chosen id. `fill` with one entry without an id only says something, such as that the list is on its way. */
export function picker(label, changed) {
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
    const title = el("h2", { id: "sheet-title", textContent: label });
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
    sheet.setAttribute("aria-labelledby", title.id);
    sheet.replaceChildren(el("div", { className: "sheet-head" }, title), el("div", { className: "sheet-list" }, ...options));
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
