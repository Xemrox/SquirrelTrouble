// Mutation test of a TypeScript module of the mod. Start it with `pnpm run test:mutation src/scripts/<path>.ts`.
//
// 1. One build holds all changes of the module, see instrument.ts.
// 2. All tests run on this build while no change is on. This must give the same result as the normal build, and it shows which
//    tests reach which change.
// 3. Each change gets a game of its own, in which it is on from the start. Only the tests that reach it run there.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import { transpileProject } from "typescript-to-lua";
import { build, compile, type Folders } from "../build-mod.ts";
import { findProblem, testChange, type Play, type Verdict } from "./changes.ts";
import { play, type Game, type Setup } from "./game.ts";
import { instrument, type Change, type Instrumented } from "./instrument.ts";
import { findChange, luaSwitch } from "./lua-switch.ts";

const ROOT = path.join(import.meta.dirname, "../..");
/** Everything that the builds read. */
const INPUTS = ["src", "squirrel_madness", "tsconfig.base.json"];
// In all stages of the game that can load a module.
const STAGES = [
  "settings",
  "settings-updates",
  "settings-final-fixes",
  "data",
  "data-updates",
  "data-final-fixes",
  "control",
];
const SUITE_SECONDS = 1200;

export type TestedChange = Change & { status: Verdict["status"]; statusReason: string };

export interface Measured {
  source: string;
  mutants: TestedChange[];
}

interface Options {
  factorio: string;
  workers: number;
  signal: AbortSignal;
  log: (message: string) => void;
}

const describe = (diagnostic: ts.Diagnostic): string =>
  ts.formatDiagnostic(diagnostic, {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => ROOT,
    getNewLine: () => "\n",
  });

/**
 * Translates the TypeScript code again, with all changes of the module, into a built mod. Returns the changes that TypeScriptToLua
 * cannot translate, with its reason. The mod is without them.
 */
export function buildChanges(
  source: string,
  mod: string,
  module: string,
  { changes, write }: Instrumented,
): Map<string, string> {
  const leftOut = new Map<string, string>();
  for (;;) {
    fs.writeFileSync(module, write(new Set(leftOut.keys())));
    const { diagnostics } = transpileProject(path.join(source, "tsconfig.json"), {
      outDir: mod,
      // Otherwise a warning, for example about a condition that is always true in Lua, keeps the compiler from writing any file.
      noEmitOnError: false,
      sourceMapTraceback: true,
      // Without the plugin of the normal build, because it only moves operands to other lines.
      luaPlugins: [{ plugin: luaSwitch }],
    });
    const errors = diagnostics.filter(({ category }) => category === ts.DiagnosticCategory.Error);
    if (errors.length === 0) break;
    const known = leftOut.size;
    for (const error of errors) {
      const isHere = error.file && path.resolve(error.file.fileName) === path.resolve(module);
      const id = isHere ? findChange(error.file!, error.start ?? 0) : undefined;
      if (id !== undefined) leftOut.set(id, ts.flattenDiagnosticMessageText(error.messageText, " "));
    }
    if (leftOut.size === known) {
      throw new Error(
        `The build with the changes failed, but not because of a single change:\n${errors.map(describe).join("")}`,
      );
    }
  }
  const lua = path.join(mod, path.relative(source, module).replace(/\.ts$/, ".lua"));
  if (changes.length > leftOut.size && !fs.readFileSync(lua, "utf8").includes("mutation_active(")) {
    throw new Error(`The build does not contain the changes: ${lua}`);
  }
  return leftOut;
}

/** Puts switch.lua into a built mod, so that it runs before all other code. */
function addSwitch(mod: string): void {
  fs.copyFileSync(path.join(import.meta.dirname, "switch.lua"), path.join(mod, "scripts/mutation_switch.lua"));
  for (const stage of STAGES.map((name) => path.join(mod, `${name}.lua`)).filter((file) => fs.existsSync(file))) {
    fs.writeFileSync(stage, `require("scripts.mutation_switch")\n${fs.readFileSync(stage, "utf8")}`);
  }
}

/** Lets FactorioTest create a data directory with everything except our mod. */
async function createData(factorio: string, folder: string, mod: string, signal: AbortSignal): Promise<string> {
  const data = path.join(folder, "data");
  const mods = path.join(data, "mods");
  fs.mkdirSync(mods, { recursive: true });
  const library = path.join(ROOT, "tools/factorio-test");
  for (const name of fs.readdirSync(library).filter((entry) => entry.endsWith(".zip"))) {
    fs.copyFileSync(path.join(library, name), path.join(mods, name));
  }
  const args = [
    path.join(ROOT, "node_modules/factorio-test-cli/cli.js"),
    "run",
    "--factorio-path",
    factorio,
    "--data-directory",
    data,
    "--mod-path",
    mod,
    "--no-output-file",
    "no test has this name",
  ];
  let output = "";
  // On a busy computer, Factorio sometimes needs more time than this program gives it.
  for (let attempt = 0; attempt < 5; attempt++) {
    const { status, stdout, stderr, error } = spawnSync(process.execPath, args, { cwd: ROOT, encoding: "utf8" });
    if (error) throw error;
    if (status === 0) {
      // A link to the mod.
      fs.rmSync(path.join(mods, "squirrel_madness"), { recursive: true });
      return data;
    }
    output = stdout + stderr;
    // Node reports a signal only now, for example Ctrl+C, which also stops FactorioTest.
    await setImmediate();
    signal.throwIfAborted();
  }
  throw new Error(`FactorioTest does not start:\n${output}`);
}

/** Runs the task for each item, some of them at the same time. The first error stops the others. */
async function forEach<Item>(
  items: readonly Item[],
  workers: number,
  stop: AbortController,
  task: (item: Item) => Promise<void>,
) {
  const queue = [...items];
  const work = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      stop.signal.throwIfAborted();
      try {
        await task(item);
      } catch (error) {
        stop.abort(error);
      }
    }
  };
  await Promise.allSettled(Array.from({ length: workers }, work));
  stop.signal.throwIfAborted();
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** Returns how to run tests with a change, with limits that fit the tests: they ran before without a change. */
function createPlay(setup: Setup, mod: string, { reading }: Game, signal: AbortSignal): Play {
  return (change, tests) => {
    const selected = tests ?? reading.passed;
    const steps = Math.max(reading.otherSteps, ...selected.map((test) => test.steps));
    const seconds = 60 + (10 * sum(selected.map(({ ms }) => ms))) / 1000;
    const run = { mod, switch: { active: change, limit: Math.max(20, 10 * steps) }, seconds };
    return play(setup, { ...run, ...(tests && { tests: tests.map(({ path: name }) => name) }) }, signal);
  };
}

async function measureIn(folder: string, file: string, { factorio, workers, log }: Options, stop: AbortController) {
  // Copies, because somebody can save a file during the run.
  for (const input of INPUTS) fs.cpSync(path.join(ROOT, input), path.join(folder, input), { recursive: true });
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(folder, "node_modules"), "junction");
  const module = path.join(folder, file);
  const source = fs.readFileSync(module, "utf8").replaceAll("\r\n", "\n");
  const instrumented = await instrument(source);
  const typescript = path.join(folder, "src");
  const [normal, changed] = [path.join(folder, "normal"), path.join(folder, "changed")];
  const folders: Folders = { source: typescript, mod: path.join(folder, "squirrel_madness"), output: normal };
  if (build(folders, (draft) => compile(draft, true)) !== 0) throw new Error("The build of the mod failed");
  fs.cpSync(normal, changed, { recursive: true });
  const leftOut = buildChanges(typescript, changed, module, instrumented);
  addSwitch(changed);
  const changes = instrumented.changes.filter(({ id }) => !leftOut.has(id));
  if (leftOut.size > 0) {
    log(
      `${leftOut.size} of ${instrumented.changes.length} changes do not count, because TypeScriptToLua cannot translate them:`,
    );
    for (const { id, location, replacement } of instrumented.changes) {
      if (leftOut.has(id)) log(`  ${file}:${location.start.line} ${JSON.stringify(replacement)}: ${leftOut.get(id)}`);
    }
  }

  const setup: Setup = { factorio, data: await createData(factorio, folder, normal, stop.signal), folder };
  log(`${changes.length} changes. All tests run without a change first.`);
  const suites = new Map<string, Game>();
  await forEach([normal, changed], 2, stop, async (mod) => {
    suites.set(mod, await play(setup, { mod, switch: { record: true }, seconds: SUITE_SECONDS }, stop.signal));
  });
  const first = suites.get(changed)!;
  const problem = findProblem(suites.get(normal)!, first);
  if (problem !== undefined) throw new Error(problem);
  log(`${first.reading.passed.length} tests passed. Now each change runs in its own game.`);

  const run = createPlay(setup, changed, first, stop.signal);
  const testFile = file.replace("src/scripts/", "tests/").replace(/\.ts$/, "_test");
  const verdicts = new Map<string, Verdict>();
  const checked = new Map<string, Promise<boolean>>();
  await forEach(changes, workers, stop, async ({ id }) => {
    verdicts.set(id, await testChange(run, first.reading, id, testFile, checked));
    if (verdicts.size % 50 === 0) log(`${verdicts.size} of ${changes.length} changes tested`);
  });
  const mutants = changes.map((change): TestedChange => {
    const { status, reason } = verdicts.get(change.id)!;
    return { ...change, status, statusReason: reason };
  });
  return { source, mutants };
}

/** Measures one module, for example `src/scripts/util/position.ts`. The signal stops all games. */
export async function measureModule(file: string, options: Options): Promise<Measured> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-"));
  const stop = new AbortController();
  const abort = () => stop.abort(options.signal.reason);
  options.signal.addEventListener("abort", abort);
  try {
    return await measureIn(folder, file, options, stop);
  } finally {
    options.signal.removeEventListener("abort", abort);
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
