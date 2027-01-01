// Mutation test of TypeScript modules of the mod. Start it with `pnpm run test:mutation src/scripts/<path>.ts`.
//
// 1. One build holds all changes of all modules, see instrument.ts.
// 2. All tests run on this build while no change is on. This must give the same result as the normal build, and it shows which
//    tests reach which change. When the result is different, each half of the modules gets a build and a run of its own, until
//    only the modules that are the reason are left.
// 3. Each change gets a game of its own, in which it is on from the start. Only the tests that reach it run there.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import { LuaLibImportKind, parseConfigFileWithSystem, Transpiler } from "typescript-to-lua";
import { build, compile, type Folders } from "../build-mod.ts";
import linePrinter from "../line-printer.ts";
import { createTester, findProblem, type Play, type Verdict } from "./changes.ts";
import { play, type Game, type Setup } from "./game.ts";
import { instrument, type Change } from "./instrument.ts";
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
  /** The changes that TypeScriptToLua cannot translate. They do not count. */
  leftOut: (Change & { reason: string })[];
}

export interface Options {
  factorio: string;
  workers: number;
  signal: AbortSignal;
  log: (message: string) => void;
  /** Gets the result of each module as soon as it is clear, or the reason why there is none. */
  report: (file: string, result: Measured | Error) => void;
}

const describeChange = (file: string, { location, replacement }: Change) =>
  `${file}:${location.start.line} ${JSON.stringify(replacement)}`;

const toLua = (file: string) => file.replace(/\.ts$/, ".lua");

const describe = (diagnostic: ts.Diagnostic): string =>
  ts.formatDiagnostic(diagnostic, {
    getCanonicalFileName: (name) => name,
    getCurrentDirectory: () => ROOT,
    getNewLine: () => "\n",
  });

/** Everything that starts another program. The tests replace it. */
export interface Programs {
  /** Builds the whole mod without changes, and returns the exit code. */
  build: (folders: Folders) => number;
  factorioTest: (args: string[]) => { status: number | null; stdout: string; stderr: string; error?: Error };
  play: typeof play;
}

const PROGRAMS: Programs = {
  build: (folders) => build(folders, (draft) => compile(draft, true)),
  factorioTest: (args) =>
    spawnSync(process.execPath, [path.join(ROOT, "node_modules/factorio-test-cli/cli.js"), ...args], {
      cwd: ROOT,
      encoding: "utf8",
    }),
  play,
};

/** Node reports a signal only after a program that blocked it, for example Ctrl+C, which stops that program too. */
async function stopAfterSignal(signal: AbortSignal): Promise<void> {
  await setImmediate();
  signal.throwIfAborted();
}

type Write = (leftOut: ReadonlySet<string>) => string;

/**
 * Returns a function that translates one module with all its changes into a folder. All other modules have their normal code
 * meanwhile, because a changed type could give another module other Lua code. So a build with the changes of several modules
 * contains the same code for each of them as a build for this module alone.
 * The function returns the changes that TypeScriptToLua cannot translate, with its reason. The Lua code is without them.
 */
export function createTranslator(source: string, output: string) {
  const { fileNames, options, errors } = parseConfigFileWithSystem(path.join(source, "tsconfig.json"), {
    outDir: output,
    // Otherwise a warning, for example about a condition that is always true in Lua, keeps the compiler from writing any file.
    noEmitOnError: false,
    sourceMapTraceback: true,
    // All helper functions, because a change can need one that no normal code needs.
    luaLibImport: LuaLibImportKind.Require,
    luaPlugins: [{ plugin: linePrinter }, { plugin: luaSwitch }],
  });
  if (errors.length > 0) throw new Error(errors.map(describe).join(""));
  // Reads each file only once for all modules.
  const files = new Map<string, ts.SourceFile | undefined>();
  const host = ts.createCompilerHost(options);
  const read = host.getSourceFile.bind(host);

  /** Translates this code instead of the code in the file. */
  const translate = (module: string, code: string) => {
    host.getSourceFile = (name, version) => {
      if (path.resolve(name) === module) return ts.createSourceFile(name, code, version);
      if (!files.has(name)) files.set(name, read(name, version));
      return files.get(name);
    };
    const program = ts.createProgram(fileNames, options, host);
    const file = program.getSourceFile(module);
    if (!file) throw new Error(`The build of the mod does not contain ${module}`);
    const { diagnostics } = new Transpiler().emit({ program, sourceFiles: [file] });
    return [...ts.getPreEmitDiagnostics(program, file), ...diagnostics].filter(
      ({ category }) => category === ts.DiagnosticCategory.Error,
    );
  };

  return (file: string, changes: readonly Change[], write: Write): Map<string, string> => {
    const module = path.resolve(source, file);
    const leftOut = new Map<string, string>();
    for (;;) {
      const found = translate(module, write(new Set(leftOut.keys())));
      if (found.length === 0) break;
      const known = leftOut.size;
      for (const error of found) {
        const { file: place, start = 0 } = error;
        const id = place && path.resolve(place.fileName) === module ? findChange(place, start) : undefined;
        if (id !== undefined) leftOut.set(id, ts.flattenDiagnosticMessageText(error.messageText, " "));
      }
      if (leftOut.size === known) {
        throw new Error(
          `The build with the changes failed, but not because of a single change:\n${found.map(describe).join("")}`,
        );
      }
    }
    const lua = path.join(output, toLua(file));
    const code = fs.readFileSync(lua, "utf8");
    // Without its condition, a change would count as one that no test reaches.
    const missing = changes.filter(({ id }) => !leftOut.has(id) && !code.includes(`mutation_active("${id}")`));
    if (missing.length > 0) {
      const places = missing.map((change) => `  ${describeChange(file, change)}`).join("\n");
      throw new Error(`The build does not contain ${missing.length} of the changes: ${lua}\n${places}`);
    }
    return leftOut;
  };
}

/** Puts switch.lua into a built mod, so that it runs before all other code. */
function addSwitch(mod: string): void {
  fs.copyFileSync(path.join(import.meta.dirname, "switch.lua"), path.join(mod, "scripts/mutation_switch.lua"));
  for (const stage of STAGES.map((name) => path.join(mod, `${name}.lua`)).filter((file) => fs.existsSync(file))) {
    fs.writeFileSync(stage, `require("scripts.mutation_switch")\n${fs.readFileSync(stage, "utf8")}`);
  }
}

/** Lets FactorioTest create a data directory with everything except our mod. */
export async function createData(
  { factorio, signal }: Pick<Options, "factorio" | "signal">,
  folder: string,
  mod: string,
  factorioTest: Programs["factorioTest"],
): Promise<string> {
  const data = path.join(folder, "data");
  const mods = path.join(data, "mods");
  fs.mkdirSync(mods, { recursive: true });
  const library = path.join(ROOT, "tools/factorio-test");
  for (const name of fs.readdirSync(library).filter((entry) => entry.endsWith(".zip"))) {
    fs.copyFileSync(path.join(library, name), path.join(mods, name));
  }
  const args = ["run", "--factorio-path", factorio, "--data-directory", data, "--mod-path", mod];
  let output = "";
  // On a busy computer, Factorio sometimes needs more time than this program gives it.
  for (let attempt = 0; attempt < 5; attempt++) {
    const { status, stdout, stderr, error } = factorioTest([...args, "--no-output-file", "no test has this name"]);
    if (error) throw error;
    if (status === 0) {
      // A link to the mod.
      fs.rmSync(path.join(mods, "squirrel_madness"), { recursive: true });
      return data;
    }
    output = stdout + stderr;
    await stopAfterSignal(signal);
  }
  throw new Error(`FactorioTest does not start:\n${output}`);
}

/**
 * Runs the task for each item, some of them at the same time, and returns the results in the order of the items. The first error
 * stops the others.
 */
async function forEach<Item, Result>(
  items: readonly Item[],
  workers: number,
  stop: AbortController,
  task: (item: Item) => Promise<Result>,
): Promise<Result[]> {
  const results: Result[] = [];
  const queue = [...items.entries()];
  const work = async () => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      stop.signal.throwIfAborted();
      const [index, item] = next;
      try {
        results[index] = await task(item);
      } catch (error) {
        stop.abort(error);
      }
    }
  };
  await Promise.allSettled(Array.from({ length: workers }, work));
  stop.signal.throwIfAborted();
  return results;
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/**
 * Returns the limits for a run of tests that ran before without a change. The first run counts everything as endless that needs
 * ten times more work. The patient run needs a hundred times more work or time, and at least some seconds.
 */
export function findLimits(steps: number, ms: number, isPatient: boolean) {
  const seconds = ms / 1000;
  if (!isPatient) return { limit: Math.max(20, 10 * steps), depth: 10_000, seconds: 60 + 10 * seconds };
  const patience = Math.max(10 * seconds, Math.min(100 * seconds, 600));
  return { limit: Math.max(3000, 100 * steps), depth: 30_000, seconds: 60 + patience };
}

function createPlay(start: typeof play, setup: Setup, mod: string, { reading }: Game, signal: AbortSignal): Play {
  return (change, tests, isPatient = false) => {
    const selected = tests ?? reading.passed;
    const steps = Math.max(reading.otherSteps, ...selected.map((test) => test.steps));
    const { seconds, ...limits } = findLimits(steps, sum(selected.map(({ ms }) => ms)), isPatient);
    const run = { mod, switch: { active: change, ...limits }, seconds };
    return start(setup, { ...run, ...(tests && { tests: tests.map(({ path: name }) => name) }) }, signal);
  };
}

const toError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)));

interface Module {
  file: string;
  source: string;
  changes: Change[];
  leftOut: Measured["leftOut"];
}

/** Modules whose changes are in the same build. The normal build has none. */
interface Build<Item> {
  modules: Item[];
  mod: string;
}

/** A build, and its run of all tests without a change. */
interface Group<Item = Module> extends Build<Item> {
  first: Game;
}

/**
 * Finds builds that pass the same tests as the normal build while no change is on: one for all modules, or when this fails, one for
 * each half. So a module that breaks a build is alone in the end, and only this module gets no result. `runAll` runs all tests once
 * on each build, and `combine` builds the mod with the changes of the modules.
 */
export async function findGroups<Item extends { file: string }>(
  modules: Item[],
  normal: string,
  combine: (modules: Item[]) => string,
  runAll: (builds: Build<Item>[]) => Promise<Group<Item>[]>,
  { log, report }: Pick<Options, "log" | "report">,
): Promise<Group<Item>[]> {
  const found: Group<Item>[] = [];
  let expected: Game | undefined;
  const createBuild = (group: Item[]): Build<Item> => ({ modules: group, mod: combine(group) });
  // The first run also plays the normal build, before the other one.
  let builds: Build<Item>[] = [{ modules: [], mod: normal }, createBuild(modules)];
  while (builds.length > 0) {
    const next = [];
    for (const played of await runAll(builds)) {
      const { modules: group, first } = played;
      const isNormal = expected === undefined;
      expected ??= first;
      const problem = findProblem(expected, first);
      if (isNormal) {
        if (problem !== undefined) throw new Error(problem);
      } else if (problem === undefined) {
        found.push(played);
      } else if (group.length === 1) {
        for (const { file } of group) report(file, new Error(problem));
      } else {
        const names = group.map(({ file }) => `  ${file}`).join("\n");
        log(`These modules do not work in one build, so each half of them gets its own:\n${names}\n${problem}`);
        const half = Math.ceil(group.length / 2);
        next.push(group.slice(0, half), group.slice(half));
      }
    }
    builds = next.map(createBuild);
  }
  return found;
}

type TestChange = (change: string) => Promise<Verdict>;

/** Returns a task for each change of a module. The last one reports the result, and the first error replaces it. */
function createTasks(
  { file, source, changes, leftOut }: Module,
  testChange: TestChange,
  report: Options["report"],
  signal: AbortSignal,
  countTested: () => void,
): (() => Promise<void>)[] {
  // In the order of the changes, although some end earlier than others.
  const mutants: TestedChange[] = [];
  let open = changes.length;
  let isBroken = false;
  const finish = () => report(file, { source, mutants, leftOut });
  const fail = (change: Change, error: unknown) => {
    if (signal.aborted) throw error;
    // The other modules still get their results.
    if (!isBroken) {
      report(file, new Error(`${describeChange(file, change)}: ${toError(error).message}`, { cause: error }));
    }
    isBroken = true;
  };
  const run = async (change: Change, index: number) => {
    if (isBroken) return;
    try {
      const { status, reason } = await testChange(change.id);
      mutants[index] = { ...change, status, statusReason: reason };
    } catch (error) {
      fail(change, error);
      return;
    }
    countTested();
    open -= 1;
    if (open === 0) finish();
  };
  if (changes.length === 0) finish();
  return changes.map((change, index) => () => run(change, index));
}

const countChanges = (modules: Module[]) => sum(modules.map(({ changes }) => changes.length));

/** Tests all changes, those of all modules in one queue, so that no worker waits for the last change of a module. */
export async function testChanges(
  groups: Group[],
  createTest: (group: Group, testFile: string) => TestChange,
  { workers, log, report }: Pick<Options, "workers" | "log" | "report">,
  stop: AbortController,
): Promise<void> {
  const total = countChanges(groups.flatMap(({ modules }) => modules));
  let tested = 0;
  const countTested = () => {
    if (++tested % 50 === 0) log(`${tested} of ${total} changes tested`);
  };
  const tasks = groups.flatMap((group) =>
    group.modules.flatMap((module) => {
      const testFile = module.file.replace("src/scripts/", "tests/").replace(/\.ts$/, "_test");
      return createTasks(module, createTest(group, testFile), report, stop.signal, countTested);
    }),
  );
  await forEach(tasks, workers, stop, (task) => task());
}

/** Copies everything that the builds read, because somebody can save a file during the run. Returns the folders of the normal build. */
function copyInputs(root: string, folder: string): Folders {
  for (const input of INPUTS) fs.cpSync(path.join(root, input), path.join(folder, input), { recursive: true });
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(folder, "node_modules"), "junction");
  return {
    source: path.join(folder, "src"),
    mod: path.join(folder, "squirrel_madness"),
    output: path.join(folder, "normal"),
  };
}

type Translate = ReturnType<typeof createTranslator>;

/** Translates one module with its changes. `prefix` makes their ids different from those of the other modules. */
export async function translateModule(
  folder: string,
  file: string,
  prefix: string,
  translate: Translate,
  log: Options["log"],
): Promise<Module> {
  const source = fs.readFileSync(path.join(folder, file), "utf8").replaceAll("\r\n", "\n");
  const { changes, write } = await instrument(source, prefix);
  const reasons = translate(path.relative("src", file), changes, write);
  const leftOut = changes.flatMap((change) => {
    const reason = reasons.get(change.id);
    return reason === undefined ? [] : [{ ...change, reason }];
  });
  if (leftOut.length > 0) {
    log(`${leftOut.length} of ${changes.length} changes do not count, because TypeScriptToLua cannot translate them:`);
    for (const change of leftOut) log(`  ${describeChange(file, change)}: ${change.reason}`);
  }
  return { file, source, changes: changes.filter(({ id }) => !reasons.has(id)), leftOut };
}

/** Translates each module. One that does not work gets no result, and the others go on. */
async function translateModules(
  folder: string,
  files: string[],
  translate: Translate,
  { log, report }: Options,
  signal: AbortSignal,
): Promise<Module[]> {
  const modules: Module[] = [];
  for (const [index, file] of files.entries()) {
    await stopAfterSignal(signal);
    try {
      modules.push(await translateModule(folder, file, `${index}:`, translate, log));
    } catch (error) {
      report(file, toError(error));
    }
  }
  return modules;
}

/** Creates a mod with the changes of these modules, and with the normal code of all others. */
function combineModules(folder: string, normal: string, translated: string, modules: Module[]): string {
  const mod = fs.mkdtempSync(path.join(folder, "changed-"));
  fs.cpSync(normal, mod, { recursive: true });
  for (const file of ["lualib_bundle.lua", ...modules.map((module) => toLua(path.relative("src", module.file)))]) {
    fs.copyFileSync(path.join(translated, file), path.join(mod, file));
  }
  addSwitch(mod);
  return mod;
}

async function measureIn(
  folder: string,
  files: string[],
  options: Options,
  stop: AbortController,
  root: string,
  programs: Programs,
): Promise<void> {
  const { factorio, log } = options;
  const folders = copyInputs(root, folder);
  const normal = folders.output;
  const status = programs.build(folders);
  await stopAfterSignal(stop.signal);
  if (status !== 0) throw new Error("The build of the mod failed");

  const translated = path.join(folder, "translated");
  const translate = createTranslator(folders.source, translated);
  const modules = await translateModules(folder, files, translate, options, stop.signal);
  if (modules.length === 0) return;

  const data = await createData({ factorio, signal: stop.signal }, folder, normal, programs.factorioTest);
  const setup: Setup = { factorio, data, folder };
  const runAll = (builds: Build<Module>[]) =>
    forEach(builds, 2, stop, async (item) => {
      const { mod } = item;
      const run = { mod, seconds: SUITE_SECONDS, ...(mod !== normal && { switch: { record: true } as const }) };
      return { ...item, first: await programs.play(setup, run, stop.signal) };
    });
  log(`${countChanges(modules)} changes in ${modules.length} modules. All tests run without a change first.`);
  const combineGroup = (group: Module[]) => combineModules(folder, normal, translated, group);
  const groups = await findGroups(modules, normal, combineGroup, runAll, options);
  const [group] = groups;
  if (!group) return;
  log(`${group.first.reading.passed.length} tests passed. Now each change runs in its own game.`);
  const createTest = ({ mod, first }: Group, testFile: string) =>
    createTester(createPlay(programs.play, setup, mod, first, stop.signal), first.reading, testFile);
  await testChanges(groups, createTest, options, stop);
}

const PREFIX = "squirrel-mutation-";
const DAY = 24 * 60 * 60 * 1000;

/** Creates a folder that only this run uses, and removes those of runs that were killed long ago. */
export function createFolder(parent = os.tmpdir()): string {
  for (const name of fs.readdirSync(parent).filter((entry) => entry.startsWith(PREFIX))) {
    const folder = path.join(parent, name);
    const changed = fs.statSync(folder, { throwIfNoEntry: false })?.mtimeMs ?? Infinity;
    if (changed < Date.now() - DAY) fs.rmSync(folder, { recursive: true, force: true });
  }
  return fs.mkdtempSync(path.join(parent, PREFIX));
}

/**
 * Measures modules, for example `src/scripts/util/position.ts`. The signal stops all games. An error counts for all modules.
 * `root` is the folder with the code of the mod.
 */
export async function measureModules(
  files: string[],
  options: Options,
  root = ROOT,
  programs: Programs = PROGRAMS,
): Promise<void> {
  const folder = createFolder();
  const stop = new AbortController();
  const abort = () => stop.abort(options.signal.reason);
  options.signal.addEventListener("abort", abort);
  try {
    await measureIn(folder, files, options, stop, root, programs);
  } finally {
    options.signal.removeEventListener("abort", abort);
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}
