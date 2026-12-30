import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { OutputReader } from "../mutation/output.ts";
import { linkFolder, play, toPatterns, type Game, type Run } from "../mutation/game.ts";
import {
  createTranslator,
  createFolder as createRunFolder,
  findGroups,
  findLimits,
  testChanges,
  type Measured,
} from "../mutation/measure.ts";

const ROOT = path.join(import.meta.dirname, "../..");

function createFolder(t: TestContext): string {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

const write = (file: string, content: string, mode?: number) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, { mode });
};

/** A small mod with two modules. */
function createMod(t: TestContext) {
  const root = createFolder(t);
  for (const file of ["tsconfig.base.json", "src/tsconfig.json"]) {
    write(path.join(root, file), fs.readFileSync(path.join(ROOT, file), "utf8"));
  }
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"), "junction");
  write(path.join(root, "src/scripts/a.ts"), "export const name = () => 'a';");
  write(path.join(root, "src/scripts/b.ts"), 'import { name } from "./a";\nexport const twice = name() + name();');
  const mod = path.join(root, "mod");
  const translate = createTranslator(path.join(root, "src"), mod);
  return {
    build: (code: string, file = "a") => {
      const { changes, write: writeCode } = instrumented(code);
      return translate(`scripts/${file}.ts`, changes, writeCode);
    },
    mod,
    read: (file = "a") => fs.readFileSync(path.join(mod, `scripts/${file}.lua`), "utf8"),
  };
}

// TypeScriptToLua knows no regular expressions.
const BAD =
  'export const a = (__changes("0", 1, "1", /x/, "2", 3), 4);\nif (false) { __change("3"); print(/y/); } else { print(5); }';
const CHANGE = {
  mutatorName: "",
  replacement: "",
  location: { start: { line: 1, column: 1 }, end: { line: 1, column: 1 } },
};
const instrumented = (code: string) => ({
  changes: ["0", "1", "2", "3"].map((id) => ({ ...CHANGE, id })),
  write: (leftOut: ReadonlySet<string>) => {
    let result = `// @ts-nocheck\n${code}`;
    if (leftOut.has("1")) result = result.replace('"1", /x/, ', "");
    if (leftOut.has("3")) result = result.replace("print(/y/);", "");
    return result;
  },
});

test("a change that TypeScriptToLua cannot translate is left out, with the reason", (t) => {
  const { build, read } = createMod(t);
  const leftOut = build(BAD);
  assert.deepEqual([...leftOut.keys()].toSorted(), ["1", "3"]);
  assert.match(leftOut.get("1")!, /RegularExpressionLiteral/);
  assert.match(read(), /mutation_active\("2"\)[^]*mutation_active\("0"\)/);
});

test("a change with a warning of the compiler is in the build", (t) => {
  const { build, read } = createMod(t);
  const code = 'export function f(count: number) { if ((__changes("0", count), count > 0)) { return 1; } return 2; }';
  assert.deepEqual(
    [...build(code + "\nexport const g = (count: number) => { if (count) { return 1; } return 2; };")],
    [],
  );
  assert.match(read(), /mutation_active\("0"\)/);
});

test("a build without the changes stops the command", (t) => {
  assert.throws(() => createMod(t).build("export const a = 1;"), /does not contain the changes/);
});

test("an error outside of the changes stops the command", (t) => {
  const { build } = createMod(t);
  assert.throws(() => build("export const a = /x/;"), /not because of a single change[^]*a\.ts/);
});

test("the code with the changes gets a line for each operand, like the normal build", (t) => {
  const { build, read } = createMod(t);
  build('export const f = (a: boolean, b: boolean) => a &&\n  (__changes("0", !b), b);');
  assert.match(read(), /a and\n/);
});

test("each module is translated beside the normal code of the others, so it has the same Lua code as alone", async (t) => {
  // With this change of the type in a.ts, the `+` in b.ts would add numbers.
  const [first, second] = ['export const name = () => (__changes("0", 1), 2);', 'import { name } from "./a";\n'];
  const code = `${second}export const twice = (__changes("1", 1), name() + name());`;
  const [both, alone] = [createMod(t), createMod(t)];
  both.build(first);
  assert.equal(fs.existsSync(path.join(both.mod, "scripts/b.lua")), false);
  both.build(code, "b");
  alone.build(code, "b");
  assert.match(both.read("b"), /name\(\) \.\. .*name\(\)/);
  assert.equal(both.read("b"), alone.read("b"));
});

test("the changes can use each helper function of TypeScriptToLua", (t) => {
  const { build, mod } = createMod(t);
  build('export const a = (list: number[]) => (__changes("0", list.reverse()), list);');
  const library = fs.readFileSync(path.join(mod, "lualib_bundle.lua"), "utf8");
  for (const name of ["__TS__ArrayReverse", "__TS__ArraySort"]) assert.ok(library.includes(name), name);
});

test("a module that is not part of the mod is an error", (t) => {
  assert.throws(() => createMod(t).build("export const a = 1;", "missing"), /does not contain .*missing\.ts/);
});

const moduleOf = (name: string, count: number) => ({
  file: `src/scripts/${name}.ts`,
  source: "",
  changes: Array.from({ length: count }, (_, index) => ({ ...CHANGE, id: `${name}:${index}` })),
  leftOut: [],
});

const describeResult = (result: Measured | Error) =>
  result instanceof Error ? result.message : result.mutants.map(({ statusReason }) => statusReason).join();

/** Tests the changes of three modules in two builds. */
async function testAll(task: (change: string) => Promise<void>, stop = new AbortController()) {
  const first: Game = { reading: new OutputReader().reading, stuck: false, output: "" };
  const groups = [
    { modules: [moduleOf("a", 2), moduleOf("none", 0)], mod: "1", first },
    { modules: [moduleOf("b", 3)], mod: "2", first },
  ];
  const results: string[] = [];
  const createTest =
    ({ mod }: { mod: string }, testFile: string) =>
    async (change: string) => {
      await task(change);
      return { status: "Killed", reason: `${mod} ${testFile} ${change}` } as const;
    };
  const report = (file: string, result: Measured | Error) => results.push(`${file} ${describeResult(result)}`);
  await testChanges(groups, createTest, { workers: 4, log: () => {}, report }, stop);
  return results;
}

test("the changes of all modules share the workers, and each module gets its own verdicts", async () => {
  let running = 0;
  let most = 0;
  const results = await testAll(async () => {
    most = Math.max(most, ++running);
    await setTimeout(10);
    running--;
  });
  assert.equal(most, 4);
  assert.deepEqual(results.toSorted(), [
    "src/scripts/a.ts 1 tests/a_test a:0,1 tests/a_test a:1",
    "src/scripts/b.ts 2 tests/b_test b:0,2 tests/b_test b:1,2 tests/b_test b:2",
    "src/scripts/none.ts ",
  ]);
});

test("a change without a clear result is an error of its module only, which is reported once", async () => {
  const results = await testAll(async (change) => {
    if (change.startsWith("a")) throw new Error("no memory");
  });
  assert.deepEqual(results.toSorted(), [
    'src/scripts/a.ts src/scripts/a.ts:1 "": no memory',
    "src/scripts/b.ts 2 tests/b_test b:0,2 tests/b_test b:1,2 tests/b_test b:2",
    "src/scripts/none.ts ",
  ]);
});

test("a signal stops the changes, and is not an error of a module", async () => {
  const stop = new AbortController();
  const run = testAll(async () => {
    stop.abort(new Error("Stopped by SIGINT"));
    stop.signal.throwIfAborted();
  }, stop);
  await assert.rejects(run, /Stopped by SIGINT/);
});

/** Searches the builds that work. The build of a group has the names of its modules, and `isGood` says whether its tests pass. */
async function search(names: string[], isGood: (mod: string) => boolean) {
  const runs: string[][] = [];
  const errors = new Map<string, string>();
  const output: string[] = [];
  const gameOf = (mod: string): Game => {
    const { reading } = new OutputReader();
    const passed = [{ path: "a", file: "", ms: 1, steps: 0 }];
    const failures = isGood(mod) ? [] : [`${mod} is broken`];
    return { reading: { ...reading, passed, failures, finished: isGood(mod) }, stuck: false, output: "" };
  };
  const found = await findGroups(
    names.map((file) => ({ file })),
    "normal",
    (modules) => modules.map(({ file }) => file).join(""),
    async (mods) => {
      runs.push(mods);
      return mods.map(gameOf);
    },
    {
      log: (message) => output.push(message),
      report: (file, result) => errors.set(file, result instanceof Error ? result.message : "a result"),
    },
  );
  const groups = found.map(({ modules, mod }) => {
    assert.equal(modules.map(({ file }) => file).join(""), mod);
    return mod;
  });
  return { groups, runs, errors, output: output.join("\n") };
}

test("all modules share one build and one run of all tests", async () => {
  const { groups, runs, errors, output } = await search(["a", "b", "c"], () => true);
  assert.deepEqual([groups, runs, errors.size, output], [["abc"], [["normal", "abc"]], 0, ""]);
});

test("a module that breaks the shared build is named, and the others still get a build", async () => {
  const { groups, runs, errors, output } = await search(["a", "b", "c", "d", "e"], (mod) => !mod.includes("b"));
  assert.deepEqual(groups, ["de", "c", "a"]);
  assert.deepEqual(runs, [
    ["normal", "abcde"],
    ["abc", "de"],
    ["ab", "c"],
    ["a", "b"],
  ]);
  assert.deepEqual([...errors.keys()], ["b"]);
  assert.match(errors.get("b")!, /1 tests failed on the build with the changes:\n {2}b is broken/);
  assert.match(
    output,
    /^These modules do not work in one build.*:\n {2}a\n {2}b\n {2}c\n {2}d\n {2}e\n.*\n {2}abcde is broken/,
  );
});

test("modules that only break the build together are measured in two builds", async () => {
  const { groups, errors } = await search(["a", "b"], (mod) => mod !== "ab");
  assert.deepEqual([groups, errors.size], [["a", "b"], 0]);
});

test("a test that fails on the normal build stops the command, and no module is blamed", async () => {
  await assert.rejects(
    search(["a", "b"], (mod) => mod !== "normal"),
    /1 tests failed on the normal build/,
  );
});

test("a patient run allows much more work and time", () => {
  assert.deepEqual(findLimits(1, 1000, false), { limit: 20, depth: 10_000, seconds: 70 });
  assert.deepEqual(findLimits(64, 1000, false), { limit: 640, depth: 10_000, seconds: 70 });
  assert.deepEqual(findLimits(1, 1000, true), { limit: 3000, depth: 30_000, seconds: 160 });
  assert.deepEqual(findLimits(64, 100_000, true), { limit: 6400, depth: 30_000, seconds: 1060 });
});

test("a new run removes the folders of runs that were killed long ago, and no others", (t) => {
  const parent = createFolder(t);
  const [old, running] = [createRunFolder(parent), createRunFolder(parent)];
  const other = path.join(parent, "other");
  write(path.join(old, "a.txt"), "");
  fs.mkdirSync(other);
  for (const folder of [old, other]) fs.utimesSync(folder, 1, 1);
  const created = createRunFolder(parent);
  assert.deepEqual(
    fs.readdirSync(parent).toSorted(),
    [running, other, created].map((name) => path.basename(name)).toSorted(),
  );
});

test("only the names of the given tests match the patterns", () => {
  assert.deepEqual(toPatterns(["a > it's 50% (of b-c)"]), ["^a %> it%'s 50%% %(of b%-c%)$"]);
});

test("too many tests for one command line are replaced by their groups", () => {
  const names = Array.from({ length: 1000 }, (_, index) => `tests > group ${index % 2} > does ${index}`);
  assert.deepEqual(toPatterns(names), ["^tests %> group 0", "^tests %> group 1"]);
});

test("a linked folder has the same files, and a new file in it does not reach the original", (t) => {
  const root = createFolder(t);
  write(path.join(root, "from/a/b.lua"), "code");
  linkFolder(path.join(root, "from"), path.join(root, "to"));
  write(path.join(root, "to/a/new.lua"), "");
  assert.equal(fs.readFileSync(path.join(root, "to/a/b.lua"), "utf8"), "code");
  assert.deepEqual(fs.readdirSync(path.join(root, "from/a")), ["b.lua"]);
});

/** Stands in for Factorio: a script that prints the given lines, and then does not end on its own when `hangs` is true. */
function createGame(t: TestContext, lines: string[], hangs = false) {
  const root = createFolder(t);
  const factorio = path.join(root, "factorio");
  const body = `console.log(${JSON.stringify(lines.join("\n"))});${hangs ? " setInterval(() => {}, 1000);" : ""}
require("node:fs").writeFileSync(${JSON.stringify(path.join(root, "pid"))}, String(process.pid));
require("node:fs").writeFileSync(${JSON.stringify(path.join(root, "args.json"))}, JSON.stringify(process.argv.slice(2)));`;
  write(factorio, `#!${process.execPath}\n${body}\n`, 0o755);
  write(path.join(root, "data/config.ini"), "[path]\nwrite-data=old\n");
  write(path.join(root, "mod/scripts/a.lua"), "");
  const folder = path.join(root, "games");
  fs.mkdirSync(folder);
  const run: Run = {
    mod: path.join(root, "mod"),
    switch: { active: "7", limit: 20, depth: 10 },
    tests: ["a"],
    seconds: 20,
  };
  return {
    setup: { factorio, data: path.join(root, "data"), folder },
    run,
    args: (): string[] => JSON.parse(fs.readFileSync(path.join(root, "args.json"), "utf8")),
    pid: () => Number(fs.readFileSync(path.join(root, "pid"), "utf8")),
  };
}

const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
// A script with `#!` does not start on Windows.
const posix = { skip: process.platform === "win32" };
const SUCCESS = "  36.268 Info RunTest.cpp:105: Test passed at tick 78686";
const FAILED = 'FACTORIO-TEST-EVENT:{"type":"testFailed","test":{"path":"a"},"errors":["wrong"]}';

test("a game gets the tests and the change, and leaves no files", posix, async (t) => {
  const { setup, run, args } = createGame(t, ["MUTATION:active", "FACTORIO-TEST-RESULT:passed", SUCCESS]);
  const { reading, stuck, output } = await play(setup, run, new AbortController().signal);
  assert.deepEqual([reading.active, reading.finished, stuck], [true, true, false]);
  assert.match(output, /RESULT:passed\n/);
  assert.ok(args().includes('FACTORIO_TEST:{"mod":"squirrel_madness","config":{"test_pattern":["^a$"],"bail":1}}'));
  assert.deepEqual(fs.readdirSync(setup.folder), []);
});

test(
  "only a game with the switch gets the functions for debugging, which make the normal build slow",
  posix,
  async (t) => {
    for (const hasSwitch of [true, false]) {
      const { setup, run, args } = createGame(t, []);
      const { switch: options, ...normal } = run;
      await play(setup, hasSwitch ? { ...normal, switch: options! } : normal, new AbortController().signal);
      assert.equal(args().includes("--enable-unsafe-lua-debug-api"), hasSwitch);
    }
  },
);

test("a game ends at the first failure, and in an endless loop", posix, async (t) => {
  for (const line of [FAILED, "MUTATION:endless"]) {
    const { setup, run } = createGame(t, [line], true);
    const { stuck } = await play(setup, run, new AbortController().signal);
    assert.equal(stuck, false, line);
  }
});

test("a game that does not end is stopped after the time limit", posix, async (t) => {
  const { setup, run, pid } = createGame(t, ["hello"], true);
  const { stuck, reading } = await play(setup, { ...run, seconds: 1 }, new AbortController().signal);
  assert.deepEqual([stuck, reading.finished], [true, false]);
  assert.equal(isRunning(pid()), false);
});

test("the output says when something else stopped the game", posix, async (t) => {
  const { setup, run, pid } = createGame(t, ["hello", FAILED.replace("testFailed", "testSkipped")], true);
  const game = play(setup, { ...run, switch: { record: true } }, new AbortController().signal);
  globalThis.setTimeout(() => process.kill(pid(), "SIGKILL"), 1000);
  assert.match((await game).output, /^hello\nSomething else stopped the game with SIGKILL/);
});

test("an interrupted game is stopped and leaves no files", posix, async (t) => {
  const { setup, run, pid } = createGame(t, ["hello"], true);
  const stop = new AbortController();
  globalThis.setTimeout(() => stop.abort(new Error("Stopped by SIGINT")), 1000);
  await assert.rejects(play(setup, run, stop.signal), /Stopped by SIGINT/);
  assert.equal(isRunning(pid()), false);
  assert.deepEqual(fs.readdirSync(setup.folder), []);
});

test("a Factorio that does not start is an error", async (t) => {
  const { setup, run } = createGame(t, []);
  await assert.rejects(
    play({ ...setup, factorio: path.join(setup.folder, "missing") }, run, new AbortController().signal),
    /ENOENT/,
  );
});
