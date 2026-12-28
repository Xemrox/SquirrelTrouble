// Fails when a function of a Node script is both complex and badly tested: `npm run check:crap:node`.
//
// It runs the Node tests with coverage, and needs no Factorio. The formula and the limit are those of check-crap.js.
// There is no baseline, so no function may be above the limit.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const acorn = require("acorn");
const { check, parseLcov, scoreFunctions } = require("./check-crap.js");
const { listNodeScripts } = require("./test-mutation.js");

const ROOT = path.join(__dirname, "..");

const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const BRANCHES = new Set([
  "IfStatement", "ConditionalExpression", "ForStatement", "ForInStatement", "ForOfStatement",
  "WhileStatement", "DoWhileStatement", "CatchClause", "LogicalExpression",
]);
const LOGICAL_ASSIGNMENTS = new Set(["&&=", "||=", "??="]);

const isBranch = (node) =>
  BRANCHES.has(node.type) ||
  (node.type === "SwitchCase" && node.test !== null) ||
  LOGICAL_ASSIGNMENTS.has(node.operator) ||
  node.optional === true;

// Returns the value that the node assigns, and the variable, key, or left side of `=` that gets it and names a function.
const assignmentOf = (node) => ({
  target: node.id ?? node.key ?? (node.operator === "=" ? node.left : undefined),
  value: node.init ?? node.value ?? node.right,
});

// Returns the functions in the code of a Node script with their cyclomatic complexity.
function measureNodeFunctions(file, code) {
  const functions = [];

  function visit(node, current, name) {
    if (FUNCTIONS.has(node.type)) {
      const { start, end } = node.loc;
      current = { file, name: node.id?.name ?? name ?? "(anonymous)", complexity: 1, start: start.line, end: end.line };
      functions.push(current);
    } else if (current && isBranch(node)) {
      current.complexity += 1;
    }
    const { target, value } = assignmentOf(node);
    for (const child of Object.values(node).flat()) {
      if (child?.type) visit(child, current, target && child === value ? code.slice(target.start, target.end) : undefined);
    }
  }

  visit(acorn.parse(code, { ecmaVersion: "latest", sourceType: "commonjs", locations: true }));
  return functions;
}

// Runs all Node tests and returns the coverage of the scripts that they load, or undefined when a test fails.
function measureCoverage(root, start) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "crap-node-"));
  try {
    const lcov = path.join(folder, "lcov.info");
    const { status } = start(process.execPath, [
      "--test", "--experimental-test-coverage",
      // Without an own pattern, Node leaves out every file named test-*.js, also our scripts.
      "--test-coverage-exclude=tools/tests/**",
      "--test-reporter=lcov", `--test-reporter-destination=${lcov}`,
      "--test-reporter=dot", "--test-reporter-destination=stdout",
      "tools/tests/*.test.js",
    ], { cwd: root, stdio: "inherit" });
    // On Windows, the report has paths with backslashes.
    return status === 0 ? parseLcov(fs.readFileSync(lcov, "utf8").replaceAll("\\", "/")) : undefined;
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}

// Returns the exit code.
function main({ root = ROOT, files = listNodeScripts(), start = spawnSync, env = process.env, out = console } = {}) {
  const coverage = measureCoverage(root, start);
  if (!coverage) {
    out.error("Error: the Node tests failed, so there is no coverage for the CRAP check");
    return 1;
  }
  for (const file of files.filter((name) => !coverage[name])) out.log(`No test loads ${file}, so its functions count as not covered.`);

  const measured = files.flatMap((file) => measureNodeFunctions(file, fs.readFileSync(path.join(root, file), "utf8")));
  const functions = scoreFunctions(measured, coverage).sort((a, b) => b.crap - a.crap);
  const { passed, lines } = check(functions, { onGitHub: env.GITHUB_ACTIONS, baselineFile: null });
  out.log(lines.join("\n"));
  return passed ? 0 : 1;
}

module.exports = { main, measureNodeFunctions };

if (require.main === module) process.exitCode = main();
