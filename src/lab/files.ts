import { createHash } from "node:crypto";
import { lstatSync, realpathSync } from "node:fs";
import { cp, mkdir, readdir, readFile, rm } from "node:fs/promises";
import { dirname, join, relative as relativePath, isAbsolute, sep } from "node:path";

/** Resolve a lab path written with forward slashes. Throws when it leaves the root, also through a link. */
export function resolveInside(root: string, relative: string): string {
  const parts = relative.split("/");
  if (!relative || /[\\:\0]/.test(relative) || parts.some(p => p === "" || p === "." || p === "..")) throw new Error(`Invalid lab path: ${JSON.stringify(relative)}`);
  const target = join(root, ...parts);
  let existing = target;
  while (!lstatSync(existing, { throwIfNoEntry: false })) existing = dirname(existing);
  const inside = relativePath(realpathSync(root), realpathSync(existing));
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error(`The path points outside the lab: ${relative}`);
  return target;
}

/** All files below dir, sorted, with forward slashes. Links are refused: they could point outside the lab. */
export async function listFiles(dir: string): Promise<string[]> {
  const walk = async (at: string): Promise<string[]> => {
    const found: string[] = [];
    for (const entry of await readdir(join(dir, at), { withFileTypes: true })) {
      const path = at ? `${at}/${entry.name}` : entry.name;
      if (entry.isDirectory()) found.push(...await walk(path));
      else if (entry.isFile()) found.push(path);
      else throw new Error(`Only regular files are allowed in a lab, not a link: ${path}`);
    }
    return found;
  };
  return (await walk("")).sort();
}

export async function hashBundle(dir: string): Promise<string> {
  const hash = createHash("sha256");
  for (const file of await listFiles(dir)) {
    const content = await readFile(join(dir, file));
    hash.update(`${file}\0${content.length}\0`).update(content);
  }
  return hash.digest("hex");
}

/** Recreate workspace/ from bundle/. tutor/ and lab.json stay out of the learner's way. */
export async function resetWorkspace(labDir: string): Promise<void> {
  const bundle = join(labDir, "bundle"), workspace = join(labDir, "workspace");
  const files = (await listFiles(bundle)).filter(f => f === "compose.yaml" || f.startsWith("files/"));
  await rm(workspace, { recursive: true, force: true });
  await mkdir(join(workspace, "files"), { recursive: true });
  for (const file of files) await cp(join(bundle, file), join(workspace, file), { recursive: true });
}
