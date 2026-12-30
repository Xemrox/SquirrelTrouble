// Prints the metrics of the last `pnpm run check:crap` and `pnpm run test:branches` as one line of JSON, for the dashboard.
// It leaves out the TypeScript functions, because the dashboard shows only the Lua functions yet.
const fs = require("node:fs");
const path = require("node:path");
const { LIMIT, scoreMod } = require("./check-crap.js");
const { readCommit } = require("./read-commit.js");
const { DATA } = require("./test-factorio.js");

// Adds `branches` and `taken` to each function. A branch belongs to the innermost function around it.
function countBranches(functions, report) {
  const result = functions.map((fn) => ({ ...fn, branches: 0, taken: 0 }));
  let file;
  for (const row of report.split("\n")) {
    if (row.startsWith("SF:")) file = row.slice(3);
    if (!row.startsWith("BRDA:")) continue;
    const [line, , , taken] = row.slice(5).split(",").map(Number);
    const [inner] = result
      .filter((fn) => fn.file === file && fn.start <= line && line <= fn.end)
      .sort((a, b) => a.end - a.start - (b.end - b.start));
    if (!inner) continue;
    inner.branches += 1;
    if (taken > 0) inner.taken += 1;
  }
  return result;
}

function summarize(functions, tests) {
  const sum = (key) => functions.reduce((total, fn) => total + fn[key], 0);
  const percent = (part, whole) => Math.round((sum(part) / sum(whole)) * 1000) / 10;
  return {
    tests: tests.passed,
    lineCoverage: percent("hit", "lines"),
    branchCoverage: percent("taken", "branches"),
    functions: functions.length,
    limit: LIMIT,
    aboveLimit: functions.filter((fn) => fn.crap > LIMIT).length,
    details: functions.map(({ name, file, start, complexity, crap, lines, hit, branches, taken }) => ({
      name, file: file.replace("squirrel_madness/scripts/", ""), line: start, complexity, crap, lines, hit, branches, taken,
    })),
  };
}

module.exports = { countBranches, summarize };

if (require.main === module) {
  const { summary } = JSON.parse(fs.readFileSync(path.join(DATA, "test-results.json"), "utf8"));
  const report = fs.readFileSync(path.join(DATA, "script-output/branches.info"), "utf8");
  const functions = countBranches(scoreMod(), report);
  console.log(JSON.stringify({ ...readCommit(), ...summarize(functions, summary) }));
}
