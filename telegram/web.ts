import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";

/** Telegram signs what it opens the page with; an old signature is not taken. */
const MAX_AGE_S = 86_400;

/** The Telegram account that opened the page, or null when the signature is not Telegram's. */
export function signedUser(initData: string, token: string, now = Date.now()): number | null {
  const data = new URLSearchParams(initData);
  const hash = data.get("hash") ?? "";
  data.delete("hash");
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  const text = [...data].map(([k, v]) => `${k}=${v}`).sort().join("\n");
  const secret = createHmac("sha256", "WebAppData").update(token).digest();
  if (!timingSafeEqual(createHmac("sha256", secret).update(text).digest(), Buffer.from(hash, "hex"))) return null;
  const age = now / 1000 - Number(data.get("auth_date"));
  if (!(age > -60 && age < MAX_AGE_S)) return null;
  try {
    const { id } = JSON.parse(data.get("user") ?? "");
    return typeof id === "number" ? id : null;
  } catch {
    return null;
  }
}

export interface AppApi {
  allowed(initData: string): Promise<boolean>;
  state(body: unknown): Promise<object>;
  /** Turns a recording for a thread into text; "" when it was kept but not understood. */
  hear?(thread: string, sound: Buffer, type: string): Promise<string>;
  /** Takes a file for a message to a thread; `send` finds it under `id`. */
  attach?(file: { thread: string; id: string; name: string; bytes: Buffer; type: string }): Promise<void>;
  /** The language written into the page. Read when the page is served. */
  language(): string;
  /** What the user does in the app; each is followed by the new state. */
  calls: Record<string, (body: any) => Promise<unknown>>;
}

const FILES: Record<string, [string, string]> = {
  "/": ["index.html", "text/html"], "/app.css": ["app.css", "text/css"], "/app.js": ["app.js", "text/javascript"], "/board.js": ["board.js", "text/javascript"], "/voice.js": ["voice.js", "text/javascript"], "/files.js": ["files.js", "text/javascript"], "/newthread.js": ["newthread.js", "text/javascript"], "/sheet.js": ["sheet.js", "text/javascript"], "/swipe.js": ["swipe.js", "text/javascript"], "/words.js": ["words.js", "text/javascript"],
};
const HEADERS = {
  "cache-control": "no-cache", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src blob:; frame-ancestors https://web.telegram.org https://*.telegram.org",
};

/** What bb itself takes. */
const FILE_BYTES = 35 * 1024 * 1024;
/** Ten minutes of speech are far smaller. */
const SOUND_BYTES = 15_000_000;
async function readBytes(req: IncomingMessage, most: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > most) throw new Error("too long");
    parts.push(chunk);
  }
  return Buffer.concat(parts);
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  // Put together first: a letter may be split between two chunks.
  return JSON.parse((await readBytes(req, 800_000)).toString("utf8") || "{}");
}

/** The mini app on its own port, so that the public address leads to nothing else of bb. */
export async function serveApp(port: number, signal: AbortSignal, api: AppApi): Promise<void> {
  const server = createServer(async (req, res) => {
    const send = (status: number, type: string, body: string | Buffer) => res.writeHead(status, { ...HEADERS, "content-type": `${type}; charset=utf-8` }).end(body);
    const json = (status: number, body: unknown) => send(status, "application/json", JSON.stringify(body));
    try {
      const { pathname: path, searchParams } = new URL(req.url ?? "/", "http://app");
      const name = path.replace(/^\/api\//, "");
      const act = path !== name && Object.hasOwn(api.calls, name) ? api.calls[name] : undefined;
      if (req.method === "GET" && FILES[path]) {
        const body = await readFile(new URL(`../app/${FILES[path][0]}`, import.meta.url));
        if (path !== "/") return send(200, FILES[path][1], body);
        const lang = api.language() === "ru" ? "ru" : "en";
        return send(200, FILES[path][1], body.toString("utf8").replace(/<html lang="[^"]*">/, `<html lang="${lang}">`));
      }
      if (req.method !== "POST" || (path !== "/api/state" && !act && !(path === "/api/hear" && api.hear) && !(path === "/api/attach" && api.attach))) return json(404, {});
      const allowed = () => api.allowed(String(req.headers["x-init-data"] ?? ""));
      if (!(await allowed())) return json(401, {});
      const hears = path === "/api/hear", takes = path === "/api/attach", body: any = hears || takes ? await readBytes(req, hears ? SOUND_BYTES : FILE_BYTES) : await readBody(req);
      // The account may have been unlinked while the rest was on its way.
      if (!(await allowed())) return json(401, {});
      const said = (key: string) => (searchParams.get(key) ?? "").slice(0, 300);
      if (takes) {
        await api.attach!({ thread: said("thread"), id: said("id"), name: said("name"), bytes: body, type: String(req.headers["content-type"] ?? "") });
        return json(200, {});
      }
      if (hears) return json(200, { text: await api.hear!((searchParams.get("thread") ?? "").slice(0, 64), body, String(req.headers["content-type"] ?? "")) });
      const result = await act?.(body);
      json(200, { ...(act ? { result } : {}), ...(await api.state(body)) });
    } catch {
      if (!res.headersSent) json(400, {});
    }
  });
  await listen(server, port, signal);
}

export interface LocalApi {
  allowed(token: string): Promise<boolean>;
  calls: Record<string, (body: any) => Promise<unknown>>;
}

/** POST /<call> with a JSON body and `authorization: Bearer <key>`, for programs on this machine. */
export async function serveApi(port: number, signal: AbortSignal, api: LocalApi): Promise<void> {
  const server = createServer(async (req, res) => {
    const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(body));
    try {
      if (!(await api.allowed(String(req.headers.authorization ?? "").replace(/^Bearer /, "")))) return json(401, { error: "wrong key" });
      const name = (req.url ?? "").slice(1);
      if (req.method !== "POST" || !Object.hasOwn(api.calls, name)) return json(404, { error: "no such call" });
      json(200, await api.calls[name]!(await readBody(req)));
    } catch (error) {
      if (!res.headersSent) json(400, { error: error instanceof Error ? error.message : String(error) });
    }
  });
  await listen(server, port, signal);
}

async function listen(server: Server, port: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1");
    const stop = () => { server.close(() => resolve()); server.closeAllConnections(); };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}
