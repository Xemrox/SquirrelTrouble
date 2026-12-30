const test = require("node:test");
const assert = require("node:assert/strict");
const { parseLcov, scoreFunctions } = require("../../tooling/check-crap.ts");
const { countBranches, summarize } = require("../../scripts/collect-metrics.js");

const FILE = "src/scripts/a.ts";
// The branch coverage of conditions in these lines. `taken` says which of their two outcomes happened.
const report = (...conditions) => conditions
  .map(({ file = FILE, line, taken = [1, 0] }) => `SF:${file}\n${taken.map((hits, branch) => `BRDA:${line},1,${branch},${hits}\n`).join("")}end_of_record\n`)
  .join("");

test("the coverage includes the lines and branches of functions that no test calls", () => {
  const functions = scoreFunctions(
    [
      { file: FILE, name: "tested", complexity: 2, start: 1, end: 4 },
      { file: FILE, name: "untested", complexity: 4, start: 6, end: 11 },
    ],
    parseLcov(`SF:${FILE}\nDA:2,1\nDA:3,1\nDA:4,1\nend_of_record\n`)
  );
  const branches = report({ line: 2, taken: [1, 1] }, { line: 7, taken: [0, 0] });
  const metrics = summarize(countBranches(functions, branches), { passed: 12 });

  assert.equal(metrics.lineCoverage, 42.9);
  assert.equal(metrics.branchCoverage, 50);
  assert.equal(metrics.tests, 12);
  assert.equal(metrics.functions, 2);
  assert.equal(metrics.aboveLimit, 1);
  assert.deepEqual(metrics.details.map((fn) => [fn.name, fn.taken, fn.branches]), [["tested", 2, 2], ["untested", 0, 2]]);
});

test("a branch counts for the innermost function only", () => {
  const functions = [
    { file: FILE, name: "outer", start: 1, end: 9 },
    { file: FILE, name: "inner", start: 4, end: 5 },
  ];
  const branches = report({ line: 4 }, { line: 8, taken: [1, 1] });
  const count = (list) => countBranches(list, branches).map((fn) => [fn.name, fn.taken, fn.branches]);
  assert.deepEqual(count(functions), [["outer", 2, 2], ["inner", 1, 2]]);
  assert.deepEqual(count(functions.toReversed()), [["inner", 1, 2], ["outer", 2, 2]]);
});

test("a branch outside of all functions or in another file counts for no function", () => {
  const functions = [{ file: FILE, name: "run", start: 3, end: 5 }];
  const branches = report({ line: 2 }, { line: 3 }, { line: 5 }, { line: 6 }, { file: "src/scripts/b.ts", line: 4 });
  assert.deepEqual(countBranches(functions, branches).map((fn) => [fn.taken, fn.branches]), [[2, 4]]);
});

test("only the rows of branches count as branches", () => {
  const rows = `SF:${FILE}\nDA:4,1\nBRDA:4,1,0,1\nLF:4\nend_of_record\n`;
  assert.equal(countBranches([{ file: FILE, name: "run", start: 1, end: 9 }], rows)[0].branches, 1);
});

test("the totals add up all functions, and the details name the file without the folder of the scripts", () => {
  const fn = { file: FILE, complexity: 3, lines: 4, hit: 3, branches: 2, taken: 1 };
  const functions = [{ name: "bad", start: 7, crap: 15.1 }, { name: "at the limit", start: 1, crap: 15 }, { name: "good", start: 4, crap: 3 }];
  const metrics = summarize(functions.map((values) => ({ ...fn, ...values })), { passed: 1 });
  assert.deepEqual([metrics.lineCoverage, metrics.branchCoverage, metrics.limit, metrics.aboveLimit], [75, 50, 15, 1]);
  assert.deepEqual(metrics.details[0], { name: "bad", file: "a.ts", line: 7, complexity: 3, crap: 15.1, lines: 4, hit: 3, branches: 2, taken: 1 });
});
