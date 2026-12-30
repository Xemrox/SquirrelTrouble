// Fails when a function of a Node script, or of a tool in tooling/, is both complex and badly tested: `pnpm run check:crap:node`.
//
// It runs the tests of both with coverage, and needs no Factorio. The formula and the limit are those of check-crap.js.
// There is no baseline, so no function of a script may be above the limit. The same is true for each tool that changed since
// origin/main, or whose own test changed. Of the other tools, it only lists the functions above the limit.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { measureFunctions } = require("../tooling/functions.ts");
const { LIMIT, check, parseLcov, scoreFunctions } = require("./check-crap.js");
const { findChanges, toolsToTest } = require("./check-mutation.js");
const { buildMod } = require("../tooling/test-factorio.ts");
const { listNodeScripts, listTools } = require("./test-mutation.js");
const { runChild, runStoppable } = require("../tooling/stoppable.ts");

const ROOT = path.join(__dirname, "..");

// Returns {file: [{line, name, hits}]} with the calls of each function. For each file, Node writes all FN rows and then all
// FNDA rows in the same order. Names are not unique.
function parseCalls(report) {
  const calls = {};
  for (const part of report.split("end_of_record")) {
    const hits = [...part.matchAll(/^FNDA:(\d+)/gm)].map((row) => Number(row[1]));
    const functions = [...part.matchAll(/^FN:(\d+),(.*)$/gm)];
    calls[/^SF:(.*)$/m.exec(part)?.[1]] = functions.map(([, line, name], index) => ({ line: Number(line), name, hits: hits[index] }));
  }
  return calls;
}

// Returns whether the tests call the function. `calls` are those in its file. Node names some functions in another way, for
// example a constructor after its class. Then all calls in the line that belong to no other name must have hits.
// Node leaves out a function inside a function that no test calls.
function isCalled(fn, functions, calls) {
  const onLine = calls.filter(({ line }) => line === fn.start);
  const names = functions.filter(({ file, start }) => file === fn.file && start === fn.start).map(({ name }) => name);
  const sameName = onLine.filter(({ name }) => name === fn.name);
  const own = sameName.length > 0 ? sameName : onLine.filter(({ name }) => !names.includes(name));
  return own.length > 0 && own.every(({ hits }) => hits > 0);
}

// Runs all tests of the scripts and the tools together, because some of them use the code of the other folder. Returns their coverage
// report, or undefined when a test fails or the signal stops them.
async function measureCoverage(root, start, signal) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "crap-node-"));
  try {
    const lcov = path.join(folder, "lcov.info");
    const { status } = await start(process.execPath, [
      "--test", "--experimental-test-coverage",
      // Without an own pattern, Node leaves out every file named test-*.js, also our scripts.
      "--test-coverage-exclude=tools/tests/**", "--test-coverage-exclude=tooling/tests/**",
      "--test-reporter=lcov", `--test-reporter-destination=${lcov}`,
      "--test-reporter=dot", "--test-reporter-destination=stdout",
      "tools/tests/*.test.js", "tooling/tests/*.test.ts",
    ], { cwd: root, stdio: "inherit" }, signal);
    // On Windows, the report has paths with backslashes.
    return status === 0 ? fs.readFileSync(lcov, "utf8").replaceAll("\\", "/") : undefined;
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}

// Returns the exit code. The signal stops the check.
async function main({
  root = ROOT, scripts = listNodeScripts(), tools = listTools(), find = findChanges, build = buildMod, start = runChild, env = process.env, signal,
  out = console,
} = {}) {
  let judged;
  try {
    judged = [...scripts, ...toolsToTest(Object.keys(find()), tools).selected];
  } catch (error) {
    // Without the changes, a bad tool would look like an old one.
    out.error(`Error: cannot find the changed tools: ${error.message}`);
    return 1;
  }
  const files = [...scripts, ...tools];
  // Some of the Node tests read the built mod.
  if ((await build({ signal })) !== 0) return 1;
  const report = await measureCoverage(root, start, signal);
  if (signal?.aborted) return 1;
  if (report === undefined) {
    out.error("Error: the tests failed, so there is no coverage for the CRAP check");
    return 1;
  }
  const coverage = parseLcov(report);
  const calls = parseCalls(report);
  for (const file of files.filter((name) => !coverage[name])) out.log(`No test loads ${file}, so its functions count as not covered.`);

  const measured = files.flatMap((file) => measureFunctions(file, fs.readFileSync(path.join(root, file), "utf8")));
  // Node says that lines of a function ran when they also hold other code, for example the `;` after an arrow function.
  // So a function that no test calls gets its score without the coverage.
  const covered = scoreFunctions(measured, coverage);
  const notCovered = scoreFunctions(measured, {});
  const functions = measured
    .map((fn, index) => (isCalled(fn, measured, calls[fn.file] ?? []) ? covered : notCovered)[index])
    .sort((a, b) => b.crap - a.crap);
  const old = functions.filter(({ file, crap }) => !judged.includes(file) && crap > LIMIT);
  if (old.length > 0) out.log(`Above ${LIMIT}, but in tools that did not change:`);
  for (const { name, file, start: line, crap } of old) out.log(`  ${crap.toFixed(1)}  ${name} (${file}:${line})`);
  const { passed, lines } = check(functions.filter(({ file }) => judged.includes(file)), { onGitHub: env.GITHUB_ACTIONS, baselineFile: null });
  out.log(lines.join("\n"));
  return passed ? 0 : 1;
}

module.exports = { main };

if (require.main === module) runStoppable((signal) => main({ signal }), "CRAP check: stopped, no result");
