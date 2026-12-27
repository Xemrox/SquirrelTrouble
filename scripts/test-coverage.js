// Runs all runtime tests and writes line coverage to ../.factorio-test/script-output/lcov.info.
const fs = require("node:fs");
const { factorioArgs } = require("../factorio-test.json");
const { LCOV } = require("./check-crap.js");
const { run } = require("./test-factorio.js");

fs.rmSync(LCOV, { force: true });
// These arguments replace the ones in factorio-test.json, so pass those along.
const status = run(["run", ...[...factorioArgs, "--enable-unsafe-lua-debug-api"].map((arg) => `--factorio-args=${arg}`)]);
if (status !== 0) process.exit(status);
if (!fs.existsSync(LCOV)) {
  console.error(`Error: the test run wrote no coverage to ${LCOV}`);
  process.exit(1);
}
