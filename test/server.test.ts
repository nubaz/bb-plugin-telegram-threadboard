import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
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

test("files go to the agent with the words, or alone", async () => {
  const sent: any[] = [];
  const host = createFakePluginHost({ pluginId: "threadboard", sdk: { threads: { get: async () => null, send: async (args: object) => void sent.push(args) } } as any });
  await plugin(host.bb);
  await host.harness.behavior.emitThreadEvent("thread.created", { thread: makeThreadResponse({ id: "thr_files", title: "Files", parentThreadId: null, visibility: "visible", originPluginId: null } as any) } as any);
  const files = [{ type: "localImage", path: "/kept/a.png", name: "a.png", mimeType: "image/png", sizeBytes: 3 }];
  const send = (over: object) => host.harness.behavior.callRpc("send", { threadId: "thr_files", answers: [], ...over });
  await send({ general: "Смотри", files });
  await send({ files });
  await send({});
  assert.deepEqual(sent.map((s) => s.input), [[{ type: "text", mentions: [], text: "Смотри" }, ...files], files]);
  await host.harness.lifecycle.dispose();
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
