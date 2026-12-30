// Builds the mod, runs all runtime tests, and writes the line coverage of the Lua and TypeScript code to
// ../.factorio-test/script-output/lcov.info. The CRAP check also gets the coverage of each TypeScript function, beside this file.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { factorioArgs } = require("../factorio-test.json");
const { measureModules, readModules } = require("../tooling/typescript-coverage.ts");
const { LCOV, TYPESCRIPT } = require("./check-crap.js");
const { BUILT_MOD, buildMod, run } = require("../tooling/test-factorio.ts");
const { runStoppable } = require("../tooling/stoppable.ts");

// Removes the files that exist only in the built mod, because TypeScriptToLua wrote them.
function keepSources(lcov, root) {
  const records = lcov.split(/(?<=end_of_record\n)/);
  return records.filter((record) => fs.existsSync(path.join(root, /SF:(.*)/.exec(record)[1]))).join("");
}

// Reading fails when a file is gone, and that is a change too.
function isUnchanged(before, read) {
  try {
    return isDeepStrictEqual(read(), before);
  } catch {
    return false;
  }
}

// Returns the exit code. The signal stops the build and the game.
async function main({
  build = buildMod, runTests = run, readCode = readModules, measure = measureModules,
  report = LCOV, typescript = TYPESCRIPT, root = path.join(__dirname, ".."), signal,
} = {}) {
  for (const old of [report, typescript]) fs.rmSync(old, { force: true });
  const buildStatus = await build({ signal });
  if (buildStatus !== 0) return buildStatus;
  const modules = readCode(root, BUILT_MOD);

  // These arguments replace the ones in factorio-test.json, so pass those along.
  const status = await runTests(["run", "--mod-path", BUILT_MOD, ...[...factorioArgs, "--enable-unsafe-lua-debug-api"].map((arg) => `--factorio-args=${arg}`)], { signal });
  if (status !== 0) return status;
  if (!fs.existsSync(report)) {
    console.error(`Error: the test run wrote no coverage to ${report}`);
    return 1;
  }
  const measured = fs.readFileSync(report, "utf8");
  if (!isUnchanged(modules, () => readCode(root, BUILT_MOD))) {
    fs.rmSync(report);
    console.error("Error: src/scripts/ or the built mod changed during the run, so the coverage does not fit the code. Run the command again.");
    return 1;
  }
  const { coverage, lcov } = measure(modules, measured);
  fs.writeFileSync(report, keepSources(measured, root) + lcov);
  fs.writeFileSync(typescript, `${JSON.stringify(coverage, null, 2)}\n`);
  return 0;
}

module.exports = { main };

if (require.main === module) runStoppable((signal) => main({ signal }), "Coverage: stopped, no result");
