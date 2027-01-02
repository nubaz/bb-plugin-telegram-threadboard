#!/usr/bin/env -S uv run --quiet --script
# /// script
# dependencies = ["playwright"]
# ///
"""The cards in a live bb: columns, groups, filter, the window over them, the way into the chat. Changes and sends nothing.
  live-kanban.py [folder for screenshots]     KANBAN_THREAD: a thread of yours to drag into another section and back. BB_URL, BB_PROFILE: where bb answers, and a browser profile that is let in."""
import os, pathlib, sys
from playwright.sync_api import sync_playwright
BASE = os.environ.get("BB_URL", "http://127.0.0.1:38886") + "/plugins/threadboard/boards"
shots = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
bad = 0
def check(name, ok, got=""):
    global bad
    bad += not ok
    print("ok  " if ok else "FAIL", name, got)
with sync_playwright() as p:
    c = p.chromium.launch_persistent_context(os.environ.get("BB_PROFILE", str(pathlib.Path.home() / ".local/share/bb-look")), channel="chrome",
        headless=True, viewport={"width": 1600, "height": 940}, color_scheme="dark", device_scale_factor=2)
    g = c.pages[0] if c.pages else c.new_page()
    g.set_default_timeout(15000)
    errors = []
    g.on("pageerror", lambda e: errors.append(str(e)))
    shot = lambda name: shots and g.screenshot(path=str(shots / f"{name}.png"))
    cards = g.locator("[data-board-card]:visible")
    g.goto(BASE, wait_until="domcontentloaded")
    g.evaluate("localStorage.removeItem('bb-board-kanban'); localStorage.removeItem('bb.sidebar.open')"); g.reload(); cards.first.wait_for(); g.wait_for_timeout(2000)
    shot("desk")
    side = lambda: g.locator('[data-state=expanded] [data-sidebar=sidebar]').count() == 1
    check("the sidebar makes room", not side())
    check("four columns", g.locator("[data-kanban-column]:visible").count() == 4)
    size = cards.evaluate_all("cs => cs.map(c => c.getBoundingClientRect()).map(r => [r.width, r.height])")
    check("cards are narrow and low", max(w for w, _ in size) < 330 and max(h for _, h in size) < 90, [round(max(x)) for x in zip(*size)])
    mine = cards.count()
    chips = g.locator("[data-kanban-filter] button")
    check("a filter for every group", chips.count() > 2, chips.all_inner_texts())
    chips.nth(1).click(); g.wait_for_timeout(300)
    said = int(chips.nth(1).inner_text().split()[-1])
    more = g.locator("[data-kanban-column=done] button:not([data-board-card])")
    while more.count(): more.first.click()
    check("the filter leaves its group alone", cards.count() == said <= mine + 200, (cards.count(), said))
    shot("filter")
    g.get_by_role("button", name="Проекты").or_(g.get_by_role("button", name="Projects")).click(); g.wait_for_timeout(300)
    check("another grouping drops the filter", chips.first.get_attribute("aria-pressed") == "true", chips.all_inner_texts())
    g.get_by_role("button", name="Все сессии").or_(g.get_by_role("button", name="All sessions")).click(); g.wait_for_timeout(300)
    check("all sessions are more than mine", int(chips.first.inner_text().split()[-1]) >= mine, chips.first.inner_text())
    g.reload(); cards.first.wait_for(); g.wait_for_timeout(800)
    check("the view is kept over a reload", g.get_by_role("button", name="Проекты").or_(g.get_by_role("button", name="Projects")).get_attribute("aria-pressed") == "true")
    g.evaluate("localStorage.removeItem('bb-board-kanban')"); g.reload(); cards.first.wait_for(); g.wait_for_timeout(800)
    card = g.locator("[data-column=need]:visible").first if g.locator("[data-column=need]:visible").count() else cards.first
    thread = card.get_attribute("data-board-card"); card.click()
    window = g.locator("[data-board-window]"); window.wait_for(); window.locator("[contenteditable=true]").first.wait_for(); g.wait_for_timeout(1500)
    shot("window")
    check("a click opens its window over the cards", window.get_attribute("data-board-window") == thread and cards.count() > 0)
    check("the window has a box to answer in", window.locator("[contenteditable=true]").count() >= 1)
    g.keyboard.press("Escape"); window.wait_for(state="detached")
    check("Escape closes it and the cards stay", cards.count() > 0)
    card.click(button="right"); g.get_by_role("menuitem", name="Move to section").first.wait_for(); shot("menu")
    check("a right click opens the menu of bb with the sections", True); g.keyboard.press("Escape"); g.wait_for_timeout(400)
    mover = os.environ.get("KANBAN_THREAD")
    if mover:
        it = g.locator(f'[data-board-card="{mover}"]')
        while not it.count() and g.locator("[data-kanban-column=done] button:not([data-board-card])").count(): g.locator("[data-kanban-column=done] button:not([data-board-card])").first.click()
        group = lambda: it.evaluate("c => c.closest('[data-kanban-group]').dataset.kanbanGroup")
        def drag(to):
            a = it.bounding_box(); g.mouse.move(a["x"] + 40, a["y"] + 10); g.mouse.down(); g.mouse.move(a["x"] + 60, a["y"] + 30, steps=4); g.wait_for_timeout(300)
            t = g.locator(f'[data-kanban-target="{to}"]'); t.wait_for(); b = t.bounding_box(); g.mouse.move(b["x"] + 10, b["y"] + 10, steps=6); g.wait_for_timeout(200); shot("drag"); g.mouse.up(); g.wait_for_timeout(1500)
        was = group()
        drag(""); first = group(); drag(was); second = group()
        check("a dragged card changes its section, and back", was != "" and first == "" and second == was, (was, first, second))
    card.click(); window.wait_for()
    window.get_by_role("button", name="Открыть чат").or_(window.get_by_role("button", name="Open chat")).first.click()
    g.wait_for_url(f"**/{thread}**"); check("the button opens the chat", thread in g.url)
    # A long chat takes its time to replace the page.
    for _ in range(40):
        if side(): break
        g.wait_for_timeout(250)
    check("the sidebar is back after the page", side())
    g.set_viewport_size({"width": 390, "height": 800}); g.goto(BASE, wait_until="domcontentloaded"); g.get_by_role("tablist").first.wait_for(); g.wait_for_timeout(2000)
    shot("phone")
    check("on the phone one column at a time", g.locator("[data-kanban-column]:visible").count() == 1)
    check("nothing is wider than the phone", g.evaluate("document.documentElement.scrollWidth") <= 390)
    below = g.locator("[data-board-counts]").bounding_box()["y"]; column = g.locator("[data-kanban-column]:visible").bounding_box()
    check("the numbers stand below the cards", below >= column["y"] + column["height"], (below, column["y"] + column["height"]))
    check("no error in the page", not errors, errors[:2])
    c.close()
sys.exit(bool(bad))
