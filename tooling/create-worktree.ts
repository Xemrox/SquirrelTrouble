// Creates a worktree in which an agent can start at once: `pnpm run worktree <new branch> [start]`. Without a start, it is origin/main.
//
// The worktree is in `../<name of the checkout>-worktrees/<branch>/repo`. Each has a parent folder of its own, because the tests write
// into `../.factorio-test`. A small test at the end shows that everything works.
import { execFileSync, execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isStarted } from "./is-started.ts";

const ROOT = path.join(import.meta.dirname, "..");
const USAGE = "Usage: pnpm run worktree <new branch> [start]";
const SMALL_TEST = "util.position";

/** The tests replace them. */
export interface Steps {
  install: (folder: string) => void;
  test: (folder: string) => void;
}

const STEPS: Steps = {
  // Through a shell, because pnpm is a script on Windows.
  install: (folder) => execSync("pnpm install --frozen-lockfile", { cwd: folder, stdio: "inherit" }),
  test: (folder) =>
    execFileSync(process.execPath, ["tooling/test-factorio.ts", "run", SMALL_TEST], { cwd: folder, stdio: "inherit" }),
};

/** Copies what Git does not hold, and what the tests expect beside the checkout. */
function copyFiles(main: string, folder: string): void {
  const settings = path.join(main, ".env.local");
  if (fs.existsSync(settings)) fs.copyFileSync(settings, path.join(folder, ".env.local"));
  const mods = path.join(folder, "../.factorio-test/mods");
  fs.mkdirSync(mods, { recursive: true });
  const source = path.join(folder, "tools/factorio-test");
  for (const file of fs.readdirSync(source).filter((name) => name.endsWith(".zip"))) {
    fs.copyFileSync(path.join(source, file), path.join(mods, file));
  }
}

/** Returns the folder of the new worktree. */
export function createWorktree(
  [branch, start = "origin/main", ...others]: string[],
  { install, test }: Steps = STEPS,
  root = ROOT,
): string {
  if (!branch || branch.startsWith("-") || others.length > 0) throw new Error(USAGE);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  // The first one is the main checkout, also when this runs in a worktree.
  const main = git("worktree", "list", "--porcelain").split("\n", 1).join("").replace("worktree ", "");
  const folder = path.join(`${path.resolve(main)}-worktrees`, branch.replaceAll("/", "-"), "repo");
  git("fetch", "origin");
  // Without --no-track, a plain `git push` could go to the main branch.
  git("worktree", "add", "--no-track", "-b", branch, folder, start);
  try {
    copyFiles(main, folder);
    install(folder);
    test(folder);
  } catch (error) {
    throw new Error(`The worktree exists, but does not work yet: ${folder}`, { cause: error });
  }
  return folder;
}

if (isStarted(import.meta)) console.log(`Ready: ${createWorktree(process.argv.slice(2))}`);
