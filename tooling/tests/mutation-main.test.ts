import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { instrument } from "../mutation/instrument.ts";
import { findFactorio, measureTypeScript, readWorkers, toResults, toWebPage } from "../mutation/main.ts";
import type { TestedChange } from "../mutation/measure.ts";

const FILE = "src/scripts/util/a.ts";
// The mutation tests run this file in a folder without Git.
const findCommit = () => "abc";
const SOURCE = "export const f = (a: number) =>\n  a + 1;\n";
const change = (status: TestedChange["status"], replacement = "a - 1"): TestedChange => ({
  id: "0",
  mutatorName: "ArithmeticOperator",
  replacement,
  location: { start: { line: 2, column: 3 }, end: { line: 2, column: 8 } },
  status,
  statusReason: "",
});

test("the results have the format of a Lua script", () => {
  const mutants = [change("Killed"), change("Timeout"), change("Survived"), change("NoCoverage", "{\n  b;\n}")];
  const { id, mutatorName, replacement, location } = change("Killed", "a / /x/");
  const leftOut = [{ id, mutatorName, replacement, location, reason: "Unsupported" }];
  assert.deepEqual(toResults({ source: SOURCE, mutants, leftOut }, FILE, "abc"), {
    file: FILE,
    commit: "abc",
    score: 50,
    mutants: 4,
    noticed: 2,
    timedOut: 1,
    survivors: [
      { line: 2, column: 2, code: "a + 1;", operator: "ArithmeticOperator", original: "a + 1", replacement: "a - 1" },
      {
        line: 2,
        column: 2,
        code: "a + 1;",
        operator: "ArithmeticOperator",
        original: "a + 1",
        replacement: "{ … } #a22b1e1f",
      },
    ],
    mutantLines: [2, 2, 2, 2],
    changeLines: [[2], [2], [2], [2]],
    untranslatable: [
      { line: 2, column: 2, operator: "ArithmeticOperator", replacement: "a / /x/", reason: "Unsupported" },
    ],
  });
});

test("a change over several lines counts for each of them, with the positions of Stryker", async () => {
  const source = "export const f = () => {\n  return a() &&\n    b() &&\n    c();\n};\n";
  const { changes } = await instrument(source);
  const mutants = changes.map((item) => ({ ...item, status: "Survived" as const, statusReason: "" }));
  const results = toResults({ source, mutants, leftOut: [] }, FILE, "abc");
  const lines = results.changeLines.map(String);
  // The block of the function, and changes of the whole condition and of its first part.
  assert.deepEqual([...new Set(lines)].toSorted(), ["1", "2,3", "2,3,4"]);
});

test("the web page holds the code and the changes, also when the code contains HTML", () => {
  const page = toWebPage(
    {
      source: 'const a = "</script>";',
      mutants: [change("Survived")],
      leftOut: [{ ...change("Killed"), reason: "Bad" }],
    },
    FILE,
  );
  const data = /\.report = (.*);<\/script>/.exec(page)?.[1] ?? "";
  const report: { files: Record<string, { source: string; mutants: { status: string }[] }> } = JSON.parse(data);
  assert.equal(report.files[FILE]?.source, 'const a = "</script>";');
  assert.deepEqual(
    report.files[FILE]?.mutants.map(({ status }) => status),
    ["Survived", "CompileError"],
  );
  assert.doesNotMatch(data, /</);
});

test("the Factorio for Linux comes first, and a missing one is an error", () => {
  const [here, missing] = [import.meta.filename, "/missing/factorio"];
  assert.equal(findFactorio({ FACTORIO_PATH: here }), here);
  assert.equal(findFactorio({ FACTORIO_PATH: missing, FACTORIO_LINUX_PATH: here }), here);
  for (const env of [{}, { FACTORIO_PATH: missing }]) assert.throws(() => findFactorio(env), /FACTORIO_PATH/);
});

test("a Factorio of Windows works only on Windows", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const factorio = path.join(folder, "factorio.exe");
  fs.writeFileSync(factorio, "");
  assert.equal(findFactorio({ FACTORIO_PATH: factorio }, "win32"), factorio);
  assert.throws(() => findFactorio({ FACTORIO_PATH: factorio }, "linux"), /in WSL FACTORIO_LINUX_PATH/);
});

test("the number of games at the same time must be a positive integer", () => {
  assert.deepEqual([readWorkers(), readWorkers("2")], [4, 2]);
  for (const value of ["0", "-1", "1.5", "many", ""]) assert.throws(() => readWorkers(value), /WORKERS must be/, value);
});

const POSITION = "src/scripts/util/position.ts";
const NEAREST = "src/scripts/util/nearest.ts";
const { signal } = new AbortController();
const measured = { source: SOURCE, mutants: [change("Killed")], leftOut: [] };

function createReports(t: TestContext) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "mutation-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  for (const name of ["util-position.ts.json", "util-position.ts.html", "util-nearest.ts.json", "missing.ts.json"]) {
    fs.writeFileSync(path.join(folder, name), "old");
  }
  t.mock.method(console, "log", () => {});
  const { mock } = t.mock.method(console, "error", () => {});
  return {
    folder,
    list: () => fs.readdirSync(folder).toSorted(),
    errors: () => mock.calls.map(({ arguments: [message] }) => String(message)),
  };
}

test("each module gets its own results, and one without a result is named and does not hide the others", async (t) => {
  const { folder, list, errors } = createReports(t);
  const results = await measureTypeScript([NEAREST, "src/scripts/missing.ts", POSITION, POSITION], {
    signal,
    findCommit,
    folder,
    async measure(modules, { report }) {
      assert.deepEqual(modules, [NEAREST, POSITION]);
      assert.deepEqual(list(), [], "old results are deleted before the run");
      report(POSITION, measured);
      assert.deepEqual(list(), ["util-position.ts.html", "util-position.ts.json"]);
      report(NEAREST, new Error("The build broke"));
    },
  });
  assert.deepEqual(
    results.map(({ file, score }) => [file, score]),
    [[POSITION, 100]],
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, "util-position.ts.json"), "utf8")), results[0]);
  assert.deepEqual(errors(), [
    "Error: no result for src/scripts/missing.ts: there is no such module",
    `Error: no result for ${NEAREST}: The build broke`,
  ]);
});

test("results that cannot be written are an error of their module only", async (t) => {
  const { folder, errors } = createReports(t);
  const results = await measureTypeScript([NEAREST, POSITION], {
    signal,
    findCommit,
    folder,
    async measure(_, { report }) {
      fs.mkdirSync(path.join(folder, "util-nearest.ts.json"));
      report(NEAREST, measured);
      report(POSITION, measured);
    },
  });
  assert.deepEqual(
    results.map(({ file }) => file),
    [POSITION],
  );
  assert.equal(errors().length, 1);
  assert.match(errors()[0]!, /^Error: no result for src\/scripts\/util\/nearest\.ts: EISDIR/);
});

test("an error that stops the run keeps the results from before it, and no old ones", async (t) => {
  const { folder, list, errors } = createReports(t);
  const results = await measureTypeScript([NEAREST, POSITION], {
    signal,
    findCommit,
    folder,
    async measure(_, { report }) {
      report(NEAREST, measured);
      throw new Error("The disk is full");
    },
  });
  assert.deepEqual(
    results.map(({ file }) => file),
    [NEAREST],
  );
  assert.deepEqual(list(), ["missing.ts.json", "util-nearest.ts.html", "util-nearest.ts.json"]);
  assert.deepEqual(errors(), ["Error: The disk is full"]);
});

test("without a module nothing runs", async (t) => {
  const { folder } = createReports(t);
  const files = ["src/tests/scene.ts", "src/scripts"];
  const options = { signal, folder, measure: () => assert.fail("nothing to measure") };
  assert.deepEqual(await measureTypeScript(files, options), []);
});
