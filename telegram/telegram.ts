import type { Message } from "./view.ts";

export class TelegramError extends Error {
  readonly code: number;
  readonly retryAfter: number;
  constructor(code: number, message: string, retryAfter = 0) { super(message); this.code = code; this.retryAfter = retryAfter; }
}

export type Api = <T = any>(method: string, body?: object, signal?: AbortSignal) => Promise<T>;

/** The Bot API. Errors never carry the address, because the token stands in it. */
export function telegram(base: string, token: string): Api {
  return async (method, body = {}, signal) => {
    const timeout = AbortSignal.timeout(method === "getUpdates" ? 40_000 : 15_000);
    let answer: any;
    try {
      const res = await fetch(`${base}/bot${token}/${method}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      answer = await res.json();
    } catch (error) {
      throw new TelegramError(0, `${method}: no answer (${error instanceof Error ? error.name : "error"})`);
    }
    if (!answer.ok) throw new TelegramError(answer.error_code ?? 0, `${method}: ${answer.description}`, answer.parameters?.retry_after ?? 0);
    return answer.result;
  };
}

/** A file somebody sent to the bot. */
export async function download(base: string, token: string, path: string): Promise<ArrayBuffer> {
  try {
    const res = await fetch(`${base}/file/bot${token}/${path}`, { signal: AbortSignal.timeout(30_000) });
    if (res.ok) return await res.arrayBuffer();
  } catch { /* the error would carry the address */ }
  throw new TelegramError(0, "file: not received");
}

export const content = (m: Message) => ({
  text: m.text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, reply_markup: { inline_keyboard: m.buttons },
});
