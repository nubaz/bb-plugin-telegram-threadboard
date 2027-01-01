import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { why } from "./core.ts";
import { ownNames } from "./names.ts";

/** `kind` null: the provider names a window of its own in `label`. */
export interface Window { kind: "session" | "week" | null; label: string; model: string; used: number; resets: number | null }
export interface Subscription { id: string; name: string; plan: string; state: "ok" | "signedOut" | "failed"; windows: Window[] }
/** `list` null: the numbers could not be read. */
export interface Limits { at: number; list: Subscription[] | null }

const FRESH = 60_000;
/** Older numbers would mislead; the page waits for new ones instead. */
const USABLE = 10 * 60_000;

const kindOf = (kind: unknown, label: string): Window["kind"] =>
  kind === "five-hour" || /session|five.?hour/i.test(label) ? "session" : kind === "weekly" || /week/i.test(label) ? "week" : null;

/** What the page shows of bb's own numbers. The e-mail of the account stays here. */
export function subscriptions(usage: Record<string, any>, names: Map<string, string>): Subscription[] {
  const order = [...names.keys()], place = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  return Object.entries(usage).filter(([, u]) => u.status !== "not_installed").sort(([a], [b]) => place(a) - place(b)).map(([id, u]) => ({
    id, name: names.get(id) ?? id, plan: u.planLabel ?? "", state: u.status === "ok" ? "ok" : u.status === "error" ? "failed" : "signedOut",
    windows: (u.status === "ok" ? u.windows : []).map((x: any) => {
      const model = typeof x.model === "string" ? x.model : "", resets = Date.parse(x.resetsAt ?? "");
      return { kind: kindOf(x.kind, x.label), label: x.label, model: model.charAt(0).toUpperCase() + model.slice(1), used: x.usedPercent, resets: Number.isNaN(resets) ? null : resets };
    }),
  }));
}

/** The numbers of one machine, in the order of `names`; the machine that runs bb comes first. */
export interface MachineUsage { host: string; usage: Record<string, any> }

/** Weeks that end at the same second belong to one account; the numbers themselves may be read a moment apart. */
const sameWeeks = (a: any, b: any): boolean => {
  const weeks = (u: any): string[] => (u?.status === "ok" ? u.windows : []).filter((x: any) => x.resetsAt && kindOf(x.kind, x.label) === "week").map((x: any) => `${x.label} ${x.resetsAt}`);
  const [x, y] = [weeks(a), weeks(b)];
  return x.some((w) => y.includes(w));
};
/** The same sign-in on two machines is one subscription. */
const sameAccount = (a: any, b: any): boolean => (a?.accountEmail && b?.accountEmail ? a.accountEmail === b.accountEmail : sameWeeks(a, b));

/** One list for all machines: an account of its own on a second machine gets a card, and the cards then name their machine. */
export function acrossMachines(machines: MachineUsage[], names: Map<string, string>): Subscription[] {
  const cards = new Map<string, { host: string; card: Subscription; raw: any }[]>(), order: string[] = [];
  machines.forEach(({ host, usage }, i) => {
    for (const card of subscriptions(usage, names)) {
      const raw = usage[card.id], known = cards.get(card.id) ?? [];
      // A program that is merely installed on another machine is no subscription.
      if (i > 0 && (card.state === "signedOut" || known.some((k) => sameAccount(k.raw, raw))
        // Two providers of one machine may hold two accounts of one program.
        || (!raw.accountEmail && [...cards.values()].flat().some((k) => !k.raw.accountEmail && sameWeeks(k.raw, raw))))) continue;
      if (!known.length) order.push(card.id);
      cards.set(card.id, [...known, { host, card, raw }]);
    }
  });
  return order.flatMap((id) => {
    const list = cards.get(id)!;
    return list.length === 1 ? [list[0]!.card] : list.map(({ host, card }, i) => ({ ...card, id: i ? `${id}@${host}` : id, name: `${card.name} · ${host}` }));
  });
}

/** Answers at once with what is known and asks bb for newer numbers beside it. Null: nothing is known yet; the page asks again soon. */
export function limitsReader(bb: BbPluginApi, agentNames: () => Promise<string>): () => Limits | null {
  let known: Limits | null = null, asking = false;
  const ask = async () => {
    asking = true;
    try {
      const [usage, providers, hosts, home, own] = await Promise.all([bb.sdk.system.usageLimits(), bb.sdk.providers.list().catch(() => []), bb.sdk.hosts.list().catch(() => []), bb.sdk.system.config().then((c) => c.primaryHostId, () => null), agentNames().then(ownNames)]);
      const server = hosts.find((h) => h.id === home);
      // A machine that is off or does not answer is left out; the others still show.
      const others = await Promise.all(hosts.filter((h) => server && h.id !== server.id && h.status === "connected").map(async (h) =>
        ({ host: h.name, usage: await bb.sdk.system.usageLimits({ hostId: h.id }).catch(() => ({})) })));
      known = { at: Date.now(), list: acrossMachines([{ host: server?.name ?? "", usage }, ...others], new Map(providers.map((p) => [p.id, own.get(p.id) ?? p.displayName]))) };
    } catch (error) {
      bb.log.warn(`limits: ${why(error)}`);
      // Numbers that are still usable stay.
      if (!known?.list || Date.now() - known.at > USABLE) known = { at: Date.now(), list: null };
    }
    asking = false;
  };
  return () => {
    if (!asking && (!known?.list || Date.now() - known.at > FRESH)) void ask();
    return known && Date.now() - known.at < USABLE ? known : null;
  };
}
