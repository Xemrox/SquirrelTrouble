import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { checkRun, compareTests, main, readTestRun } from "../check-test-names.ts";

const START = Date.parse("2026-12-01T12:00:00Z");
const HEAD = "   0.000 2026-12-30 13:00:00; Factorio 2.1.28 (build 88205, linux64, headless)\n";
const RESULTS = [
  { path: "scripts.tests > nuts > fall", result: "passed" },
  { path: "scripts.tests > nuts > roll", result: "skipped" },
];

interface Options {
  payload?: object;
  timestamp?: number;
  tests?: { path: string; result: string }[];
}

/** Creates the files of a run that started at START and took 10 s. */
function createRun(
  t: TestContext,
  { payload = { mod: "nuts" }, timestamp = START + 9000, tests }: Options = {},
): string {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "test-names-"));
  t.after(() => fs.rmSync(data, { recursive: true }));
  const log = path.join(data, "factorio-current.log");
  const args = `   0.020 Program arguments: "factorio" "--test-arg" "FACTORIO_TEST:${JSON.stringify(payload)}" \n`;
  fs.writeFileSync(log, `${HEAD}${args}  10.000 Goodbye\n`);
  fs.utimesSync(log, new Date(START + 10_000), new Date(START + 10_000));
  const results = { timestamp: new Date(timestamp).toISOString(), tests: tests ?? RESULTS };
  fs.writeFileSync(path.join(data, "test-results.json"), JSON.stringify(results));
  return data;
}

const passed = (...names: string[]) => names.map((name) => ({ name, result: "passed" }));

test("reads the names without the file that FactorioTest puts before them", (t) => {
  assert.deepEqual(readTestRun(createRun(t)), {
    factorio: "2.1.28",
    startedAt: START,
    tests: [
      { name: "nuts > fall", result: "passed" },
      { name: "nuts > roll", result: "skipped" },
    ],
  });
});

test("refuses a folder without results or without a log", (t) => {
  const data = createRun(t);
  fs.rmSync(path.join(data, "factorio-current.log"));
  assert.throws(() => readTestRun(data), /factorio-current\.log/);
  fs.rmSync(path.join(data, "test-results.json"));
  assert.throws(() => readTestRun(data), /test-results\.json/);
});

test("refuses results of an earlier run, when the last one wrote none", (t) => {
  assert.throws(() => readTestRun(createRun(t, { timestamp: START - 1 })), /wrote no results/);
});

test("refuses a run of selected tests", (t) => {
  for (const config of [{ test_pattern: "(nuts)" }, { tag_whitelist: ["slow"] }, { tag_blacklist: ["slow"] }]) {
    assert.throws(() => readTestRun(createRun(t, { payload: { mod: "nuts", config } })), /only selected tests/);
  }
  assert.equal(readTestRun(createRun(t, { payload: { mod: "nuts", config: { game_speed: 9 } } })).tests.length, 2);
});

test("refuses a run with a game window, because its log does not show the filter", (t) => {
  const data = createRun(t);
  const log = path.join(data, "factorio-current.log");
  fs.writeFileSync(log, `${HEAD}   0.000 Goodbye\n`);
  fs.utimesSync(log, new Date(START), new Date(START));
  assert.throws(() => readTestRun(data), /window/);
});

test("accepts the same tests, new tests, and a skipped test that runs now", () => {
  assert.deepEqual(compareTests({ a: "passed", b: "skipped" }, {}, passed("a", "b", "c")), []);
  assert.deepEqual(compareTests({ b: "skipped" }, {}, [{ name: "b", result: "skipped" }]), []);
});

test("reports a missing test", () => {
  assert.deepEqual(compareTests({ a: "passed", b: "passed" }, {}, passed("a")), ["missing: b"]);
});

test("reports a test that passed in the Lua version and does not pass now", () => {
  for (const result of ["skipped", "failed", "todo"]) {
    assert.deepEqual(compareTests({ a: "passed" }, {}, [{ name: "a", result }]), [`${result}, but passed in Lua: a`]);
  }
  assert.deepEqual(compareTests({ a: "skipped" }, {}, [{ name: "a", result: "failed" }]), [
    "failed, but skipped in Lua: a",
  ]);
});

test("accepts a named replacement only when it exists and passes", () => {
  assert.deepEqual(compareTests({ a: "passed" }, { a: "b" }, passed("b")), []);
  assert.deepEqual(compareTests({ a: "passed" }, { a: "b" }, passed("c")), ["missing: b, which replaces: a"]);
  assert.deepEqual(compareTests({ a: "passed" }, { a: "b" }, [{ name: "b", result: "skipped" }]), [
    "skipped, but passed in Lua: b, which replaces: a",
  ]);
});

test("reports replacements that do not fit the record or the run", () => {
  assert.deepEqual(compareTests({ a: "passed" }, { typo: "a" }, passed("a")), [
    "replaced, but not a test of the Lua version: typo",
  ]);
  assert.deepEqual(compareTests({ a: "passed" }, { a: "b" }, passed("a", "b")), ["replaced, but still exists: a"]);
});

test("reports a recorded name that two tests have, because one of them could hide that the other is lost", () => {
  assert.deepEqual(compareTests({ a: "passed" }, {}, passed("a", "a", "new", "new")), ["2 tests have this name: a"]);
});

function createCheck(t: TestContext) {
  const data = createRun(t);
  const [record, replaced] = [path.join(data, "record.json"), path.join(data, "replaced.json")];
  fs.writeFileSync(record, JSON.stringify({ tests: { "nuts > fall": "passed" } }));
  fs.writeFileSync(replaced, "{}");
  const code = path.join(data, "code");
  fs.mkdirSync(code);
  fs.writeFileSync(path.join(code, "a.lua"), "");
  const setTime = (time: number) => {
    for (const entry of [path.join(code, "a.lua"), code]) fs.utimesSync(entry, new Date(time), new Date(time));
  };
  setTime(START - 1000);
  return { files: { data, record, replaced, code: [code] }, code, setTime };
}

test("checks the last run against the files", (t) => {
  const { files } = createCheck(t);
  assert.deepEqual(checkRun(files), []);
  fs.writeFileSync(files.record, JSON.stringify({ tests: { "nuts > gone": "passed" } }));
  assert.deepEqual(checkRun(files), ["missing: nuts > gone"]);
});

test("refuses a record without tests", (t) => {
  const { files } = createCheck(t);
  fs.writeFileSync(files.record, JSON.stringify({ tests: {} }));
  assert.throws(() => checkRun(files), /no tests/);
});

test("refuses results when only one of the folders with code changed, but not at the time of the start", (t) => {
  const { files, code, setTime } = createCheck(t);
  const other = path.join(files.data, "other");
  fs.mkdirSync(other);
  fs.utimesSync(other, new Date(START - 1000), new Date(START - 1000));
  setTime(START);
  assert.deepEqual(checkRun({ ...files, code: [code, other] }), []);
  setTime(START + 1000);
  assert.throws(() => checkRun({ ...files, code: [code, other] }), /changed after/);
});

test("refuses results that are older than the code, also after a test file was deleted", (t) => {
  const { files, code, setTime } = createCheck(t);
  setTime(START + 1000);
  assert.throws(() => checkRun(files), /changed after/);

  setTime(START - 1000);
  fs.rmSync(path.join(code, "a.lua"));
  assert.throws(() => checkRun(files), /changed after/);
});

/** Runs the command with a check that returns the problems or throws the error. Returns the exit code and the output. */
function command(args: string[], problems: string[] | Error) {
  const lines: string[] = [];
  const check = () => {
    if (problems instanceof Error) throw problems;
    return problems;
  };
  const status = main(args, check, {
    log: (text: string) => lines.push(`log ${text}`),
    error: (text: string) => lines.push(`error ${text}`),
  });
  return { status, lines };
}

test("the command passes when no test is lost", () => {
  assert.deepEqual(command([], []), { status: 0, lines: ["log Test names: no test of the Lua version is lost"] });
});

test("the command fails and prints each lost test", () => {
  const { status, lines } = command([], ["missing: a", "missing: b"]);
  assert.deepEqual([status, lines[0], lines.length], [1, "error missing: a\nmissing: b", 2]);
  assert.match(String(lines[1]), /^error Error: these tests of the Lua version are lost\./);
});

test("the command fails when the last run says nothing", () => {
  assert.deepEqual(command([], new Error("no run")), {
    status: 1,
    lines: ["error Error: cannot compare the names of the tests: no run"],
  });
});

test("the command refuses the filter of `pnpm test`, because it needs all tests", () => {
  const { status, lines } = command(["nuts"], []);
  assert.deepEqual([status, lines.length], [1, 1]);
  assert.match(String(lines[0]), /^error Error: this needs all tests\./);
});

test("the started tool passes only the arguments of the user on", () => {
  const tool = path.join(import.meta.dirname, "../check-test-names.ts");
  const start = (...args: string[]) => spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });
  const refused = /^Error: this needs all tests\./m;
  const filtered = start("nuts");
  assert.equal(filtered.status, 1);
  assert.match(filtered.stderr, refused);
  // The result depends on the last run on this computer.
  assert.doesNotMatch(start().stderr, refused);
});
