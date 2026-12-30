// Runs tests in one game of its own, beside other games: each one has its own copy of the mod and its own data directory.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { EVENT, OutputReader, type PassedTest, type Reading } from "./output.ts";

const MOD = "squirrel_madness";
const SAVE = path.join(import.meta.dirname, "../../node_modules/factorio-test-cli/headless-save.zip");

export interface Setup {
  factorio: string;
  /** A data directory with the settings and the other mods, without our mod. */
  data: string;
  /** All games of this setup put their files here. */
  folder: string;
}

type Switch = { record: true } | { active: string; limit: number; depth: number };

export interface Run {
  /** The built mod. */
  mod: string;
  /** What switch.lua does in this run. Without it, the mod is the normal build, which has no switch. */
  switch?: Switch;
  /** The paths of the tests to run. Without it, all tests run. */
  tests?: string[];
  /** The last resort against a game that does not end. */
  seconds: number;
}

export interface Game {
  reading: Reading;
  /** It did not end in time. */
  stuck: boolean;
  /** The last lines without the events of the tests, for an error message. */
  output: string;
}

/** Copies a folder without its content: each file is a link, so this takes only some milliseconds. */
export function linkFolder(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) linkFolder(source, target);
    else fs.linkSync(source, target);
  }
}

// A command line can have only about 32,000 characters on Windows.
const MAX_PATTERNS = 16_000;
const escape = (name: string) => name.replaceAll(/[!-/:-@[-`{-~]/g, "%$&");

const toExactPatterns = (tests: readonly string[]) => tests.map((test) => `^${escape(test)}$`);
const fits = (patterns: string[]) => patterns.join("").length <= MAX_PATTERNS;

// `scripts.tests > util.position submodule > copies a position`
const findGroups = (tests: readonly string[]) => [
  ...new Set(tests.map((test) => test.split(" > ").slice(0, 2).join(" > "))),
];

/**
 * Returns Lua patterns that match the tests. When there are too many tests, the patterns match whole groups of tests,
 * so more tests run than necessary.
 */
export function toPatterns(tests: readonly string[]): string[] {
  const exact = toExactPatterns(tests);
  return fits(exact) ? exact : findGroups(tests).map((group) => `^${escape(group)}`);
}

/** Returns all tests that run with the patterns for the given ones. */
export function findSelected(tests: PassedTest[], all: PassedTest[]): PassedTest[] {
  const names = tests.map(({ path: name }) => name);
  if (fits(toExactPatterns(names))) return tests;
  const groups = findGroups(names);
  return all.filter(({ path: name }) => groups.some((group) => name.startsWith(group)));
}

const toLua = (options: Switch) =>
  "record" in options
    ? "return { record = true }\n"
    : `return { active = ${JSON.stringify(options.active)}, limit = ${options.limit}, depth = ${options.depth} }\n`;

function prepare({ data, folder }: Setup, run: Run): string {
  const own = fs.mkdtempSync(path.join(folder, "game-"));
  fs.cpSync(data, own, { recursive: true });
  const config = path.join(own, "config.ini");
  fs.writeFileSync(
    config,
    fs.readFileSync(config, "utf8").replace(/^write-data=.*$/m, () => `write-data=${own}`),
  );
  const mod = path.join(own, "mods", MOD);
  linkFolder(run.mod, mod);
  if (run.switch) fs.writeFileSync(path.join(mod, "scripts/mutation_run.lua"), toLua(run.switch));
  return own;
}

/** Starts the game, and ends it as soon as the result is clear. The signal ends it too, and then this fails. */
export async function play(setup: Setup, run: Run, signal: AbortSignal): Promise<Game> {
  signal.throwIfAborted();
  const own = prepare(setup, run);
  const isChange = run.switch !== undefined && "active" in run.switch;
  const config = { ...(run.tests && { test_pattern: toPatterns(run.tests) }), ...(isChange && { bail: 1 }) };
  const args = [
    "--test-save",
    SAVE,
    "--mod-directory",
    path.join(own, "mods"),
    "--config",
    path.join(own, "config.ini"),
    // Only the switch needs it. Without the switch, tests/coverage.lua would use it to count each line, which takes a minute.
    ...(run.switch ? ["--enable-unsafe-lua-debug-api"] : []),
    "--test-arg",
    `FACTORIO_TEST:${JSON.stringify({ mod: MOD, config })}`,
  ];

  const reader = new OutputReader();
  const { reading } = reader;
  const lines: string[] = [];
  let stuck = false;
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(setup.factorio, args, { stdio: ["ignore", "pipe", "pipe"] });
      // Factorio ignores a polite request while a script runs.
      let isEnded = false;
      const end = () => {
        isEnded = true;
        child.kill("SIGKILL");
      };
      const timer = setTimeout(() => {
        stuck = true;
        end();
      }, run.seconds * 1000);
      signal.addEventListener("abort", end);
      const read = (line: string) => {
        if (!line.startsWith(EVENT)) lines.push(line);
        if (lines.length > 15) lines.shift();
        try {
          reader.add(line);
        } catch (error) {
          reject(new Error(`Cannot read the output of the game: ${line}`, { cause: error }));
          end();
        }
        if (isChange && (reading.endless || reading.failures.length > 0)) end();
      };
      for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on("line", read);
      child.on("error", reject);
      child.on("close", (_, killedBy) => {
        if (killedBy && !isEnded)
          lines.push(`Something else stopped the game with ${killedBy}, for example the system without free memory.`);
        clearTimeout(timer);
        signal.removeEventListener("abort", end);
        resolve();
      });
    });
  } finally {
    fs.rmSync(own, { recursive: true, force: true, maxRetries: 5 });
  }
  signal.throwIfAborted();
  return { reading, stuck, output: lines.join("\n") };
}
