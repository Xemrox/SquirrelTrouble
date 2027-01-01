import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { OutputReader } from "../mutation/output.ts";
import type { Game, Run } from "../mutation/game.ts";
import {
  createData,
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

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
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
  changes: [...code.matchAll(/"(\d)"/g)].map(([, id = ""]) => ({ ...CHANGE, id })),
  write: (leftOut: ReadonlySet<string>) => {
    let result = `// @ts-nocheck\n${code}`;
    if (leftOut.has("1")) result = result.replace('"1", /x/, ', "");
    if (leftOut.has("3")) result = result.replace("print(/y/);", "");
    return result;
  },
});

// These tests need no compiler, so they are fast. They come first, because a mutation test ends at the first failure.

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

test("after an error of a module, none of its other changes starts a game", async () => {
  const started: string[] = [];
  const group = {
    modules: [moduleOf("a", 20)],
    mod: "1",
    first: { reading: new OutputReader().reading, stuck: false, output: "" },
  };
  const createTest = () => async (change: string) => {
    started.push(change);
    throw new Error("no memory");
  };
  const options = { workers: 1, log: () => {}, report: () => {} };
  await testChanges([group], createTest, options, new AbortController());
  assert.deepEqual(started, ["a:0"]);
});

test("a long run says after each 50 changes how far it is", async () => {
  const group = {
    modules: [moduleOf("a", 60), moduleOf("b", 45)],
    mod: "1",
    first: { reading: new OutputReader().reading, stuck: false, output: "" },
  };
  const output: string[] = [];
  const options = { workers: 4, log: (message: string) => output.push(message), report: () => {} };
  await testChanges([group], () => async () => ({ status: "Survived", reason: "" }), options, new AbortController());
  assert.deepEqual(output, ["50 of 105 changes tested", "100 of 105 changes tested"]);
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
    async (builds) => {
      runs.push(builds.map(({ mod }) => mod));
      return builds.map((build) => ({ ...build, first: playMod(build.mod) }));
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

test("a build without the condition of one change stops the command, and names the change", (t) => {
  // TypeScriptToLua does not ask the plugin for an `else if`. So instrument.ts never writes this.
  const code = `export function f(a: boolean) {
    if ((__changes("0", !a), a)) { return 1; } else if (false) { __change("1"); } else { return 2; }
    return 3;
  }`;
  assert.throws(() => createMod(t).build(code), /does not contain 1 of the changes: .*a\.lua\n  scripts.a\.ts:1 ""$/);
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

const STAGES = ["settings.lua", "settings-final-fixes.lua", "data.lua", "data-updates.lua", "control.lua"];
const STARTED = { status: 0, stdout: "", stderr: "" };

/**
 * A mod with two modules, and stand-ins for all other programs. Only the changes in a.ts are noticed.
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
      for (const stage of STAGES) write(path.join(normal, stage), `-- ${stage}`);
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
      const files = [...STAGES, "lualib_bundle.lua", "scripts/a.lua", "scripts/b.lua"];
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
  for (const stage of STAGES) assert.equal(normal.code[stage], `-- ${stage}`);
  assert.equal(runs.filter(({ run }) => run.switch && "record" in run.switch).length, 1);
  for (const { code } of runs.filter((game) => game !== normal)) {
    for (const stage of STAGES) assert.equal(code[stage], `require("scripts.mutation_switch")\n-- ${stage}`);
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
  const [command, ...args] = starts[0]!;
  assert.equal(command, "run");
  assert.equal(args[args.indexOf("--factorio-path") + 1], "/games/factorio");
  assert.equal(args[args.indexOf("--data-directory") + 1], path.join(folder(), "data"));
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

/** Starts FactorioTest until it works. `start` gets the number of the attempt. */
async function startFactorioTest(t: TestContext, start: (attempt: number) => object, stop = new AbortController()) {
  const folder = createFolder(t);
  let attempts = 0;
  const factorioTest = () => {
    const started = { ...STARTED, ...start(++attempts) };
    if (started.status === 0) fs.mkdirSync(path.join(folder, "data/mods/squirrel_madness"));
    return started;
  };
  const run = createData({ factorio: "factorio", signal: stop.signal }, folder, "mod", factorioTest);
  const message = await run.then(
    () => "started",
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );
  return { attempts, message };
}

test("FactorioTest gets several attempts to start, and then the command fails with its output", async (t) => {
  assert.deepEqual(await startFactorioTest(t, (attempt) => ({ status: attempt === 5 ? 0 : 1 })), {
    attempts: 5,
    message: "started",
  });
  assert.deepEqual(
    await startFactorioTest(t, (attempt: number) => ({
      status: 1,
      stdout: "too slow\n",
      stderr: `attempt ${attempt}`,
    })),
    {
      attempts: 5,
      message: "FactorioTest does not start:\ntoo slow\nattempt 5",
    },
  );
});

test("a stopped FactorioTest does not start again", async (t) => {
  const stop = new AbortController();
  const interrupt = () => {
    stop.abort(new Error("Stopped by SIGINT"));
    return { status: null };
  };
  assert.deepEqual(await startFactorioTest(t, interrupt, stop), { attempts: 1, message: "Stopped by SIGINT" });
});

test("a FactorioTest that cannot run at all is an error at once", async (t) => {
  assert.deepEqual(await startFactorioTest(t, () => ({ status: null, error: new Error("spawn ENOENT") })), {
    attempts: 1,
    message: "spawn ENOENT",
  });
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
  assert.deepEqual(files, [path.normalize("scripts/a.ts")]);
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
