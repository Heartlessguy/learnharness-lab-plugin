import assert from "node:assert/strict";
import { mkdir, readdir, readFile, rename, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { hashBundle, listFiles, resetWorkspace, resolveInside } from "../src/lab/files.ts";
import { labDir, tempDir } from "./helpers.ts";

test("paths cannot escape", t => {
  const root = tempDir(t);
  for (const p of ["../x", "/etc/passwd", "a/../../x", "C:\\x", "C:/x", "a\\..\\..\\x", "", ".", "a\0b"]) assert.throws(() => resolveInside(root, p), new RegExp("path", "i"), p);
  assert.equal(resolveInside(root, "files/a.txt"), join(root, "files", "a.txt"));
});

test("a link to the outside is refused, also for a file that does not exist yet", async t => {
  const root = tempDir(t), outside = tempDir(t);
  await symlink(outside, join(root, "link"), "junction");
  assert.throws(() => resolveInside(root, "link/secret"), /outside/);
  assert.throws(() => resolveInside(root, "link/new/deep"), /outside/);
  await symlink(join(outside, "gone"), join(root, "dangling"), "junction");
  assert.throws(() => resolveInside(root, "dangling"));
});

test("the workspace never contains tutor/ or lab.json", async t => {
  const dir = labDir(t, "tiny");
  await resetWorkspace(dir);
  assert.deepEqual((await readdir(join(dir, "workspace"))).sort(), ["compose.yaml", "files"]);
});

test("a reset drops what the learner changed and added", async t => {
  const dir = labDir(t, "tiny");
  await resetWorkspace(dir);
  await writeFile(join(dir, "workspace/files/index.html"), "mine");
  await writeFile(join(dir, "workspace/files/new.txt"), "mine");
  await resetWorkspace(dir);
  assert.equal(await readFile(join(dir, "workspace/files/index.html"), "utf8"), "ok\n");
  assert.deepEqual(await readdir(join(dir, "workspace/files")), ["index.html"]);
});

test("the hash follows contents and names", async t => {
  const b = join(labDir(t, "tiny"), "bundle"), a = await hashBundle(b);
  assert.equal(await hashBundle(b), a);
  await rename(join(b, "files/index.html"), join(b, "files/other.html"));
  const renamed = await hashBundle(b);
  assert.notEqual(renamed, a);
  await writeFile(join(b, "files/other.html"), "x");
  assert.notEqual(await hashBundle(b), renamed);
});

test("a bundle with a link is refused", async t => {
  const dir = labDir(t, "tiny"), outside = tempDir(t);
  await mkdir(join(outside, "d"));
  await symlink(join(outside, "d"), join(dir, "bundle/files/link"), "junction");
  await assert.rejects(hashBundle(join(dir, "bundle")), /link/);
  await assert.rejects(resetWorkspace(dir), /link/);
});

test("files are listed with forward slashes", async t => {
  assert.deepEqual(await listFiles(join(labDir(t, "tiny"), "bundle")),
    ["compose.yaml", "files/index.html", "lab.json", "tutor/cause.md", "tutor/index.broken.html", "tutor/index.fixed.html", "tutor/solution.md"]);
});
