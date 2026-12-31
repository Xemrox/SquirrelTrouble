import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize, type Report } from "../mutation-results.ts";

const FILE = "src/scripts/a.ts";
const CODE = "function f(a?: number) {\n  if (a === undefined) return undefined;\n  return a + 1;\n}\n";

function mutant(category: string, line: number, column: number, original: string, replacement: string) {
  return {
    id: `${line}${column}${replacement}`,
    operator: "op",
    line,
    column,
    original,
    replacement,
    category,
    lines: [line],
  };
}

function run(...results: Report["results"]) {
  return summarize({ results }, CODE, FILE, "abc");
}

test("a survivor is stored with its change and the code of its line, in the order of the file", () => {
  const { survivors } = run(
    mutant("survived", 3, 12, "+", "-"),
    mutant("killed", 3, 12, "+", "*"),
    mutant("survived", 2, 8, "===", "<="),
  );

  assert.deepEqual(survivors, [
    {
      line: 2,
      column: 8,
      code: "if (a === undefined) return undefined;",
      operator: "op",
      original: "===",
      replacement: "<=",
    },
    { line: 3, column: 12, code: "return a + 1;", operator: "op", original: "+", replacement: "-" },
  ]);
});

test("a change of undefined to undefined counts neither for the score nor as a survivor", () => {
  const results = run(
    mutant("survived", 2, 27, "undefined", "undefined"),
    mutant("survived", 2, 8, "===", "<="),
    mutant("killed", 3, 12, "+", "-"),
  );

  assert.equal(results.score, 50);
  assert.equal(results.mutants, 2);
  assert.equal(results.noticed, 1);
  assert.equal(results.survivors.length, 1);
});

test("a change that makes the tests hang counts as noticed", () => {
  const results = run(mutant("timed_out", 3, 12, "+", "-"), mutant("killed", 3, 12, "+", "*"));

  assert.equal(results.score, 100);
  assert.equal(results.timedOut, 1);
});

test("a score just below the target is not rounded up to it", () => {
  const noticed = Array.from({ length: 1999 }, (_, column) => mutant("killed", 3, column, "+", "-"));
  const missed = Array.from({ length: 501 }, (_, column) => mutant("survived", 2, column, "===", "<="));

  assert.equal(run(...noticed, ...missed).score, 79.9);
});

test("a change that could not be tested is an error", () => {
  assert.throws(() => run(mutant("error", 3, 12, "+", "-")), /line 3: no result/);
});

test("the results hold the line of each change that counts", () => {
  const { mutantLines } = run(
    mutant("killed", 3, 12, "+", "-"),
    mutant("survived", 2, 8, "===", "<="),
    mutant("survived", 2, 27, "undefined", "undefined"),
  );
  assert.deepEqual(mutantLines, [2, 3]);
});

test("the results name the file and the commit", () => {
  const { file, commit } = run(mutant("killed", 3, 12, "+", "-"));
  assert.deepEqual([file, commit], [FILE, "abc"]);
});

test("survivors in the same line are sorted by their column, and then by their id", () => {
  const changes: [number, string][] = [
    [12, "c"],
    [8, "b"],
    [12, "a"],
    [12, "b"],
  ];
  const survivors = changes.map(([column, id]) => ({ ...mutant("survived", 3, column, "+", id), id }));
  assert.deepEqual(
    run(...survivors).survivors.map(({ column, replacement }) => [column, replacement]),
    [
      [8, "b"],
      [12, "a"],
      [12, "b"],
      [12, "c"],
    ],
  );
});

test("a script without anything to change has the full score", () => {
  assert.equal(run().score, 100);
});

test("a survivor in a line that the code does not have is an error", () => {
  assert.throws(
    () => run(mutant("survived", 9, 0, "+", "-")),
    /src\/scripts\/a\.ts has no line 9, but the report names a change there/,
  );
});
