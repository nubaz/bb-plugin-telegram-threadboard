import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { createStore } from "../boards/store.ts";

const dir = (process.env.BOARDS_DIR = mkdtempSync(join(tmpdir(), "boards-server-")));
const { default: plugin } = await import("../server.ts");

test("new threads begin with a board; children, hidden threads and routines do not; a card is renamed and archived", async () => {
  const calls: unknown[] = [];
  const note = (name: string) => async (args: object) => void calls.push([name, args]);
  const host = createFakePluginHost({ pluginId: "threadboard", sdk: { threads: { get: async () => null, update: note("update"), archive: note("archive"), unarchive: note("unarchive") } } as any });
  await plugin(host.bb);
  const made = (id: string, over: object = {}) => host.harness.behavior.emitThreadEvent("thread.created", { thread: makeThreadResponse({ id, title: null, titleFallback: "Проверь биржу", parentThreadId: null, visibility: "visible", originPluginId: null, ...over } as any) } as any);
  await made("thr_new");
  await made("thr_child", { parentThreadId: "thr_new" });
  await made("thr_hidden", { visibility: "hidden" });
  await made("thr_routine", { originPluginId: "automations" });
  const store = createStore(dir);
  assert.deepEqual(store.all().map((b) => [b.threadId, b.title]), [["thr_new", "Проверь биржу"]]);
  const rpc = (method: string, input: object) => host.harness.behavior.callRpc(method, input);
  await rpc("rename", { threadId: "thr_new", title: "Биржа" });
  await rpc("archive", { threadId: "thr_new", on: true });
  await rpc("archive", { threadId: "thr_new", on: false });
  assert.equal(store.get("thr_new")!.title, "Биржа");
  assert.deepEqual(calls, [["update", { threadId: "thr_new", title: "Биржа" }], ["archive", { threadId: "thr_new" }], ["unarchive", { threadId: "thr_new" }]]);
  await assert.rejects(async () => rpc("archive", { threadId: "thr_other", on: true }));
  await host.harness.lifecycle.dispose();
});

test("a call of the page cannot name a file of this machine", async () => {
  const sent: any[] = [];
  const host = createFakePluginHost({ pluginId: "threadboard", sdk: { threads: { get: async () => null, send: async (args: object) => void sent.push(args) } } as any });
  await plugin(host.bb);
  await host.harness.behavior.emitThreadEvent("thread.created", { thread: makeThreadResponse({ id: "thr_files", title: "Files", parentThreadId: null, visibility: "visible", originPluginId: null } as any) } as any);
  await host.harness.behavior.callRpc("send", { threadId: "thr_files", answers: [], general: "Смотри", files: [{ type: "localFile", path: "/etc/passwd", name: "x", sizeBytes: 1 }] });
  assert.deepEqual(sent.map((s) => s.input), [[{ type: "text", mentions: [], text: "Смотри" }]]);
  await host.harness.lifecycle.dispose();
});

test("a file of the mini app reaches the agent as bb keeps it, with words or alone", async () => {
  const telegram = createServer((req, res) => void setTimeout(() => res.end(JSON.stringify({ ok: true, result: req.url!.endsWith("getUpdates") ? [] : { id: 7, username: "b" } })), 20));
  await new Promise<void>((resolve) => telegram.listen(0, "127.0.0.1", resolve));
  process.env.THREADBOARD_TELEGRAM = `http://127.0.0.1:${(telegram.address() as any).port}`;
  const sent: any[] = [], port = 33_000 + (process.pid % 700);
  const kept = { type: "localImage", path: "/kept/a.png", name: "a.png", mimeType: "image/png", sizeBytes: 3 };
  const host = createFakePluginHost({ pluginId: "threadboard", settings: { appPort: String(port), botToken: "1:x" }, sdk: { projects: { attachments: { upload: async () => kept } }, threads: { get: async () => makeThreadResponse({ id: "thr_app", projectId: "proj_1" } as any), list: async () => [], events: { list: async () => [] }, send: async (args: object) => void sent.push(args) } } as any });
  try {
    await plugin(host.bb);
    await host.bb.storage.kv.set("owner", { id: 5 });
    await host.harness.behavior.emitThreadEvent("thread.created", { thread: makeThreadResponse({ id: "thr_app", title: "App", parentThreadId: null, visibility: "visible", originPluginId: null } as any) } as any);
    host.harness.behavior.runService("telegram");
    host.harness.behavior.runService("app");
    const data = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 5 }) });
    const text = [...data].map(([k, v]) => `${k}=${v}`).sort().join("\n");
    data.set("hash", createHmac("sha256", createHmac("sha256", "WebAppData").update("1:x").digest()).update(text).digest("hex"));
    const post = (path: string, body: any) => fetch(`http://127.0.0.1:${port}/api/${path}`, { method: "POST", headers: { "x-init-data": String(data), "content-type": "image/png" }, body });
    for (let i = 0; i < 100 && !(await post("state", "{}").then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 50));
    for (const general of ["Смотри", ""]) {
      const id = `file-of-this-test-${general.length}`;
      assert.equal((await post(`attach?thread=thr_app&id=${id}&name=a.png`, "abc")).status, 200);
      assert.equal((await post("send", JSON.stringify({ board: "thr_app", answers: [], general, files: [id] }))).status, 200);
    }
    assert.deepEqual(sent.map((s) => s.input), [[{ type: "text", mentions: [], text: "Смотри" }, kept], [kept]]);
  } finally {
    await host.harness.lifecycle.dispose();
    delete process.env.THREADBOARD_TELEGRAM;
    telegram.closeAllConnections();
    telegram.close();
  }
});

test("a thread begun from the mini app: its agent gets the rules while bb still makes it, and it has a board at once", async () => {
  const telegram = createServer((req, res) => void setTimeout(() => res.end(JSON.stringify({ ok: true, result: req.url!.endsWith("getUpdates") ? [] : { id: 7, username: "b" } })), 20));
  await new Promise<void>((resolve) => telegram.listen(0, "127.0.0.1", resolve));
  process.env.THREADBOARD_TELEGRAM = `http://127.0.0.1:${(telegram.address() as any).port}`;
  const port = 34_000 + (process.pid % 700), spawned: any[] = [];
  let during: unknown[] = [], rules: any;
  const made = makeThreadResponse({ id: "thr_born", title: null, titleFallback: "Проверь биржу", parentThreadId: null, visibility: "visible" } as any);
  const host = createFakePluginHost({ pluginId: "threadboard", settings: { appPort: String(port), botToken: "1:x", newThreads: false }, sdk: { threads: { get: async () => made, list: async () => [], events: { list: async () => [] },
    spawn: async (args: object) => { spawned.push(args); during = [rules({ threadId: "thr_born", projectId: "proj_1" }), rules({ threadId: "thr_else", projectId: "proj_2" })]; return made; } } } as any });
  const contribute = host.bb.agents.contributeInstructions.bind(host.bb.agents);
  host.bb.agents.contributeInstructions = (fn: any) => { rules = fn; contribute(fn); };
  try {
    await plugin(host.bb);
    await host.bb.storage.kv.set("owner", { id: 5 });
    host.harness.behavior.runService("telegram");
    host.harness.behavior.runService("app");
    const data = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 5 }) });
    const text = [...data].map(([k, v]) => `${k}=${v}`).sort().join("\n");
    data.set("hash", createHmac("sha256", createHmac("sha256", "WebAppData").update("1:x").digest()).update(text).digest("hex"));
    const post = (path: string, body: object) => fetch(`http://127.0.0.1:${port}/api/${path}`, { method: "POST", headers: { "x-init-data": String(data) }, body: JSON.stringify(body) });
    for (let i = 0; i < 100 && !(await post("state", {}).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 50));
    const reply: any = await (await post("create", { key: "k", project: "proj_1", text: "Проверь биржу" })).json();
    assert.equal(reply.result.id, "thr_born");
    assert.ok(reply.boards.some((b: any) => b.id === "thr_born" && b.title));
    assert.deepEqual(spawned, [{ projectId: "proj_1", origin: "app", environment: { type: "project-default" }, input: [{ type: "text", mentions: [], text: "Проверь биржу" }] }]);
    assert.match(String(during[0]), /threadboard/);
    assert.equal(during[1], null);
    assert.equal(rules({ threadId: "thr_else", projectId: "proj_1" }), null);
  } finally {
    await host.harness.lifecycle.dispose();
    delete process.env.THREADBOARD_TELEGRAM;
    telegram.closeAllConnections();
    telegram.close();
  }
});

test("newThreads off: a new thread gets no board", async () => {
  const host = createFakePluginHost({ pluginId: "threadboard", sdk: { threads: { get: async () => null } } as any });
  const define = host.bb.settings.define.bind(host.bb.settings);
  host.bb.settings.define = ((schema: Parameters<typeof define>[0]) => {
    const handle = define(schema);
    return { ...handle, get: async () => ({ ...(await handle.get()), newThreads: false }) };
  }) as typeof host.bb.settings.define;
  await plugin(host.bb);
  await host.harness.behavior.emitThreadEvent("thread.created", { thread: makeThreadResponse({ id: "thr_off", title: "Off", parentThreadId: null, visibility: "visible", originPluginId: null } as any) } as any);
  assert.equal(createStore(dir).has("thr_off"), false);
  await host.harness.lifecycle.dispose();
});

test("without a bot token nothing of Telegram runs, and the board still works", async () => {
  const calls: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    calls.push(String(input));
    throw new Error("no network");
  }) as typeof fetch;
  // Not the usual port: the plugin may run on this machine already.
  const port = 32_000 + (process.pid % 700);
  const host = createFakePluginHost({ pluginId: "threadboard", settings: { appPort: String(port) }, sdk: { threads: { get: async () => null, update: async () => {}, archive: async () => {}, unarchive: async () => {}, send: async () => ({}) } } as any });
  try {
    await plugin(host.bb);
    host.harness.behavior.runService("telegram");
    host.harness.behavior.runService("app");
    host.harness.behavior.runService("api");
    host.harness.behavior.runService("watch");
    await host.harness.behavior.emitThreadEvent("thread.created", { thread: makeThreadResponse({ id: "thr_quiet", title: "Quiet", parentThreadId: null, visibility: "visible", originPluginId: null } as any) } as any);
    assert.equal(createStore(dir).has("thr_quiet"), true);
    const listed = await host.harness.behavior.callRpc("boards", {});
    assert.equal((listed as { threadId: string }[]).some((b) => b.threadId === "thr_quiet"), true);
    await new Promise((r) => setTimeout(r, 400));
    assert.deepEqual(calls, []);
    await new Promise((resolve, reject) => {
      const socket = connect(port, "127.0.0.1");
      socket.once("connect", () => { socket.destroy(); reject(new Error("the app port is open")); });
      socket.once("error", () => { socket.destroy(); resolve(undefined); });
    });
    const status = await host.harness.behavior.runCli(["status"]);
    assert.equal(status.exitCode, 0);
    assert.match(status.stdout, /BotFather/);
    assert.match(status.stdout, /Bot token/);
    assert.doesNotMatch(status.stdout, /api key file/);
  } finally {
    globalThis.fetch = original;
    await host.harness.lifecycle.dispose();
  }
});
