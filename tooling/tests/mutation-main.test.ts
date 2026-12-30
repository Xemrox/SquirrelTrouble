import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { instrument } from "../mutation/instrument.ts";
import { findFactorio, readWorkers, toResults, toWebPage } from "../mutation/main.ts";
import type { TestedChange } from "../mutation/measure.ts";

const FILE = "src/scripts/util/a.ts";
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
