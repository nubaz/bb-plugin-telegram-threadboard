import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { folderName, newProject, projectsFolder, shortPath } from "../projects.ts";

test("a name becomes one folder and cannot lead elsewhere", () => {
  assert.deepEqual(["Мой сайт", "../../etc", "/etc/passwd", "..", ".ssh", " a\n b ", "x".repeat(99), "😀".repeat(70)].map(folderName),
    ["Мой-сайт", "etc", "etc-passwd", "", "ssh", "a-b", "x".repeat(60), "😀".repeat(60)]);
  assert.deepEqual([projectsFolder(""), projectsFolder(" ~/work "), shortPath(join(homedir(), "projects")), shortPath("/srv/x")], [join(homedir(), "projects"), join(homedir(), "work"), "~/projects", "/srv/x"]);
});

test("a new project: folder and project once, a folder that is there is kept, a refusal leaves nothing behind", async () => {
  const parent = join(mkdtempSync(join(tmpdir(), "projects-")), "deep"), list: any[] = [];
  let refuse = false;
  const sdk = { system: { config: async () => ({ primaryHostId: "h_server" }) },
    projects: { list: async () => list, create: async ({ name, source }: any) => { if (refuse) throw new Error("no"); const p = { id: `proj_${list.length}`, name, sources: [source] }; list.push(p); return p; } } } as any;
  try {
    assert.deepEqual(await newProject(sdk, parent, " Мой  сайт "), { id: "proj_0", existed: false });
    assert.deepEqual(list[0], { id: "proj_0", name: "Мой сайт", sources: [{ type: "local_path", hostId: "h_server", path: join(parent, "Мой-сайт") }] });
    assert.deepEqual(await newProject(sdk, parent, "Мой сайт"), { id: "proj_0", existed: true });
    mkdirSync(join(parent, "old"));
    writeFileSync(join(parent, "old", "a.txt"), "a");
    refuse = true;
    await assert.rejects(newProject(sdk, parent, "old"));
    await assert.rejects(newProject(sdk, parent, "fresh"));
    assert.deepEqual([existsSync(join(parent, "fresh")), readdirSync(join(parent, "old"))], [false, ["a.txt"]]);
    refuse = false;
    assert.deepEqual(await newProject(sdk, parent, "old"), { id: "proj_1", existed: true });
    writeFileSync(join(parent, "file"), "");
    await assert.rejects(newProject(sdk, parent, "file"));
    await assert.rejects(newProject(sdk, parent, ".."));
    assert.equal(list.length, 2);
  } finally {
    rmSync(join(parent, ".."), { recursive: true });
  }
});
