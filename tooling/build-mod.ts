// Builds the mod that Factorio loads: `node tooling/build-mod.ts`. With `--watch`, it builds again after each change.
// With `--tests`, stack traces in the game name the lines of the TypeScript code. A release does not need this.
// It copies squirrel_madness/ to dist/, and TypeScriptToLua adds the Lua files that it generates from src/.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const TESTS = "scripts/tests.lua";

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

const listFiles = (folder: string): string[] =>
  fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"))
    .toSorted();

/** The Lua files that TypeScriptToLua writes, relative to the mod. */
export function listGenerated(source: string): string[] {
  return listFiles(source)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
    .map((file) => file.replace(/\.ts$/, ".lua"));
}

/** Starts TypeScriptToLua, and returns its exit code. */
export function compile({ source, output }: Folders, forTests = false): number {
  const tstl = path.join(ROOT, "node_modules/typescript-to-lua/dist/tstl.js");
  const args = [tstl, "-p", path.join(source, "tsconfig.json"), "--outDir", output];
  if (forTests) args.push("--sourceMapTraceback");
  const { status, error } = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (error) throw error;
  return status ?? 1;
}

/** Makes `to` equal to `from`. It writes only the files that differ, because the watch mode of FactorioTest watches `to`. */
function mirror(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(to, { withFileTypes: true })) {
    const wanted = fs.statSync(path.join(from, entry.name), { throwIfNoEntry: false });
    if (wanted?.isDirectory() === entry.isDirectory()) continue;
    fs.rmSync(path.join(to, entry.name), { recursive: true });
  }
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) mirror(source, target);
    else if (!fs.existsSync(target) || !fs.readFileSync(source).equals(fs.readFileSync(target)))
      fs.copyFileSync(source, target);
  }
}

type Compile = (folders: Folders) => number;

/** Returns the exit code. A build that fails does not change the output. Tests replace `start`. */
export function build(folders: Folders = FOLDERS, start: Compile = compile): number {
  const { source, mod, output } = folders;
  const generated = listGenerated(source);
  const twice = generated.filter((file) => fs.existsSync(path.join(mod, file)));
  if (twice.length > 0) {
    console.error(`Error: these files exist in Lua and in TypeScript. Delete the Lua file:\n${twice.join("\n")}`);
    return 1;
  }

  // Beside the output, because the source maps contain relative paths.
  const draft = `${output}.new`;
  fs.rmSync(draft, { recursive: true, force: true });
  try {
    fs.cpSync(mod, draft, { recursive: true });
    const status = start({ ...folders, output: draft });
    if (status !== 0) return status;

    // FactorioTest runs only the files that scripts/tests.lua requires.
    const tests = generated.filter((file) => file.endsWith("_test.lua"));
    const requires = tests.map((file) => `require("${file.slice(0, -".lua".length).replaceAll("/", ".")}")\n`);
    fs.appendFileSync(path.join(draft, TESTS), requires.join(""));
    mirror(draft, output);
    return 0;
  } finally {
    fs.rmSync(draft, { recursive: true, force: true });
  }
}

/** A text that is different after a change to a file in the folder. */
const describeFiles = (folder: string): string =>
  listFiles(folder)
    .map((file) => {
      const stat = fs.statSync(path.join(folder, file), { throwIfNoEntry: false });
      return `${file} ${stat?.mtimeMs} ${stat?.size}`;
    })
    .join("\n");

/**
 * Builds now and after each change. Clear the timer to stop it.
 * It compares the files itself, because on Linux `fs.watch` of Node 22 loses a file that an editor replaces instead of changing it.
 */
export function watch(folders: Folders = FOLDERS, start: Compile = compile, interval = 500): NodeJS.Timeout {
  let last: string | undefined;
  return setInterval(() => {
    try {
      const found = `${describeFiles(folders.source)}\n\n${describeFiles(folders.mod)}`;
      if (found === last) return;
      last = found;
      if (build(folders, start) === 0) console.log("The built mod is up to date.");
      else console.error("Error: the build failed, so the built mod still has the old code.");
    } catch (error) {
      // For example, a file that disappeared during the build. The next change starts a new build.
      console.error(error);
    }
  }, interval);
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  const start: Compile = (folders) => compile(folders, process.argv.includes("--tests"));
  if (process.argv.includes("--watch")) watch(FOLDERS, start);
  else process.exitCode = build(FOLDERS, start);
}
