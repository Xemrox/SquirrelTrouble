// Builds the mod that Factorio loads: `node tooling/build-mod.ts`.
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
function compile({ source, output }: Folders): number {
  const tstl = path.join(ROOT, "node_modules/typescript-to-lua/dist/tstl.js");
  const args = [tstl, "-p", path.join(source, "tsconfig.json"), "--outDir", output];
  const { status, error } = spawnSync(process.execPath, args, { stdio: "inherit" });
  if (error) throw error;
  return status ?? 1;
}

/** Returns the exit code. Tests replace `start`. */
export function build(folders: Folders = FOLDERS, start: (folders: Folders) => number = compile): number {
  const { source, mod, output } = folders;
  const generated = listGenerated(source);
  const twice = generated.filter((file) => fs.existsSync(path.join(mod, file)));
  if (twice.length > 0) {
    console.error(`Error: these files exist in Lua and in TypeScript. Delete the Lua file:\n${twice.join("\n")}`);
    return 1;
  }

  // A file that is gone from the sources must not stay in the mod.
  fs.rmSync(output, { recursive: true, force: true });
  fs.cpSync(mod, output, { recursive: true });
  const status = start(folders);
  if (status !== 0) return status;

  // FactorioTest runs only the files that scripts/tests.lua requires.
  const tests = generated.filter((file) => file.endsWith("_test.lua"));
  const requires = tests.map((file) => `require("${file.slice(0, -".lua".length).replaceAll("/", ".")}")\n`);
  fs.appendFileSync(path.join(output, TESTS), requires.join(""));
  return 0;
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) process.exitCode = build();
