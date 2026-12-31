import assert from "node:assert/strict";
import { spawnSync, type SpawnOptions } from "node:child_process";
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
  error?: Error;
  /** What Node writes to the TAP report. */
  tap?: string;
  changed?: string[];
}

interface Run {
  command: string;
  args: string[];
  options: SpawnOptions;
  lcov: string;
}

// Checks the given tools. Stands in for the run of the tests: it returns `status`, and writes the coverage `report`.
async function checkTools(
  t: TestContext,
  tools: Record<string, string>,
  {
    report = "",
    write = true,
    status = 0,
    error,
    tap,
    env = {},
    changed = Object.keys(tools),
    find = () => Object.fromEntries(changed.map((file) => [file, []])),
  }: StandIn = {},
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "crap-node-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  fs.mkdirSync(path.join(root, "tooling/mutation"), { recursive: true });
  for (const [file, code] of Object.entries(tools)) fs.writeFileSync(path.join(root, file), code);

  const lines: string[] = [];
  const print = (text: string) => lines.push(...text.split("\n"));
  const runs: Run[] = [];
  const start: Options["start"] = async (command, args, options) => {
    const destinations = args
      .filter((arg) => arg.startsWith("--test-reporter-destination="))
      .map((arg) => arg.split("=")[1]!);
    const [lcov = "", , tapFile = ""] = destinations;
    runs.push({ command, args, options, lcov });
    if (write) fs.writeFileSync(lcov, report);
    if (tap !== undefined) fs.writeFileSync(tapFile, tap);
    return error ? { status, error } : { status };
  };
  const exitCode = await main({
    root,
    tools: Object.keys(tools),
    find,
    start,
    env,
    out: { log: print, error: print },
  });
  return { exitCode, lines, runs, root };
}

test("the check fails for a complex function without tests, and names the tool, the line, and the function", async (t) => {
  const { exitCode, lines } = await checkTools(
    t,
    { "tooling/a.ts": COMPLEX },
    { report: "SF:tooling\\a.ts\nFN:1,run\nFNDA:0,run\nDA:1,1\nDA:2,0\nDA:3,0\n" },
  );
  assert.equal(exitCode, 1);
  assert.deepEqual(lines, [
    "  CRAP   CC   Cov  Function",
    "  42.0    6    0%  run (tooling/a.ts:1)",
    "tooling/a.ts:1: CRAP score of run is 42, limit 15. Add tests or make the function simpler.",
    "CRAP check: 1 functions, 1 above 15",
  ]);
});

test("GitHub Actions gets a message that it shows at the line of the function", async (t) => {
  const { lines } = await checkTools(t, { "tooling/a.ts": COMPLEX }, { env: { GITHUB_ACTIONS: "true" } });
  assert.match(lines.at(-2)!, /^::error file=tooling\/a\.ts,line=1::CRAP score of run is 42, limit 15\./);
});

test("the check passes when the tests cover the functions, and reports the highest score first", async (t) => {
  const tools = { "tooling/a.ts": "const one = () => 1;\n", "tooling/b.ts": COMPLEX };
  const report = [
    "SF:tooling/a.ts",
    "FN:1,one",
    "FNDA:1,one",
    "DA:1,1",
    "end_of_record",
    "SF:tooling/b.ts",
    "FN:1,run",
    "FNDA:1,run",
    "DA:2,1",
    "DA:3,1",
    "end_of_record",
    "",
  ].join("\n");
  const { exitCode, lines } = await checkTools(t, tools, { report });
  assert.equal(exitCode, 0);
  assert.deepEqual(lines.slice(1), [
    "   6.0    6  100%  run (tooling/b.ts:1)",
    "   1.0    1  100%  one (tooling/a.ts:1)",
    "CRAP check: 2 functions, 0 above 15",
  ]);
});

const reportWith = (hits: number) =>
  [
    "SF:tooling/a.ts",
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

test("a tool with types in an inner folder is measured with the same limit", async (t) => {
  const tools = {
    "tooling/a.ts": "const one = () => 1;\n",
    "tooling/mutation/b.ts": COMPLEX.replace("run(a)", "run(a: Item | undefined): number"),
  };
  assert.equal((await checkTools(t, tools, { report: reportWith(1) })).exitCode, 0);
  const { exitCode, lines } = await checkTools(t, tools, { report: reportWith(0) });
  assert.equal(exitCode, 1);
  assert.equal(
    lines.at(-2),
    "tooling/mutation/b.ts:1: CRAP score of run is 42, limit 15. Add tests or make the function simpler.",
  );
});

test("a bad function fails the check only in a changed tool, and in a tool whose test changed", async (t) => {
  const tools = {
    "tooling/a.ts": "const one = () => 1;\n",
    "tooling/mutation/b.ts": `${COMPLEX}const small = () => 1;\n`,
  };
  const report = "SF:tooling/a.ts\nFN:1,one\nFNDA:1,one\nDA:1,1\nend_of_record\n";
  for (const changed of [["tooling/mutation/b.ts"], ["tooling/tests/mutation-b.test.ts"]]) {
    assert.equal((await checkTools(t, tools, { report, changed })).exitCode, 1, changed[0]);
  }
  const { exitCode, lines } = await checkTools(t, tools, {
    report,
    changed: ["tooling/a.ts", "tooling/tests/other.test.ts"],
  });
  assert.equal(exitCode, 0);
  assert.deepEqual(lines, [
    "No test loads tooling/mutation/b.ts, so its functions count as not covered.",
    "Above 15, but in tools that did not change:",
    "  42.0  run (tooling/mutation/b.ts:1)",
    "  CRAP   CC   Cov  Function",
    "   1.0    1  100%  one (tooling/a.ts:1)",
    "CRAP check: 1 functions, 0 above 15",
  ]);
});

test("the check fails before it runs a test when Git cannot say what changed", async (t) => {
  const { exitCode, lines, runs } = await checkTools(
    t,
    { "tooling/a.ts": "" },
    {
      find: () => {
        throw new Error("no origin/main");
      },
    },
  );
  assert.deepEqual([exitCode, lines, runs], [1, ["Error: cannot find the changed tools: no origin/main"], []]);
});

test("without Git, the command itself fails, so it asks Git what changed", async () => {
  const before = process.env["GIT_DIR"];
  process.env["GIT_DIR"] = path.join(os.tmpdir(), "no-such-repository");
  const lines: string[] = [];
  try {
    assert.equal(
      await main({
        tools: [],
        start: () => assert.fail("too late"),
        out: { log: () => {}, error: (text: string) => lines.push(text) },
      }),
      1,
    );
  } finally {
    if (before === undefined) delete process.env["GIT_DIR"];
    else process.env["GIT_DIR"] = before;
  }
  assert.match(lines.join("\n"), /^Error: cannot find the changed tools: /);
});

test("a stopped check is no pass, and the signal reaches the tests", async () => {
  const stop = new AbortController();
  const start: Options["start"] = async (_command, _args, _options, signal) => {
    assert.equal(signal, stop.signal);
    stop.abort();
    return { status: null };
  };
  const lines: string[] = [];
  const out = { log: (text: string) => lines.push(text), error: (text: string) => lines.push(text) };
  assert.equal(await main({ tools: [], find: () => ({}), start, signal: stop.signal, out }), 1);
  assert.deepEqual(lines, []);
});

test("a run that ended without an exit code or without a report is no pass", async (t) => {
  assert.equal((await checkTools(t, { "tooling/a.ts": "" }, { status: null })).exitCode, 1);
  await assert.rejects(() => checkTools(t, { "tooling/a.ts": "" }, { write: false }), /ENOENT/);
});

test("a tool that no test loads counts as not covered, and the report names it", async (t) => {
  const tools = { "tooling/a.ts": "const one = () => 1;\n", "tooling/b.ts": COMPLEX };
  const { exitCode, lines } = await checkTools(t, tools, { report: "SF:tooling/a.ts\nDA:1,1\n" });
  assert.equal(exitCode, 1);
  assert.equal(lines[0], "No test loads tooling/b.ts, so its functions count as not covered.");
  assert.equal(lines[2], "  42.0    6    0%  run (tooling/b.ts:1)");
});

const FAILED = "Error: the tests ended with an error, so there is no coverage for the CRAP check";

test("the check fails without scores when a test fails, because the coverage is then not complete", async (t) => {
  const { exitCode, lines, runs } = await checkTools(
    t,
    { "tooling/a.ts": "" },
    {
      status: 1,
      report: "SF:tooling/a.ts\n",
      tap: "TAP version 13\n# Subtest: a\nnot ok 1 - a\n1..1\n# tests 1\n# fail 1\n# start of coverage report\n# file | line %\n",
    },
  );
  assert.equal(exitCode, 1);
  assert.deepEqual(lines, ["# tests 1", "# fail 1", FAILED]);
  // A second try would hide the error.
  assert.equal(runs.length, 1);
});

test("the check says how Node ended when Node gives no reason", async (t) => {
  const tools = { "tooling/a.ts": "" };
  const failed = await checkTools(t, tools, { status: null, error: new Error("no memory") });
  assert.deepEqual([failed.exitCode, failed.lines], [1, ["Error: no memory", FAILED]]);
  const killed = await checkTools(t, tools, { status: null });
  assert.deepEqual([killed.exitCode, killed.lines], [1, ["Node gave no reason, but a signal ended it", FAILED]]);
  for (const tap of [undefined, "", "TAP version 13\n1..0\n", "TAP version 13\nok 1 - a\n"]) {
    const { exitCode, lines } = await checkTools(t, tools, { status: 7, ...(tap !== undefined && { tap }) });
    assert.deepEqual([exitCode, lines], [1, ["Node gave no reason, but it ended with the exit code 7", FAILED]]);
  }
});

test("the check shows the reason of Node when all tests pass, but a coverage file is damaged", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "crap-node-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  fs.mkdirSync(path.join(root, "tooling/tests"), { recursive: true });
  // Like a program that was killed while it wrote its coverage.
  fs.writeFileSync(
    path.join(root, "tooling/tests/a.test.ts"),
    `import fs from "node:fs";
import { test } from "node:test";
test("a", () => fs.writeFileSync(process.env.NODE_V8_COVERAGE + "/coverage-1-1767225600000-0.json", '{"result":['));
`,
  );
  // A process of its own, because its tests print to the output.
  const code = `import { main } from ${JSON.stringify(new URL("../check-crap-node.ts", import.meta.url).href)};
process.exitCode = await main({ root: ${JSON.stringify(root)}, tools: [], find: () => ({}) });`;
  // Node runs no tests inside of a test that has the first variable. The second would pass the damaged file on to our own coverage. Node
  // adds it again unless it is here.
  const env = { ...process.env, NODE_TEST_CONTEXT: undefined, NODE_V8_COVERAGE: undefined };
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    env,
    encoding: "utf8",
  });
  assert.equal(status, 1);
  assert.equal(stdout.trim(), ".");
  const lines = stderr.trim().split("\n");
  assert.match(lines[0]!, /^# Warning: Could not report code coverage\. SyntaxError: .*JSON/);
  assert.ok(lines.includes("# fail 0"));
  assert.equal(lines.at(-1), FAILED);
});

test("the coverage comes from all tests of the tools in one run, and covers tools named test-*.ts too", async (t) => {
  const { runs, root } = await checkTools(t, { "tooling/a.ts": "" });
  assert.equal(runs.length, 1);
  const { command, args, options, lcov } = runs[0]!;
  const tap = path.join(path.dirname(lcov), "tests.tap");
  assert.equal(command, process.execPath);
  assert.deepEqual(args, [
    "--disable-warning=MaxListenersExceededWarning",
    "--test",
    "--experimental-test-coverage",
    "--test-coverage-exclude=tooling/tests/**",
    "--test-reporter=lcov",
    `--test-reporter-destination=${lcov}`,
    "--test-reporter=dot",
    "--test-reporter-destination=stdout",
    "--test-reporter=tap",
    `--test-reporter-destination=${tap}`,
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
    "SF:tooling/a.ts",
    ...rows.map(({ line, name }) => `FN:${line},${name}`),
    ...rows.map(({ name, hits }) => `FNDA:${hits},${name}`),
    ...code.split("\n").map((_, index) => `DA:${index + 1},1`),
    "end_of_record",
    "",
  ].join("\n");
  const { lines } = await checkTools(t, { "tooling/a.ts": code }, { report });
  return Object.fromEntries(
    lines
      .map((line) => / (\d+)%  (\S+) \(/.exec(line))
      .filter((row) => row !== null)
      .map(([, percent, name]) => [String(name), Number(percent)] as const),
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
