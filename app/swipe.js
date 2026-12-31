/** A finger drawn to the right takes the page back, as in other apps on the phone. Telegram has no such gesture inside a mini app. */
const FAR = 80;

export function swipeBack(view, can, back) {
  let from = null, page = null;
  const rest = () => {
    if (page) { page.style.transition = "transform .15s"; page.style.transform = ""; }
    from = page = null;
  };
  // Text fields and wide tables need the same movement for themselves.
  const taken = (target) => {
    for (let node = target; node && node !== view; node = node.parentElement) if (node.matches("textarea, input") || (node.scrollWidth > node.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(node).overflowX))) return true;
    return false;
  };
  view.addEventListener("touchstart", (e) => {
    rest();
    if (e.touches.length === 1 && can() && !taken(e.target)) from = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }, { passive: true });
  view.addEventListener("touchmove", (e) => {
    if (!from) return;
    const x = e.touches[0].clientX - from.x, y = Math.abs(e.touches[0].clientY - from.y);
    if (!page) {
      if (Math.abs(x) < 10 && y < 10) return;
      // Up and down is scrolling.
      if (e.touches.length > 1 || x < y * 1.5) return void (from = null);
      // Only the lines move: the bar below them is fixed to the screen.
      page = view.firstElementChild;
      page.style.transition = "none";
    }
    e.preventDefault();
    page.style.transform = `translateX(${Math.max(0, x)}px)`;
  }, { passive: false });
  view.addEventListener("touchend", (e) => {
    const go = page && can() && e.changedTouches[0].clientX - from.x > FAR;
    rest();
    if (go) back();
  });
  view.addEventListener("touchcancel", rest);
}
