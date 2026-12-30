// Builds the mod, and runs FactorioTest with it on every system: `node tooling/test-factorio.ts run [options] [filter...]`.
// Other tools build through buildMod(), start a run through run(), and find its files in DATA.
// test-mutation.sh starts FactorioTest itself, and judges the end of the game with checkGameEndedWell().
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { findData } from "./check-test-names.ts";
import { runChild, runStoppable } from "./stoppable.ts";

type Sources = Record<string, string>;

const require = createRequire(import.meta.url);
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the scripts have no types
const { findLateRequires, printFindings, readMod } = require("../scripts/check-lua-rules.js") as {
  findLateRequires: (sources: Sources) => object[];
  printFindings: (findings: object[]) => void;
  readMod: () => Sources;
};

const ROOT = path.join(import.meta.dirname, "..");
export const DATA = findData(ROOT);
const CLI = "node_modules/factorio-test-cli/cli.js";
const BUILD = ["tooling/build-mod.ts", "--tests"];
export const BUILT_MOD = "./dist/squirrel_madness";
const WINDOWS_NODE = "/mnt/c/Program Files/nodejs";

interface System {
  platform: string;
  release: string;
}

/** The tests replace them. They stand for the system and for everything outside of this file. */
export interface Options {
  sources?: Sources;
  env?: NodeJS.ProcessEnv;
  system?: System;
  data?: string;
  spawn?: typeof runChild;
  convertPath?: (file: string) => string;
  linkLogin?: (source: string) => void;
  /** Stops the build and the run, with everything that they started. Then the exit code is 1. */
  signal?: AbortSignal;
}

/** The system variables and .env.local. The file wins, so that a checkout can use its own Factorio. */
export function readEnv(file = path.join(ROOT, ".env.local")): NodeJS.ProcessEnv {
  return { ...process.env, ...(fs.existsSync(file) ? parseEnv(fs.readFileSync(file, "utf8")) : {}) };
}

const currentSystem = (): System => ({ platform: process.platform, release: os.release() });
const isWsl = ({ platform, release }: System) => platform === "linux" && /microsoft/i.test(release);
const toWindowsPath = (file: string) => execFileSync("wslpath", ["-w", file], { encoding: "utf8" }).trim();

/**
 * Returns the Node that builds and that runs FactorioTest, and its variables.
 * In WSL, the Factorio of Windows needs the Node of Windows. It also builds, because the Node of WSL does not see when a
 * program of Windows saves a file.
 */
function chooseNode({ env = readEnv(), system = currentSystem() }: Options): { node: string; env: NodeJS.ProcessEnv } {
  if (!isWsl(system) || !env["FACTORIO_PATH"]?.endsWith(".exe")) return { node: process.execPath, env };
  // The PATH does not always contain it.
  const searched = env["PATH"] ?? "";
  const PATH = searched.includes(WINDOWS_NODE) ? searched : `${searched}:${WINDOWS_NODE}`;
  return { node: "node.exe", env: { ...env, PATH } };
}

/** FACTORIO_PLAYER_DATA names a player-data.json with a Factorio login. factorio-test-cli finds it only in this folder. */
export function linkPlayerData(
  source: string,
  home = os.homedir(),
  symlink: (source: string, link: string) => void = fs.symlinkSync,
): void {
  if (!fs.existsSync(source)) throw new Error(`FACTORIO_PLAYER_DATA does not exist: ${source}`);
  const link = path.join(home, ".factorio/player-data.json");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.rmSync(link, { force: true });
  symlink(source, link);
}

/**
 * Factorio ignores prototype fields that it does not know, for example misspelled ones. factorio-test.json makes it list them
 * in its log; any entry fails the run.
 */
function checkUnusedPrototypeFields(logFile: string): number {
  const log = fs.readFileSync(logFile, "utf8");
  if (!log.includes("Finished checking unused prototype data")) {
    console.error(`Error: no check for unused prototype fields in ${logFile}`);
    return 1;
  }
  const unused = log.match(/Value ROOT.* was not used\./g);
  if (unused) {
    console.log(unused.join("\n"));
    console.error("Error: Factorio does not use the prototype fields above");
    return 1;
  }
  return 0;
}

/** When the game stops after the tests, FactorioTest already has the results and calls the run a success. */
export function checkGameEndedWell(logFile: string): number {
  const log = fs.readFileSync(logFile, "utf8");
  // Only an entry of Factorio itself, not one that a mod wrote with log(). The stack trace shows that the error comes from Lua code.
  const error = log
    .split(/^(?= *\d+\.\d{3} )/m)
    .find((entry) => /^ *\d+\.\d{3} Error /.test(entry) && entry.includes("stack traceback:"));
  // Without a window, Factorio writes that the run passed. This is missing after a crash too. A game with a window does not write it.
  // A log without the arguments of the game is not complete, so it does not show a window either.
  const hasWindow = log.includes(" Program arguments: ") && !/ "--test-(save|scenario)" /.test(log);
  if (hasWindow ? !error : /^ *\d+\.\d{3} Info .*: Test passed at tick /m.test(log)) return 0;
  if (error) console.log(error.trim());
  console.error(
    error
      ? "Error: the error above stopped the game, although the tests ended. For its TypeScript lines, run `pnpm run translate-error`"
      : `Error: the game crashed or was stopped after the tests, see ${logFile}`,
  );
  return 1;
}

/**
 * FactorioTest calls a run in which no test ran a success, for example with a typing mistake in the filter.
 * Without an output file, or after the watch mode, there are no new results to check.
 */
function checkSomeTestPassed(results: string, modifiedBefore: number | undefined): number {
  if (modifiedAt(results) === modifiedBefore) return 0;
  const { summary }: { summary: { passed: number } } = JSON.parse(fs.readFileSync(results, "utf8"));
  if (summary.passed > 0) return 0;
  console.error(
    "Error: no test passed. Does the filter match the name of a test? It is a Lua pattern, so write `.` for a space.",
  );
  return 1;
}

const modifiedAt = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;

/** Returns the program that starts FactorioTest, and its arguments and variables. */
function prepareRun([subcommand = "", ...args]: readonly string[], options: Options) {
  const { system = currentSystem(), convertPath = toWindowsPath, linkLogin = linkPlayerData } = options;
  const { node, env } = chooseNode(options);
  const leavesWsl = node === "node.exe";
  const login = env["FACTORIO_PLAYER_DATA"];
  if (!leavesWsl && system.platform !== "win32" && login) linkLogin(login);

  // Without a path, factorio-test-cli searches for Factorio.
  const given = env["FACTORIO_PATH"];
  const factorio = leavesWsl && given ? convertPath(given) : given;
  // The path comes first, because an option such as --factorio-args takes all values after it.
  // Not through npx or pnpm: after `pnpm install` on Windows, its launchers start the Node of Windows in WSL.
  return { node, env, args: [CLI, subcommand, ...(factorio ? ["--factorio-path", factorio] : []), ...args] };
}

/** Returns the exit code. */
export async function run(givenArgs: readonly string[], options: Options = {}): Promise<number> {
  const { sources = readMod(), data = DATA, spawn = runChild, signal } = options;
  // Temporary code often starts without a lint run, so the check for this crash runs here too.
  const lateRequires = findLateRequires(sources);
  if (lateRequires.length > 0) {
    printFindings(lateRequires);
    console.error("Error: Factorio was not started, because the require above would crash it");
    return 1;
  }

  const { node, env, args } = prepareRun(givenArgs, options);
  const results = path.join(data, "test-results.json");
  const modifiedBefore = modifiedAt(results);
  const { status, error } = await spawn(node, args, { cwd: ROOT, env, stdio: "inherit" }, signal);
  if (error) throw error;
  // After Ctrl+C in watch mode, FactorioTest calls the run a success, and the log is not complete.
  if (signal?.aborted) return 1;
  if (status !== 0) return status ?? 1;
  const log = path.join(data, "factorio-current.log");
  return checkSomeTestPassed(results, modifiedBefore) || checkGameEndedWell(log) || checkUnusedPrototypeFields(log);
}

const isWatch = (arg: string) => /^(--watch|-\w*w\w*)$/.test(arg);

/** Builds the mod in BUILT_MOD. `args` are more options for the build. Returns the exit code. */
export async function buildMod({ args = [], ...options }: Options & { args?: string[] } = {}): Promise<number> {
  const { spawn = runChild, signal } = options;
  const { node, env } = chooseNode(options);
  const { status, error } = await spawn(node, [...BUILD, ...args], { cwd: ROOT, env, stdio: "inherit" }, signal);
  if (error) throw error;
  // Also when the build still ended well, so that no caller starts a game after the stop.
  if (signal?.aborted) return 1;
  if (status === 0) return 0;
  console.error("Error: no test started, because the build of the mod failed");
  return status ?? 1;
}

/**
 * Builds after each change, until the signal. When something kills this program, the pipe closes, and that stops the builder.
 */
function keepBuilding(options: Options, signal: AbortSignal) {
  const { spawn = runChild } = options;
  const { node, env } = chooseNode(options);
  const args = [...BUILD, "--watch", "--stop-with-parent"];
  return spawn(node, args, { cwd: ROOT, env, stdio: ["pipe", "inherit", "inherit"] }, signal);
}

/** Builds the mod before the run, and in watch mode also after each change. Returns the exit code. */
export async function main([subcommand = "", ...args]: readonly string[], options: Options = {}): Promise<number> {
  const status = await buildMod(options);
  if (status !== 0) return status;

  const testsEnded = new AbortController();
  const builder = args.some(isWatch) ? keepBuilding(options, testsEnded.signal) : undefined;
  try {
    // The path comes first, so that another --mod-path wins.
    return await run([subcommand, "--mod-path", BUILT_MOD, ...args], options);
  } finally {
    testsEnded.abort();
    await builder;
  }
}

// Not with `await`, because the scripts load this file with require().
if (import.meta.main ?? process.argv[1] === import.meta.filename) {
  void runStoppable((signal) => main(process.argv.slice(2), { signal }), "Tests: stopped, no result");
}
