import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { mkdir, rmdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

/** Where the folders of new projects are made. */
export const projectsFolder = (setting: string): string => {
  const path = setting.trim().replace(/^~(?=\/|$)/, homedir());
  return path ? resolve(path) : join(homedir(), "projects");
};
/** The same, as it is shown to the user. */
export const shortPath = (path: string): string => (path === homedir() || path.startsWith(`${homedir()}/`) ? `~${path.slice(homedir().length)}` : path);

/** One folder name, in any language: nothing in it can lead to another place. */
export const folderName = (name: string): string =>
  [...name.normalize("NFC").replace(/[\p{C}/\\:*?"<>|]/gu, " ").trim().replace(/\s+/g, "-")].slice(0, 60).join("").replace(/^[.-]+|[.-]+$/g, "");

/**
 * Makes a folder and a project of bb on it. A folder that is there already is taken as it is, and so is its project:
 * a second press after a lost reply does not make a second one.
 */
export async function newProject(sdk: BbPluginApi["sdk"], parent: string, name: string): Promise<{ id: string; existed: boolean }> {
  const folder = folderName(name);
  if (!folder) throw new Error("no name for the folder");
  const path = join(parent, folder);
  // The machine bb runs on, and so this plugin: the folder is made here.
  const hostId = (await sdk.system.config()).primaryHostId;
  if (!hostId) throw new Error("no machine for the folder");
  const there = (await sdk.projects.list({})).find((p) => p.sources.some((s) => s.hostId === hostId && resolve(s.path) === path));
  if (there) return { id: there.id, existed: true };
  await mkdir(parent, { recursive: true });
  const fresh = await mkdir(path).then(() => true, async (error) => {
    if (error.code === "EEXIST" && (await stat(path)).isDirectory()) return false;
    throw error;
  });
  try {
    const shown = name.replace(/\p{C}/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60);
    return { id: (await sdk.projects.create({ name: shown, source: { type: "local_path", hostId, path } })).id, existed: !fresh };
  } catch (error) {
    // Only an empty folder made just now goes again.
    if (fresh) await rmdir(path).catch(() => {});
    throw error;
  }
}
