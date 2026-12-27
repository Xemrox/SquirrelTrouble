// Runs the mutation tests of each script that changed since the branch left main, and fails when a score is below the target:
// `check-mutation.js [Lua file]...`. Changes that are not committed yet count too, and so do changed test files.
// With files as arguments, it tests only those.
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { BASELINE, TARGET, listScripts } = require("./mutation-baseline.js");

const ROOT = path.join(__dirname, "..");

function scriptsToTest(changed, scripts) {
  const names = changed.map((file) => file.replace(/^squirrel_madness\/tests\/(.*)_test\.lua$/, "squirrel_madness/scripts/$1.lua"));
  return scripts.filter((file) => names.includes(file));
}

function findChangedFiles() {
  const git = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
  const [base] = git("merge-base", "HEAD", "origin/main");
  return [...git("diff", "--name-only", base), ...git("ls-files", "--others", "--exclude-standard")];
}

// `entry` is the entry of the script in the baseline.
function judge({ file, score, mutants, noticed, timedOut, survivors }, entry) {
  const excused = Boolean(entry?.reason) && score >= entry.score;
  const passed = score >= TARGET || excused;
  const lines = [`${passed ? "PASS" : "FAIL"} ${score} % (${noticed} of ${mutants} changes noticed) ${file}`];
  if (passed && score < TARGET) lines.push(`  Below ${TARGET} %, but the baseline has a reason: ${entry.reason}`);
  if (timedOut > 0) lines.push(`  ${timedOut} changes only ran into the time limit, so the real score can be lower`);
  if (!passed) {
    lines.push("  No test notices these changes:");
    for (const { line, code, original, replacement } of survivors) {
      lines.push(`  ${file}:${line}  ${code}  ${JSON.stringify(original)} -> ${replacement === "" ? "removed" : JSON.stringify(replacement)}`);
    }
  }
  return { passed, lines };
}

module.exports = { judge, scriptsToTest };

if (require.main === module) {
  const named = process.argv.slice(2);
  const files = named.length > 0 ? named : scriptsToTest(findChangedFiles(), listScripts());
  const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
  console.log(files.length === 0 ? "Mutation check: no script changed" : `Mutation check of ${files.length} scripts:\n  ${files.join("\n  ")}`);

  const verdicts = files.map((file) => {
    const { status } = spawnSync("bash", ["scripts/test-mutation.sh", file], { cwd: ROOT, stdio: "inherit" });
    if (status !== 0) return { passed: false, lines: [`ERROR no result, see the output above: ${file}`] };
    const name = file.replace("squirrel_madness/scripts/", "").replace(/\.lua$/, "").replaceAll("/", "-");
    return judge(JSON.parse(fs.readFileSync(path.join(ROOT, "mutation-reports", `${name}.json`), "utf8")), baseline[file]);
  });
  // At the end, because the output of the runs is long.
  for (const { lines } of verdicts) console.log(lines.join("\n"));
  const failed = verdicts.filter(({ passed }) => !passed).length;
  if (files.length > 0) console.log(`Mutation check: ${files.length} scripts, ${failed} failed (target: ${TARGET} %)`);
  if (failed > 0) process.exitCode = 1;
}
