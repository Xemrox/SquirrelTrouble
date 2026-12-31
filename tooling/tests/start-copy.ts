// Starts a tool in an empty checkout, for a tool that would delete reports, build the mod or start the game in ours.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";

const ROOT = path.join(import.meta.dirname, "../..");
const TESTS = path.join(ROOT, "tooling/tests");

/** Copies only the tools and their settings, so the checkout has no code of the mod. `prepare` can add files to its parent folder. */
export function startCopy(t: TestContext, tool: string, prepare: (parent: string) => void = () => {}) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "start-copy-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "checkout");
  fs.cpSync(path.join(ROOT, "tooling"), path.join(root, "tooling"), {
    recursive: true,
    filter: (source) => source !== TESTS,
  });
  fs.copyFileSync(path.join(ROOT, "factorio-test.json"), path.join(root, "factorio-test.json"));
  // Windows lets everybody create a junction, but not a symbolic link.
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"), "junction");
  prepare(parent);
  return spawnSync(process.execPath, [tool], {
    cwd: root,
    // The copies write no coverage, which counts only for the original files.
    env: { ...process.env, NODE_V8_COVERAGE: undefined },
    encoding: "utf8",
  });
}
