import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { why } from "./core.ts";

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

/** Answers at once with what is known and asks bb for newer numbers beside it. Null: nothing is known yet; the page asks again soon. */
export function limitsReader(bb: BbPluginApi): () => Limits | null {
  let known: Limits | null = null, asking = false;
  const ask = async () => {
    asking = true;
    try {
      const [usage, providers] = await Promise.all([bb.sdk.system.usageLimits(), bb.sdk.providers.list().catch(() => [])]);
      known = { at: Date.now(), list: subscriptions(usage, new Map(providers.map((p) => [p.id, p.displayName]))) };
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
