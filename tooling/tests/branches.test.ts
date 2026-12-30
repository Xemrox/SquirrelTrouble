import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { addRecorder, findConditions, readModules, RECORDER, report, type Module } from "../branches.ts";
import { parse } from "../functions.ts";

const FILE = "src/scripts/a.ts";
const find = (code: string) => [...findConditions(FILE, parse(FILE, code)).values()];
/** The conditions as `<line> <code> <second outcome>`. */
const list = (code: string) => find(code).map(({ line, text, second }) => `${line} ${text} ${second}`);

test("finds the conditions of statements and of `? :`", () => {
  assert.deepEqual(
    list(
      "if (a) x();\nelse if (b) x();\nwhile (c) x();\ndo x(); while (d);\nfor (; e; ) x();\nfor (;;) x();\nf ? 1 : 2;",
    ),
    ["1 a false", "2 b false", "3 c false", "4 d false", "5 e false", "7 f false"],
  );
});

test("finds the left side of the logical operators, an outer condition before the inner ones", () => {
  assert.deepEqual(list("if (a && (b || c)) x();\nd ?? e;"), [
    "1 a && (b || c) false",
    "1 a false",
    "1 b false",
    "2 d nil",
  ]);
  assert.deepEqual(list("a &&= 1;\nb ||= 1;\nc ??= 1;"), ["1 a false", "2 b false", "3 c nil"]);
  assert.deepEqual(
    find("a.b ??= c && d;").map(({ assigned }) => assigned),
    [true, false],
  );
});

test("finds what stands before `?.`, but not a method that is called with `?.()`", () => {
  assert.deepEqual(list("a?.b.c?.[d];\nf?.();\na.m?.();\na.b;\nf();"), ["1 a?.b.c nil", "1 a nil", "2 f nil"]);
});

test("a constant has only one outcome, so it is no condition", () => {
  assert.deepEqual(list('while (true) x();\nif ((false)) x();\n0 || 1;\n"" || `a`;\n`a` || 1;\nnull ?? 1;'), []);
});

test("other loops, operators and defaults are no conditions", () => {
  assert.deepEqual(
    list("for (const a of b) x();\nfor (const a in b) x();\nlet c = a + b;\nc += 1;\nconst f = (d = 1) => d;"),
    [],
  );
});

test("names the line where the condition itself starts, and shortens its code", () => {
  const long = `x(${"1234567890, ".repeat(9)}1)`;
  assert.deepEqual(list(`if (\n  // why\n  a &&\n    b\n) x();\n${long} && a;`), [
    "3 a && b false",
    "3 a false",
    `6 ${long.slice(0, 77)}... false`,
  ]);
  assert.deepEqual(list(`${"a".repeat(80)} && a;`), [`1 ${"a".repeat(80)} false`]);
});

const makeModule = (code: string, file = FILE): Module => ({
  file,
  code,
  conditions: [...findConditions(file, parse(file, code)).values()],
});

test("the report has a row for each outcome, and names the outcomes that never happened", () => {
  const modules = [
    makeModule("if (always) x();\nif (never) x();\nif (both) x();\nif (unreached) x();\nset ?? 1;\nunset ?? 1;"),
    makeModule("x();", "src/scripts/none.ts"),
    makeModule("if (other) x();", "src/scripts/b.ts"),
  ];
  const happened = ["#1+", "#2-", "#3+", "#3-", "#5+", "#6-"].map((key) => FILE + key);
  const { lcov, summary } = report(modules, new Set(happened));
  assert.equal(
    lcov,
    `SF:${FILE}\nBRDA:1,1,0,1\nBRDA:1,1,1,0\nBRDA:2,2,0,0\nBRDA:2,2,1,1\nBRDA:3,3,0,1\nBRDA:3,3,1,1\nBRDA:4,4,0,0\nBRDA:4,4,1,0\n` +
      "BRDA:5,5,0,1\nBRDA:5,5,1,0\nBRDA:6,6,0,0\nBRDA:6,6,1,1\nend_of_record\n" +
      "SF:src/scripts/b.ts\nBRDA:1,1,0,0\nBRDA:1,1,1,0\nend_of_record\n",
  );
  assert.deepEqual(summary.split("\n"), [
    `${FILE}:1: never false: always`,
    `${FILE}:2: never true: never`,
    `${FILE}:4: never reached: unreached`,
    `${FILE}:5: never nil: set`,
    `${FILE}:6: always nil: unset`,
    "src/scripts/b.ts:1: never reached: other",
    "Conditions: 6 of 14 outcomes happened in the tests.",
  ]);
});

test("reads the modules of src/scripts/, and puts the recorder in front of each stage", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "branches-"));
  t.after(() => fs.rmSync(root, { recursive: true }));
  const files = {
    "src/scripts/inner/a.ts": "if (a) x();\n",
    "src/scripts/types.d.ts": "declare const a: 1;\n",
    "src/prototypes/b.ts": "if (a) x();\n",
    "mod/control.lua": "x()\n",
    "mod/data-updates.lua": "y()\n",
    "mod/scripts/data.lua": "z()\n",
    "mod/scripts/tests.lua": "tests()\n",
  };
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), content);
  }
  assert.deepEqual(readModules(root), [makeModule("if (a) x();\n", "src/scripts/inner/a.ts")]);

  addRecorder(path.join(root, "mod"));
  const read = (file: string) => fs.readFileSync(path.join(root, "mod", file), "utf8");
  assert.deepEqual(
    [read("control.lua"), read("data-updates.lua"), read("scripts/data.lua")],
    [`${RECORDER}x()\n`, `${RECORDER}y()\n`, "z()\n"],
  );
  assert.match(read("scripts/tests.lua"), /^tests\(\)\n\nafter_all\(/);
  assert.doesNotMatch(RECORDER, /\n/);
  assert.deepEqual(fs.readdirSync(path.join(root, "mod")).toSorted(), ["control.lua", "data-updates.lua", "scripts"]);
});
