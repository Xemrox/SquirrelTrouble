// Builds the mod, runs all runtime tests, and writes the line coverage of the Lua code to ../.factorio-test/script-output/lcov.info.
const fs = require("node:fs");
const path = require("node:path");
const { factorioArgs } = require("../factorio-test.json");
const { LCOV } = require("./check-crap.js");
const { main: buildAndRun } = require("./test-factorio.js");

// Removes the files that exist only in the built mod, because TypeScriptToLua wrote them.
function keepSources(lcov, root) {
  const records = lcov.split(/(?<=end_of_record\n)/);
  return records.filter((record) => fs.existsSync(path.join(root, /SF:(.*)/.exec(record)[1]))).join("");
}

// Returns the exit code.
function main({ runTests = buildAndRun, report = LCOV, root = path.join(__dirname, "..") } = {}) {
  fs.rmSync(report, { force: true });
  // These arguments replace the ones in factorio-test.json, so pass those along.
  const status = runTests(["run", ...[...factorioArgs, "--enable-unsafe-lua-debug-api"].map((arg) => `--factorio-args=${arg}`)]);
  if (status !== 0) return status;
  if (!fs.existsSync(report)) {
    console.error(`Error: the test run wrote no coverage to ${report}`);
    return 1;
  }
  fs.writeFileSync(report, keepSources(fs.readFileSync(report, "utf8"), root));
  return 0;
}

module.exports = { main };

if (require.main === module) process.exitCode = main();
