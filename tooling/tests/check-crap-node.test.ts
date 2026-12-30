import assert from "node:assert/strict";
import type { SpawnOptions } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { main, type Options } from "../check-crap-node.ts";

const COMPLEX = "function run(a) {\n  return a.b ? a?.c || a?.d || 1 : 2;\n}\n";

interface StandIn extends Pick<Options, "env" | "find"> {
  report?: string;
  write?: boolean;
  status?: number | null;
  buildStatus?: number;
  changed?: string[];
}

interface Run {
  command: string;
  args: string[];
  options: SpawnOptions;
  lcov: string;
}

const isTool = (file: string) => file.startsWith("tooling/");

// Checks the given scripts. Stands in for the run of the Node tests: it returns `status`, and writes the coverage `report`.
async function checkScripts(
  t: TestContext,
  scripts: Record<string, string>,
  {
    report = "",
    write = true,
    status = 0,
    buildStatus = 0,
    env = {},
    changed = Object.keys(scripts),
    find = () => Object.fromEntries(changed.map((file) => [file, []])),
  }: StandIn = {},
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "crap-node-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  for (const folder of ["scripts", "tooling/mutation"]) fs.mkdirSync(path.join(root, folder), { recursive: true });
  for (const [file, code] of Object.entries(scripts)) fs.writeFileSync(path.join(root, file), code);

  const lines: string[] = [];
  const print = (text: string) => lines.push(...text.split("\n"));
  const steps: string[] = [];
  const runs: Run[] = [];
  const start: Options["start"] = async (command, args, options) => {
    steps.push("tests");
    const destinations = args
      .filter((arg) => arg.startsWith("--test-reporter-destination="))
      .map((arg) => arg.split("=")[1]!);
    const [lcov = ""] = destinations;
    runs.push({ command, args, options, lcov });
    if (write) fs.writeFileSync(lcov, report);
    return { status };
  };
  const build = async () => {
    steps.push("build");
    return buildStatus;
  };
  const names = Object.keys(scripts);
  const exitCode = await main({
    root,
    scripts: names.filter((file) => !isTool(file)),
    tools: names.filter(isTool),
    find,
    build,
    start,
    env,
    out: { log: print, error: print },
  });
  return { exitCode, lines, steps, runs, root };
}

test("the check fails for a complex function without tests, and names the script, the line, and the function", async (t) => {
  const { exitCode, lines } = await checkScripts(
    t,
    { "scripts/a.js": COMPLEX },
    { report: "SF:scripts\\a.js\nFN:1,run\nFNDA:0,run\nDA:1,1\nDA:2,0\nDA:3,0\n" },
  );
  assert.equal(exitCode, 1);
  assert.deepEqual(lines, [
    "  CRAP   CC   Cov  Function",
    "  42.0    6    0%  run (scripts/a.js:1)",
    "scripts/a.js:1: CRAP score of run is 42, limit 15. Add tests or make the function simpler.",
    "CRAP check: 1 functions, 1 new or worse above 15",
  ]);
});

test("GitHub Actions gets a message that it shows at the line of the function", async (t) => {
  const { lines } = await checkScripts(t, { "scripts/a.js": COMPLEX }, { env: { GITHUB_ACTIONS: "true" } });
  assert.match(lines.at(-2)!, /^::error file=scripts\/a\.js,line=1::CRAP score of run is 42, limit 15\./);
});

test("the check passes when the tests cover the functions, and reports the highest score first", async (t) => {
  const scripts = { "scripts/a.js": "const one = () => 1;\n", "scripts/b.js": COMPLEX };
  const report = [
    "SF:scripts/a.js",
    "FN:1,one",
    "FNDA:1,one",
    "DA:1,1",
    "end_of_record",
    "SF:scripts/b.js",
    "FN:1,run",
    "FNDA:1,run",
    "DA:2,1",
    "DA:3,1",
    "end_of_record",
    "",
  ].join("\n");
  const { exitCode, lines } = await checkScripts(t, scripts, { report });
  assert.equal(exitCode, 0);
  assert.deepEqual(lines.slice(1), [
    "   6.0    6  100%  run (scripts/b.js:1)",
    "   1.0    1  100%  one (scripts/a.js:1)",
    "CRAP check: 2 functions, 0 new or worse above 15",
  ]);
});

const reportWith = (hits: number) =>
  [
    "SF:scripts/a.js",
    "FN:1,one",
    "FNDA:1,one",
    "DA:1,1",
    "end_of_record",
    "SF:tooling\\mutation\\b.ts",
    "FN:1,run",
    `FNDA:${hits},run`,
    `DA:2,${hits}`,
    "DA:3,1",
    "end_of_record",
    "",
  ].join("\n");

test("a tool in TypeScript is measured like a script, with the same limit", async (t) => {
  const scripts = {
    "scripts/a.js": "const one = () => 1;\n",
    "tooling/mutation/b.ts": COMPLEX.replace("run(a)", "run(a: Item | undefined): number"),
  };
  assert.equal((await checkScripts(t, scripts, { report: reportWith(1) })).exitCode, 0);
  const { exitCode, lines } = await checkScripts(t, scripts, { report: reportWith(0) });
  assert.equal(exitCode, 1);
  assert.equal(
    lines.at(-2),
    "tooling/mutation/b.ts:1: CRAP score of run is 42, limit 15. Add tests or make the function simpler.",
  );
});

test("a bad function fails the check only in a script, in a changed tool, and in a tool whose test changed", async (t) => {
  const scripts = {
    "scripts/a.js": "const one = () => 1;\n",
    "tooling/mutation/b.ts": `${COMPLEX}const small = () => 1;\n`,
  };
  const report = "SF:scripts/a.js\nFN:1,one\nFNDA:1,one\nDA:1,1\nend_of_record\n";
  for (const changed of [["tooling/mutation/b.ts"], ["tooling/tests/mutation-b.test.ts"]]) {
    assert.equal((await checkScripts(t, scripts, { report, changed })).exitCode, 1, changed[0]);
  }
  const { exitCode, lines } = await checkScripts(t, scripts, {
    report,
    changed: ["scripts/a.js", "tooling/tests/other.test.ts"],
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(lines, [
    "No test loads tooling/mutation/b.ts, so its functions count as not covered.",
    "Above 15, but in tools that did not change:",
    "  42.0  run (tooling/mutation/b.ts:1)",
    "  CRAP   CC   Cov  Function",
    "   1.0    1  100%  one (scripts/a.js:1)",
    "CRAP check: 1 functions, 0 new or worse above 15",
  ]);
  assert.equal(
    (await checkScripts(t, { "scripts/a.js": COMPLEX }, { changed: [] })).exitCode,
    1,
    "a script counts without a change too",
  );
});

test("the check fails before it runs a test when Git cannot say what changed", async (t) => {
  const { exitCode, lines, steps } = await checkScripts(
    t,
    { "scripts/a.js": "" },
    {
      find: () => {
        throw new Error("no origin/main");
      },
    },
  );
  assert.deepEqual([exitCode, lines, steps], [1, ["Error: cannot find the changed tools: no origin/main"], []]);
});

test("without Git, the command itself fails, so it asks Git what changed", async () => {
  const before = process.env["GIT_DIR"];
  process.env["GIT_DIR"] = path.join(os.tmpdir(), "no-such-repository");
  const lines: string[] = [];
  try {
    assert.equal(
      await main({
        scripts: [],
        tools: [],
        build: () => assert.fail("too late"),
        out: { log: () => {}, error: (text) => lines.push(text) },
      }),
      1,
    );
  } finally {
    if (before === undefined) delete process.env["GIT_DIR"];
    else process.env["GIT_DIR"] = before;
  }
  assert.match(lines.join("\n"), /^Error: cannot find the changed tools: /);
});

test("a stopped check is no pass, and the signal reaches the build and the tests", async () => {
  const stop = new AbortController();
  const start: Options["start"] = async (_command, _args, _options, signal) => {
    assert.equal(signal, stop.signal);
    stop.abort();
    return { status: null };
  };
  const build: Options["build"] = async ({ signal }) => {
    assert.equal(signal, stop.signal);
    return 0;
  };
  const lines: string[] = [];
  const out = { log: (text) => lines.push(text), error: (text) => lines.push(text) } satisfies Options["out"];
  assert.equal(await main({ scripts: [], tools: [], find: () => ({}), build, start, signal: stop.signal, out }), 1);
  assert.deepEqual(lines, []);
});

test("a run that ended without an exit code or without a report is no pass", async (t) => {
  assert.equal((await checkScripts(t, { "scripts/a.js": "" }, { status: null })).exitCode, 1);
  await assert.rejects(() => checkScripts(t, { "scripts/a.js": "" }, { write: false }), /ENOENT/);
});

test("a script that no test loads counts as not covered, and the report names it", async (t) => {
  const scripts = { "scripts/a.js": "const one = () => 1;\n", "scripts/b.js": COMPLEX };
  const { exitCode, lines } = await checkScripts(t, scripts, { report: "SF:scripts/a.js\nDA:1,1\n" });
  assert.equal(exitCode, 1);
  assert.equal(lines[0], "No test loads scripts/b.js, so its functions count as not covered.");
  assert.equal(lines[2], "  42.0    6    0%  run (scripts/b.js:1)");
});

test("the check fails without scores when a Node test fails, because the coverage is then not complete", async (t) => {
  const { exitCode, lines } = await checkScripts(t, { "scripts/a.js": "" }, { status: 1, report: "SF:scripts/a.js\n" });
  assert.equal(exitCode, 1);
  assert.deepEqual(lines, ["Error: the tests failed, so there is no coverage for the CRAP check"]);
});

test("no test runs after a build that failed, because some tests would read an old mod", async (t) => {
  const { exitCode, steps, lines } = await checkScripts(t, { "scripts/a.js": "" }, { buildStatus: 2 });
  assert.deepEqual([exitCode, steps, lines], [1, ["build"], []]);
});

test("the coverage comes from all Node tests and all tests of the tools in one run, and covers scripts named test-*.js too", async (t) => {
  const { steps, runs, root } = await checkScripts(t, { "scripts/a.js": "" });
  assert.deepEqual(steps, ["build", "tests"], "some tests read the built mod");
  const { command, args, options, lcov } = runs[0]!;
  assert.equal(command, process.execPath);
  assert.deepEqual(args, [
    "--test",
    "--experimental-test-coverage",
    "--test-coverage-exclude=tools/tests/**",
    "--test-coverage-exclude=tooling/tests/**",
    "--test-reporter=lcov",
    `--test-reporter-destination=${lcov}`,
    "--test-reporter=dot",
    "--test-reporter-destination=stdout",
    "tools/tests/*.test.js",
    "tooling/tests/*.test.ts",
  ]);
  assert.deepEqual(options, { cwd: root, stdio: "inherit" });
  assert.equal(fs.existsSync(path.dirname(lcov)), false);
});

// Returns the coverage of each function, for example { run: 100 }. The report says that each line ran, because Node says so
// for the lines of an arrow function that no test calls. `calls` holds the names and hits that Node writes for each line.
async function coverageOf(t: TestContext, code: string, calls: Record<number, [name: string, hits: number][]>) {
  const rows = Object.entries(calls).flatMap(([line, functions]) =>
    functions.map(([name, hits]) => ({ line, name, hits })),
  );
  const report = [
    "SF:scripts/a.js",
    ...rows.map(({ line, name }) => `FN:${line},${name}`),
    ...rows.map(({ name, hits }) => `FNDA:${hits},${name}`),
    ...code.split("\n").map((_, index) => `DA:${index + 1},1`),
    "end_of_record",
    "",
  ].join("\n");
  const { lines } = await checkScripts(t, { "scripts/a.js": code }, { report });
  return Object.fromEntries(
    lines
      .map((line) => / (\d+)%  (\S+) \(/.exec(line))
      .filter((row) => row !== null)
      .map(([, percent, name]) => [name, Number(percent)]),
  );
}

test("a function that no test calls is not covered, also when Node says that its lines ran", async (t) => {
  const code =
    "const block = (a) => {\n  return a;\n};\nconst twoLines = (a) =>\n  (a);\nconst oneLine = (a) => a;\nconst called = (a) =>\n  (a);\n";
  assert.deepEqual(
    await coverageOf(t, code, { 1: [["block", 0]], 4: [["twoLines", 0]], 6: [["oneLine", 0]], 7: [["called", 2]] }),
    {
      block: 0,
      twoLines: 0,
      oneLine: 0,
      called: 100,
    },
  );
});

// Node names a constructor after its class, and writes one row more for the static fields, which always run.
const callsWith = (constructor: number, go: number, size: number): Parameters<typeof coverageOf>[2] => ({
  1: [
    ["Q", constructor],
    ["go", go],
    ["get size", size],
    ["<static_initializer>", 1],
    ["#x", 0],
  ],
  2: [
    ["a", 0],
    ["b", 3],
  ],
});

test("of several functions in one line, only those that no test calls are not covered", async (t) => {
  const code =
    "class Q { constructor() {} go() {} get size() { return 1; } static #x = () => 1; }\nconst api = { a() {}, b: () => 1 };\n";
  assert.deepEqual(await coverageOf(t, code, callsWith(1, 0, 1)), {
    constructor: 100,
    go: 0,
    size: 100,
    "#x": 0,
    a: 0,
    b: 100,
  });
  // Nothing says which of the two has no calls.
  assert.deepEqual(await coverageOf(t, code, callsWith(0, 1, 1)), {
    constructor: 0,
    go: 100,
    size: 0,
    "#x": 0,
    a: 0,
    b: 100,
  });
});

test("functions with the same name in one line are covered only when the tests call all of them", async (t) => {
  const code = "const api = { a: { run() {} }, b: { run() {} } };\n";
  assert.deepEqual(
    await coverageOf(t, code, {
      1: [
        ["run", 1],
        ["run", 0],
      ],
    }),
    { run: 0 },
  );
  assert.deepEqual(
    await coverageOf(t, code, {
      1: [
        ["run", 1],
        ["run", 1],
      ],
    }),
    { run: 100 },
  );
});

test("a function inside a function that no test calls is not covered, although Node does not list it", async (t) => {
  const code = "const outer = () => {\n  return () => 1; }; const next = () => 1;\nconst short = () => () => 1;\n";
  assert.deepEqual(await coverageOf(t, code, { 1: [["outer", 0]], 2: [["next", 1]], 3: [["short", 0]] }), {
    outer: 0,
    "(anonymous)": 0,
    next: 100,
    short: 0,
  });
});
