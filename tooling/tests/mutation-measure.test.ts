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
  measureModules,
  testChanges,
  translateModule,
  type Measured,
  type Programs,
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
  const playMod = (mod: string): Game => {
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
      return mods.map(playMod);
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

const EVENT = "FACTORIO-TEST-EVENT:";
const SUCCESS = "  36.268 Info RunTest.cpp:105: Test passed at tick 78686";
const TEST_A = { path: "A > 1", source: { file: "__squirrel_madness__/tests/a_test.ts" } };

/** What a game prints: one test passes or fails, and the switch says what it saw meanwhile. */
function gameOf(messages: string[], errors?: string[]): Game {
  const reader = new OutputReader(() => 0);
  const lines = [
    `${EVENT}${JSON.stringify({ type: "testStarted", test: TEST_A })}`,
    ...messages.map((message) => `MUTATION:${message}`),
    `${EVENT}${JSON.stringify({ type: errors ? "testFailed" : "testPassed", test: TEST_A, errors })}`,
    `FACTORIO-TEST-RESULT:${errors ? "failed" : "passed"}`,
    SUCCESS,
  ];
  for (const line of lines) reader.add(line);
  return { reading: reader.reading, stuck: false, output: "" };
}

const STARTED = { status: 0, stdout: "", stderr: "" };

/**
 * A mod with two modules of one change each, and stand-ins for all other programs. No test notices the change in b.ts.
 * It notes what each program got.
 */
function createRun(t: TestContext, { programs = {} }: { programs?: Partial<Programs> } = {}) {
  const root = createFolder(t);
  for (const file of ["tsconfig.base.json", "src/tsconfig.json"]) {
    write(path.join(root, file), fs.readFileSync(path.join(ROOT, file), "utf8"));
  }
  write(path.join(root, "squirrel_madness/info.json"), "{}");
  write(path.join(root, "src/scripts/a.ts"), "export const isOn = (a: boolean) =>\r\n  !a;\r\n");
  write(path.join(root, "src/scripts/b.ts"), "export const isOff = (b: boolean) => !b;\n");

  const runs: { run: Run; code: Record<string, string> }[] = [];
  const starts: string[][] = [];
  const results = new Map<string, Measured | Error>();
  const output: string[] = [];
  let folder = "";
  const stop = new AbortController();
  const all: Programs = {
    build: ({ source, mod, output: normal }) => {
      folder = path.dirname(normal);
      // The other programs read copies, so a change during the run does not matter.
      for (const copy of [source, mod]) assert.equal(path.dirname(copy), folder);
      write(path.join(normal, "control.lua"), "-- control");
      write(path.join(normal, "lualib_bundle.lua"), "-- few functions");
      for (const name of ["a", "b"]) write(path.join(normal, `scripts/${name}.lua`), "-- normal");
      return 0;
    },
    factorioTest: (args) => {
      starts.push(args);
      fs.symlinkSync(folder, path.join(folder, "data/mods/squirrel_madness"), "junction");
      return STARTED;
    },
    play: async (_setup, run) => {
      const read = (file: string) => fs.readFileSync(path.join(run.mod, file), "utf8");
      const files = ["control.lua", "lualib_bundle.lua", "scripts/a.lua", "scripts/b.lua"];
      runs.push({ run, code: Object.fromEntries(files.map((file) => [file, read(file)])) });
      const isFound = run.switch !== undefined && "active" in run.switch && run.switch.active.startsWith("0:");
      if (run.switch === undefined) return gameOf([]);
      if ("record" in run.switch) return gameOf(["steps 8", ...idsIn(run.mod).map((id) => `reached ${id}`)]);
      return gameOf(["active"], isFound ? ["Expected true"] : undefined);
    },
    ...programs,
  };
  const measure = (files: string[]) =>
    measureModules(
      files,
      {
        factorio: "/games/factorio",
        workers: 2,
        signal: stop.signal,
        log: (message) => output.push(message),
        report: (file, result) => results.set(file, result),
      },
      root,
      all,
    );
  return { root, stop, runs, starts, results, output, measure, folder: () => folder };
}

/** The changes in a built mod. */
const idsIn = (mod: string) =>
  ["a", "b"].flatMap((name) => {
    const code = fs.readFileSync(path.join(mod, `scripts/${name}.lua`), "utf8");
    return [...code.matchAll(/mutation_active\("([^"]+)"\)/g)].map((match) => match[1]!);
  });

const [A, B] = ["src/scripts/a.ts", "src/scripts/b.ts"];
const mutantsOf = (result: Measured | Error | undefined) => {
  if (!result || result instanceof Error) throw result ?? new Error("no result");
  return result.mutants;
};
const messageOf = (result: Measured | Error | undefined) => (result instanceof Error ? result.message : "no error");

test("each change gets a game of its own, and each module its result", async (t) => {
  const { runs, starts, results, output, measure, folder } = createRun(t);
  await measure([A, B]);

  assert.deepEqual(
    [A, B].map((file) => [...new Set(mutantsOf(results.get(file)).map(({ status }) => status))]),
    [["Killed"], ["Survived"]],
  );
  assert.equal(mutantsOf(results.get(A))[0]!.statusReason, "A > 1: Expected true");
  const count = [A, B].flatMap((file) => mutantsOf(results.get(file))).length;
  assert.deepEqual(output, [
    `${count} changes in 2 modules. All tests run without a change first.`,
    "1 tests passed. Now each change runs in its own game.",
  ]);

  const normal = runs.find(({ run }) => run.switch === undefined);
  assert.equal(normal?.code["scripts/a.lua"], "-- normal");
  assert.equal(normal.code["control.lua"], "-- control");
  assert.equal(runs.filter(({ run }) => run.switch && "record" in run.switch).length, 1);
  for (const { code } of runs.filter((game) => game !== normal)) {
    assert.match(code["control.lua"]!, /^require\("scripts\.mutation_switch"\)\n-- control$/);
    assert.match(code["scripts/a.lua"]!, /mutation_active\("0:/);
    assert.match(code["scripts/b.lua"]!, /mutation_active\("1:/);
    assert.match(code["lualib_bundle.lua"]!, /__TS__ArraySort/);
  }
  const single = runs.flatMap(({ run }) => (run.switch && "active" in run.switch ? [{ ...run, ...run.switch }] : []));
  const ids = [A, B].flatMap((file) => mutantsOf(results.get(file)).map(({ id }) => id));
  // One more game without a change proves that the test of a.ts also passes alone.
  assert.deepEqual(single.map(({ active }) => active).toSorted(), [...ids, "none"].toSorted());
  for (const { limit, depth, tests, seconds } of single) {
    // The switch prints 8 steps for up to 10, and ten times more is an endless loop.
    assert.deepEqual([limit, depth, tests, seconds], [100, 10_000, ["A > 1"], 60]);
  }

  assert.equal(starts.length, 1);
  const args = starts[0]!;
  assert.equal(args[args.indexOf("--factorio-path") + 1], "/games/factorio");
  assert.equal(args[args.indexOf("--mod-path") + 1], path.join(folder(), "normal"));
  assert.equal(fs.existsSync(folder()), false);
});

test("the games start from a data directory with FactorioTest and without our mod", async (t) => {
  let mods: string[] = [];
  const run = createRun(t, {
    programs: {
      play: async ({ data }) => {
        mods = fs.readdirSync(path.join(data, "mods"));
        return gameOf([], ["stop here"]);
      },
    },
  });
  await assert.rejects(run.measure([A]), /1 tests failed on the normal build/);
  assert.equal(mods.length, 1);
  assert.match(mods[0]!, /^factorio-test_.*\.zip$/);
});

test("the source of a result has the line breaks of Unix, as the positions of the changes", async (t) => {
  const { results, measure } = createRun(t);
  await measure([A]);
  const result = results.get(A);
  assert.ok(result && !(result instanceof Error));
  assert.equal(result.source, "export const isOn = (a: boolean) =>\n  !a;\n");
  assert.ok(result.mutants.some(({ location }) => location.start.line === 2));
});

test("a module that cannot be translated gets no result, and the others do", async (t) => {
  const { root, results, measure } = createRun(t);
  write(path.join(root, A), "export const a = /x/;");
  await measure([A, B]);
  assert.match(messageOf(results.get(A)), /not because of a single change/);
  assert.equal(mutantsOf(results.get(B))[0]!.status, "Survived");
});

test("no game starts when no module can be translated", async (t) => {
  const { starts, runs, results, measure } = createRun(t);
  await measure(["src/scripts/missing.ts"]);
  assert.match(messageOf(results.get("src/scripts/missing.ts")), /ENOENT/);
  assert.deepEqual([starts, runs], [[], []]);
});

test("a build that fails stops the command", async (t) => {
  const { starts, measure } = createRun(t, { programs: { build: () => 1 } });
  await assert.rejects(measure([A]), /The build of the mod failed/);
  assert.deepEqual(starts, []);
});

test("a stopped build is reported as stopped, and not as a build that failed", async (t) => {
  const run = createRun(t, {
    programs: {
      build: () => {
        run.stop.abort(new Error("Stopped by SIGINT"));
        return 1;
      },
    },
  });
  await assert.rejects(run.measure([A]), /Stopped by SIGINT/);
});

test("FactorioTest gets several attempts to start, and then the command fails with its output", async (t) => {
  let attempts = 0;
  const factorioTest = () => ({ status: 1, stdout: "too slow\n", stderr: `attempt ${++attempts}` });
  const { runs, measure } = createRun(t, { programs: { factorioTest } });
  await assert.rejects(measure([A]), /FactorioTest does not start:\ntoo slow\nattempt 5$/);
  assert.deepEqual(runs, []);
});

test("a stopped FactorioTest does not start again", async (t) => {
  let attempts = 0;
  const run = createRun(t, {
    programs: {
      factorioTest: () => {
        attempts++;
        run.stop.abort(new Error("Stopped by SIGINT"));
        return { status: null, stdout: "", stderr: "" };
      },
    },
  });
  await assert.rejects(run.measure([A]), /Stopped by SIGINT/);
  assert.equal(attempts, 1);
});

test("a FactorioTest that cannot run at all is an error at once", async (t) => {
  let attempts = 0;
  const factorioTest = () => {
    attempts++;
    return { ...STARTED, error: new Error("spawn ENOENT") };
  };
  await assert.rejects(createRun(t, { programs: { factorioTest } }).measure([A]), /spawn ENOENT/);
  assert.equal(attempts, 1);
});

test("a change that TypeScriptToLua cannot translate is in the output and in the result, but does not count", async (t) => {
  const folder = createFolder(t);
  write(path.join(folder, A), "export const isOn = (a: boolean) =>\n  !a;\n");
  const output: string[] = [];
  const files: string[] = [];
  const { changes, leftOut } = await translateModule(
    folder,
    A,
    "0:",
    (file, all) => {
      files.push(file);
      return new Map(all.filter(({ replacement }) => replacement === "a").map(({ id }) => [id, "Unsupported"]));
    },
    (message) => output.push(message),
  );
  assert.deepEqual(files, ["scripts/a.ts"]);
  assert.deepEqual(
    leftOut.map(({ replacement, reason }) => [replacement, reason]),
    [["a", "Unsupported"]],
  );
  assert.ok(changes.length > 0 && changes.every(({ replacement }) => replacement !== "a"));
  assert.deepEqual(output, [
    `1 of ${changes.length + 1} changes do not count, because TypeScriptToLua cannot translate them:`,
    `  ${A}:2 "a": Unsupported`,
  ]);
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
