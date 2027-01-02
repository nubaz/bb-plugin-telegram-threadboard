/**
 * All work on one page: narrow cards in four columns, grouped the way the sidebar is.
 * The look of the cards follows Agent Kanban by anipers (MIT), https://github.com/anipers/bb-plugin-agent-kanban.
 */
import { useState } from "react";
import { experimental_ProviderIcon as ProviderIcon, experimental_useProviders as useProviders } from "@get-bb/plugin-sdk/app";
import { COLUMNS, groups, matches, type Card, type Column, type Grouping, type Scope } from "../boards/kanban.ts";
import type { Texts } from "../lang/index.ts";

/** So many cards of a group stand open to view in the last column; the others never grow long. */
const SHOWN = 6;
type View = { scope: Scope; by: Grouping; only: string | null; tab: Column };
const KEY = "bb-board-kanban";
const START: View = { scope: "mine", by: "section", only: null, tab: "need" };
function stored(): View {
  try {
    const v = { ...START, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<View>) };
    return { scope: v.scope === "all" ? "all" : "mine", by: v.by === "project" || v.by === "none" ? v.by : "section", only: typeof v.only === "string" ? v.only : null, tab: COLUMNS.includes(v.tab) ? v.tab : "need" };
  } catch {
    return START;
  }
}
export function useView(): [View, (change: Partial<View>) => void] {
  const [view, setView] = useState(stored);
  return [view, (change) => setView((old) => {
    const next = { ...old, ...change };
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch {}
    return next;
  })];
}

const CHIP = "shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted aria-pressed:bg-muted aria-pressed:text-foreground";

function Choice<T extends string>({ label, values, value, name, choose }: { label: string; values: readonly T[]; value: T; name: (v: T) => string; choose: (v: T) => void }) {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 rounded-lg border border-border p-0.5">
      {values.map((v) => <button key={v} type="button" aria-pressed={v === value} className={CHIP} onClick={() => choose(v)}>{name(v)}</button>)}
    </div>
  );
}

function Tile({ card: c, texts, open }: { card: Card; texts: Texts; open: () => void }) {
  const provider = useProviders().providers.find((p) => p.id === c.providerId);
  const asks = c.column === "need";
  const marks = [c.questions > 1 && texts.yourTurn(c.questions), c.children > 0 && texts.sessionsWorking(c.children)].filter(Boolean);
  return (
    <button type="button" data-board-card={c.id} data-column={c.column} onClick={open} title={c.line ? `${c.title}\n${c.line}` : c.title}
      className={`flex w-full min-w-0 flex-col gap-0.5 rounded-md border border-border bg-card px-2 py-1.5 text-left hover:bg-muted ${asks ? "border-l-[3px] border-l-sky-500" : ""}`}>
      <span className="flex w-full min-w-0 items-center gap-1.5">
        {c.providerId && <ProviderIcon providerKind="agent" provider={provider ?? { id: c.providerId }} fallback="Bot" className="size-3 shrink-0 opacity-80" aria-hidden />}
        <span className={`min-w-0 flex-1 truncate text-xs ${asks || c.fresh ? "font-semibold" : "font-medium"}`}>{c.title}</span>
        {c.busy && <span role="img" aria-label={texts.agentWorking} className="size-1.5 shrink-0 animate-pulse rounded-full bg-emerald-500" />}
        {c.fresh > 0 && <span role="img" aria-label={texts.newCount(c.fresh)} className="size-1.5 shrink-0 rounded-full bg-sky-500" />}
        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{texts.shortAgo(c.at)}</span>
      </span>
      {c.line && <span className={`w-full text-[11px] leading-snug ${asks ? "line-clamp-2 text-foreground/90" : "truncate text-muted-foreground"}`}>{c.line}</span>}
      {marks.length > 0 && <span className={`w-full truncate text-[11px] ${asks ? "text-sky-400" : "text-muted-foreground"}`}>{marks.join(" · ")}</span>}
    </button>
  );
}

function Cards({ cards, wide, texts, open }: { cards: Card[]; wide: boolean; texts: Texts; open: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = wide && !all ? cards.slice(0, SHOWN) : cards;
  return (
    <>
      <div className={wide ? "grid grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))] gap-1.5" : "flex flex-col gap-1.5"}>
        {shown.map((c) => <Tile key={c.id} card={c} texts={texts} open={() => open(c.id)} />)}
      </div>
      {shown.length < cards.length && <button type="button" className={`${CHIP} self-start`} onClick={() => setAll(true)}>{texts.moreCards(cards.length - shown.length)}</button>}
    </>
  );
}

type Places = { id: string; name: string }[];

/** `cards` come sorted. `view` is kept by the page, because the scope decides which cards there are. */
export function Kanban({ cards, view, change, sections, projects, words, texts, open }: {
  cards: Card[]; view: View; change: (v: Partial<View>) => void; sections: Places; projects: Places; words: string; texts: Texts; open: (id: string) => void;
}) {
  const places = view.by === "project" ? projects : view.by === "section" ? sections : [];
  const rest = view.by === "project" ? texts.noProject : texts.noSection;
  const split = (of: Card[]) => groups(of, view.by, places, rest);
  const found = words.trim() ? cards.filter((c) => matches(c, words.trim())) : cards;
  const filters = view.by === "none" ? [] : split(found);
  // A section that is gone or empty now must not leave the page empty.
  const only = filters.some((g) => g.key === view.only) ? view.only : null;
  const shown = split(only === null ? found : filters.find((g) => g.key === only)!.cards);
  const inColumn = (column: Column) => shown.map((g) => ({ ...g, cards: g.cards.filter((c) => c.column === column) })).filter((g) => g.cards.length > 0);
  const count = (column: Column) => inColumn(column).reduce((n, g) => n + g.cards.length, 0);
  return (
    <div data-kanban className="flex flex-auto shrink-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {filters.length > 0 && (
          <div data-kanban-filter className="flex min-w-0 flex-1 flex-wrap gap-0.5">
            <button type="button" aria-pressed={only === null} className={CHIP} onClick={() => change({ only: null })}>{texts.everything} {found.length}</button>
            {filters.map((g) => <button key={g.key} type="button" aria-pressed={only === g.key} className={CHIP} onClick={() => change({ only: only === g.key ? null : g.key })}>{g.name} {g.cards.length}</button>)}
          </div>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          <Choice label={texts.groupBy} values={["section", "project", "none"] as const} value={view.by} name={(v) => texts.groupings[v]} choose={(by) => change({ by, only: null })} />
          <Choice label={texts.navBoards} values={["mine", "all"] as const} value={view.scope} name={(v) => texts.scopes[v]} choose={(scope) => change({ scope })} />
        </div>
      </div>
      <div role="tablist" className="flex gap-0.5 rounded-lg border border-border p-0.5 md:hidden">
        {COLUMNS.map((c) => <button key={c} type="button" role="tab" aria-selected={view.tab === c} className={`flex-1 whitespace-nowrap rounded-md px-1 py-2 text-xs ${view.tab === c ? "bg-muted font-medium" : "text-muted-foreground"}`} onClick={() => change({ tab: c })}>{texts.columns[c]} {count(c)}</button>)}
      </div>
      <div className="flex items-start gap-2 md:overflow-x-auto">
        {COLUMNS.map((column) => {
          const here = inColumn(column);
          const wide = column === "done";
          return (
            <section key={column} data-kanban-column={column} aria-label={texts.columns[column]}
              className={`${view.tab === column ? "flex" : "hidden"} min-w-0 flex-1 flex-col gap-2 rounded-lg border border-border bg-muted/20 p-2 md:flex ${wide ? "md:min-w-60" : here.length ? "md:w-56 md:flex-none" : "md:w-28 md:flex-none"}`}>
              <h3 className="hidden items-center gap-2 px-1 text-xs font-semibold md:flex">{texts.columns[column]}<span className="ml-auto font-normal text-muted-foreground">{count(column)}</span></h3>
              {here.length === 0 && <p className="px-1 text-[11px] text-muted-foreground">{texts.nothingHere}</p>}
              {here.map((g) => (
                <div key={`${view.scope} ${view.by} ${g.key}`} data-kanban-group={g.key} className="flex flex-col gap-1.5">
                  {view.by !== "none" && only === null && <h4 className="px-1 pt-0.5 text-[11px] font-medium text-muted-foreground">{g.name}</h4>}
                  <Cards cards={g.cards} wide={wide} texts={texts} open={open} />
                </div>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}
