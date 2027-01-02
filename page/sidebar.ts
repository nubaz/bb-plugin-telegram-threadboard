import { useEffect } from "react";

/** bb has no call for it, so this presses its own button. A bb that looks different keeps its sidebar open, nothing else. */
const button = () => [...document.querySelectorAll<HTMLElement>('button[aria-label^="Toggle sidebar"]')].find((b) => b.offsetParent !== null);
const isOpen = () => document.querySelector('[data-state="expanded"] [data-sidebar="sidebar"]') !== null;

/** Kept in the tab, so that a reload of the page does not forget whose closing it was. */
const CLOSED = "bb-board-closed-sidebar";

/** The cards get the whole width. When the page is left, the list of threads comes back, unless the user moved it meanwhile. */
export function useWholeWidth() {
  useEffect(() => {
    if (isOpen() && button()) {
      button()?.click();
      sessionStorage.setItem(CLOSED, "1");
    }
    return () => {
      if (!sessionStorage.getItem(CLOSED)) return;
      sessionStorage.removeItem(CLOSED);
      // After the next page stands, so that its button is there.
      setTimeout(() => { if (!isOpen()) button()?.click(); }, 0);
    };
  }, []);
}
