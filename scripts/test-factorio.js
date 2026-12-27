// Runs FactorioTest on every system: `node scripts/test-factorio.js run [options] [filter...]`.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { parseEnv } = require("node:util");
const { findLateRequires, printFindings, readMod } = require("./check-lua-rules.js");

const ROOT = path.join(__dirname, "..");
const LOG = path.join(ROOT, "../.factorio-test/factorio-current.log");
const RESULTS = path.join(ROOT, "../.factorio-test/test-results.json");

function command(args) {
  if (process.platform !== "win32") {
    return ["bash", ["scripts/test-factorio.sh", ...args]];
  }
  // On Windows, `bash` can be the one of WSL, which cannot use this Node installation.
  const envFile = path.join(ROOT, ".env.local");
  // The file wins over a system variable, as in test-factorio.sh. process.loadEnvFile does the opposite.
  if (fs.existsSync(envFile)) Object.assign(process.env, parseEnv(fs.readFileSync(envFile, "utf8")));
  // Without a path, factorio-test-cli searches for Factorio.
  const factorio = process.env.FACTORIO_PATH ? ["--factorio-path", process.env.FACTORIO_PATH] : [];
  // The path comes first, because an option such as --factorio-args takes all values after it.
  return [process.execPath, ["node_modules/factorio-test-cli/cli.js", args[0], ...factorio, ...args.slice(1)]];
}

// Factorio ignores prototype fields that it does not know, for example misspelled
// ones. factorio-test.json makes it list them in its log; any entry fails the run.
function checkUnusedPrototypeFields() {
  const log = fs.readFileSync(LOG, "utf8");
  if (!log.includes("Finished checking unused prototype data")) {
    console.error(`Error: no check for unused prototype fields in ${LOG}`);
    return 1;
  }
  const unused = log.match(/Value ROOT.* was not used\./g);
  if (unused) {
    console.log(unused.join("\n"));
    console.error("Error: Factorio does not use the prototype fields above");
    return 1;
  }
  return 0;
}

// FactorioTest calls a run in which no test ran a success, for example with a typing mistake in the filter.
// Without an output file, or after the watch mode, there are no new results to check.
function checkSomeTestPassed(resultsBefore) {
  if (modifiedAt(RESULTS) === resultsBefore) return 0;
  if (JSON.parse(fs.readFileSync(RESULTS, "utf8")).summary.passed > 0) return 0;
  console.error("Error: no test passed. Does the filter match the name of a test? It is a Lua pattern, so write `.` for a space.");
  return 1;
}

const modifiedAt = (file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;

// Temporary code often starts without a lint run, so the check for this crash runs here too.
const lateRequires = findLateRequires(readMod());
if (lateRequires.length > 0) {
  printFindings(lateRequires);
  console.error("Error: Factorio was not started, because the require above would crash it");
  process.exit(1);
}

const resultsBefore = modifiedAt(RESULTS);
const { status, error } = spawnSync(...command(process.argv.slice(2)), { cwd: ROOT, stdio: "inherit" });
if (error) throw error;
process.exitCode = status === 0 ? checkSomeTestPassed(resultsBefore) || checkUnusedPrototypeFields() : (status ?? 1);
