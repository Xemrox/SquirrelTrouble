// Builds the mod that Factorio loads: `node tooling/build-mod.ts`. With `--watch`, it builds again after each change.
// With `--stop-with-parent`, watching ends when the program that started it ends.
// With `--tests`, stack traces in the game name the lines of the TypeScript code, and the game can record which lines the tests run.
// A release does not need this.
// With `--branches <folder>`, it builds a mod for the branch coverage into this folder, relative to the root of the repository.
// It copies squirrel_madness/ to dist/, and TypeScriptToLua adds the Lua files that it generates from src/.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { findMigrationProblems } from "./check-migrations.ts";

const ROOT = path.join(import.meta.dirname, "..");
/** The list of the tests. FactorioTest runs only the files that it requires. */
const TESTS = "scripts/tests.lua";
const COVERAGE = "tests/coverage.lua";
const DAY = 24 * 60 * 60 * 1000;

export interface Folders {
  /** The TypeScript code. */
  source: string;
  /** The Lua code that is not ported yet, and all files that are not code. */
  mod: string;
  output: string;
}

export const FOLDERS: Folders = {
  source: path.join(ROOT, "src"),
  mod: path.join(ROOT, "squirrel_madness"),
  output: path.join(ROOT, "dist/squirrel_madness"),
};

export const listFiles = (folder: string): string[] =>
  fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .toSorted();

/** The TypeScript files that contain code, relative to the folder. */
export const listCode = (source: string): string[] =>
  listFiles(source).filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"));

/** The Lua files that TypeScriptToLua writes, relative to the mod. */
export const listGenerated = (source: string): string[] =>
  listCode(source).map((file) => file.replace(/\.ts$/, ".lua"));

/** Starts TypeScriptToLua, and returns its exit code. */
export function compile({ source, output }: Folders, forTests = false, recordBranches = false): number {
  const tstl = path.join(ROOT, "node_modules/typescript-to-lua/dist/tstl.js");
  const args = [tstl, "-p", path.join(source, "tsconfig.json"), "--outDir", output];
  // The line printer also for a release, so that it has the same Lua code as the tests.
  const plugins = ["line-printer.mjs", ...(recordBranches ? ["branch-recorder.mjs"] : [])];
  args.push("--luaPlugins", JSON.stringify(plugins.map((name) => ({ name: path.join(ROOT, "tooling", name) }))));
  if (forTests) args.push("--sourceMapTraceback");
  const { status, error } = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (error) throw error;
  return status ?? 1;
}

/**
 * Makes `to` equal to `from`, and returns whether anything was different.
 * It writes only the files that differ, because the watch mode of FactorioTest watches `to`.
 */
function mirror(from: string, to: string): boolean {
  let changed = fs.mkdirSync(to, { recursive: true }) !== undefined;
  for (const entry of fs.readdirSync(to, { withFileTypes: true })) {
    const wanted = fs.statSync(path.join(from, entry.name), { throwIfNoEntry: false });
    if (wanted?.isDirectory() === entry.isDirectory()) continue;
    fs.rmSync(path.join(to, entry.name), { recursive: true });
    changed = true;
  }
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) {
      changed = mirror(source, target) || changed;
    } else if (!fs.existsSync(target) || !fs.readFileSync(source).equals(fs.readFileSync(target))) {
      fs.copyFileSync(source, target);
      changed = true;
    }
  }
  return changed;
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Mirrors until nothing is different any more. So when several builds write at the same time, the one that writes last
 * compares everything after its last change, and the output is completely its own. This needs no lock, which a killed build
 * would leave behind, and which Windows and WSL would have to share.
 */
function publish(draft: string, output: string): void {
  const end = Date.now() + 30_000;
  for (let pause = 50; ; pause *= 2) {
    try {
      // The second time directly after the first, so that a build needs only a short time alone.
      if (!mirror(draft, output) || !mirror(draft, output)) return;
    } catch (error) {
      // For example, the other build removed a file first, or Windows does not open a file that the other build writes.
      if (Date.now() > end) throw error;
    }
    if (Date.now() > end) throw new Error(`Other builds keep changing ${output}`);
    // Random and longer each time, so that one build soon has enough time alone.
    sleep(Math.random() * pause);
  }
}

/** Creates a folder that only this build uses, and removes those of builds that were killed long ago. */
export function createDraft(output: string): string {
  const [parent, prefix] = [path.dirname(output), `${path.basename(output)}.new`];
  fs.mkdirSync(parent, { recursive: true });
  for (const name of fs.readdirSync(parent).filter((entry) => entry.startsWith(prefix))) {
    const draft = path.join(parent, name);
    const created = fs.statSync(draft, { throwIfNoEntry: false })?.mtimeMs ?? Infinity;
    if (created < Date.now() - DAY) fs.rmSync(draft, { recursive: true, force: true });
  }
  // Beside the output, because the source maps contain relative paths.
  return fs.mkdtempSync(path.join(parent, `${prefix}-`));
}

/** A text that is different after a change to a file in the folder. */
const describeFiles = (folder: string): string =>
  listFiles(folder)
    .map((file) => {
      const stat = fs.statSync(path.join(folder, file), { throwIfNoEntry: false });
      return `${file} ${stat?.mtimeMs} ${stat?.size}`;
    })
    .join("\n");

const describeSources = ({ source, mod }: Folders): string => `${describeFiles(source)}\n\n${describeFiles(mod)}`;

type Compile = (folders: Folders) => number;

/** Writes the list of the tests. With `coverage`, the mod can record which lines they run. */
function registerTests(draft: string, generated: string[], coverage: boolean): void {
  const tests = generated.filter((file) => file.endsWith("_test.lua"));
  if (coverage) {
    // First, so that it sees all tests.
    tests.unshift(COVERAGE);
    fs.mkdirSync(path.join(draft, "tests"), { recursive: true });
    fs.copyFileSync(path.join(import.meta.dirname, "coverage.lua"), path.join(draft, COVERAGE));
  }
  const requires = tests.map((file) => `require("${file.slice(0, -".lua".length).replaceAll("/", ".")}")\n`);
  fs.mkdirSync(path.join(draft, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(draft, TESTS), requires.join(""));
}

/**
 * Returns the exit code. A build that fails does not change the output. Other builds of the same output can run at the same time.
 * With `coverage`, the mod can record which lines the tests run. Tests replace `start`.
 */
export function build(folders: Folders = FOLDERS, start: Compile = compile, coverage = false): number {
  const { source, mod, output } = folders;
  const sources = describeSources(folders);
  const generated = listGenerated(source);
  const twice = generated.filter((file) => fs.existsSync(path.join(mod, file)));
  if (twice.length > 0) {
    console.error(`Error: these files exist in Lua and in TypeScript. Delete the Lua file:\n${twice.join("\n")}`);
    return 1;
  }

  const draft = createDraft(output);
  try {
    fs.cpSync(mod, draft, { recursive: true });
    const status = start({ ...folders, output: draft });
    if (status !== 0) return status;
    // After any warning, TypeScriptToLua writes no file at all, but still succeeds.
    const missing = generated.filter((file) => !fs.existsSync(path.join(draft, file)));
    if (missing.length > 0) {
      // Someone deleted or renamed a TypeScript file since the start of this build.
      if (describeSources(folders) !== sources) return build(folders, start, coverage);
      console.error(
        `Error: the compiler did not write these files. If it shows a warning above, fix that first:\n${missing.join("\n")}`,
      );
      return 1;
    }
    // Here and not before the tests, because no other build changes the draft, and watching goes on after a build that failed.
    const problems = findMigrationProblems(draft);
    if (problems.length > 0) {
      console.error(
        `Error: these migrations would fail in old saves, or the check cannot follow them:\n${problems.join("\n")}`,
      );
      return 1;
    }

    registerTests(draft, generated, coverage);
    publish(draft, output);
  } finally {
    fs.rmSync(draft, { recursive: true, force: true });
  }
  // This build could have replaced a newer one that was faster, so do not leave old code in the output.
  return describeSources(folders) === sources ? 0 : build(folders, start, coverage);
}

/**
 * Builds now and after each change. Clear the timer to stop it.
 * It compares the files itself, because on Linux `fs.watch` of Node 22 loses a file that an editor replaces instead of changing it.
 */
export function watch(
  folders: Folders = FOLDERS,
  start: Compile = compile,
  interval = 500,
  coverage = false,
): NodeJS.Timeout {
  let last: string | undefined;
  return setInterval(() => {
    try {
      const found = describeSources(folders);
      if (found === last) return;
      last = found;
      if (build(folders, start, coverage) === 0) console.log("The built mod is up to date.");
      else console.error("Error: the build failed, so the built mod still has the old code.");
    } catch (error) {
      // For example, a file that disappeared during the build. The next change starts a new build.
      console.error(error);
    }
  }, interval);
}

/**
 * Ends this program together with the one that started it, also when that one is killed. It must start this one with a pipe as input,
 * because every system closes the pipe then. No signal does this: Windows has none, and a killed program cannot send one.
 */
export function stopWithParent(): void {
  process.stdin.on("close", () => process.exit()).resume();
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const { values } = parseArgs({
    options: {
      branches: { type: "string" },
      "stop-with-parent": { type: "boolean" },
      tests: { type: "boolean" },
      watch: { type: "boolean" },
    },
  });
  const { branches, tests } = values;
  const folders = branches === undefined ? FOLDERS : { ...FOLDERS, output: path.join(ROOT, branches) };
  const start: Compile = (draft) => compile(draft, tests, branches !== undefined);
  if (values["stop-with-parent"]) stopWithParent();
  if (values.watch) watch(folders, start, undefined, tests);
  else process.exitCode = build(folders, start, tests);
}
