// Runs the mutation tests of each script that changed since the branch left main, and fails when the score of the
// whole script, or of only its changed lines, is below the target: `check-mutation.js [Lua file]...`. Changes that are not committed yet count too, and so do changed test files.
// With files as arguments, it tests only those. `check-mutation.js --list` only prints the changed scripts as JSON, for GitHub Actions.
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { BASELINE, TARGET, findHarmless, listScripts } = require("./mutation-baseline.js");

const ROOT = path.join(__dirname, "..");

function scriptsToTest(changed, scripts) {
  const names = changed.map((file) => file.replace(/^squirrel_madness\/tests\/(.*)_test\.lua$/, "squirrel_madness/scripts/$1.lua"));
  return scripts.filter((file) => names.includes(file));
}

// Returns the numbers of the new and changed lines of each file, from the output of `git diff --unified=0`.
function parseChangedLines(diff) {
  const changed = {};
  let file;
  for (const row of diff.split("\n")) {
    if (row.startsWith("+++ ")) file = row.slice("+++ b/".length).trimEnd();
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (!hunk) continue;
    changed[file] ??= [];
    for (let i = 0; i < Number(hunk[2] ?? 1); i += 1) changed[file].push(Number(hunk[1]) + i);
  }
  return changed;
}

const runGit = (...args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1024 ** 3 });
const readFile = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

// Returns the changed files, each with the numbers of its changed lines.
function findChanges(git = runGit, read = readFile) {
  const base = git("merge-base", "HEAD", "origin/main").trim();
  // With fixed options, because the settings of the user can change the format.
  const diff = git("diff", "--unified=0", "--find-renames", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", base);
  const changes = parseChangedLines(diff);
  for (const file of git("ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean)) {
    changes[file] = file.endsWith(".lua") ? read(file).split("\n").map((_, i) => i + 1) : [];
  }
  return changes;
}

function describe(file, { line, code, original, replacement }) {
  return `${file}:${line}  ${code}  ${JSON.stringify(original)} -> ${replacement === "" ? "removed" : JSON.stringify(replacement)}`;
}

// `entry` is the entry of the script in the baseline. Survivors that it calls harmless do not count in the changed lines.
function judge({ file, score, mutants, noticed, timedOut, survivors, mutantLines }, entry, changedLines = []) {
  const excused = Boolean(entry?.reason) && score >= entry.score;
  const scriptPassed = score >= TARGET || excused;
  const inChange = ({ line }) => changedLines.includes(line);
  const harmless = survivors.filter((survivor) => inChange(survivor) && findHarmless(entry, survivor));
  const missed = survivors.filter((survivor) => inChange(survivor) && !harmless.includes(survivor));
  const changeMutants = mutantLines.filter((line) => changedLines.includes(line)).length - harmless.length;
  const changeNoticed = changeMutants - missed.length;
  const changeScore = changeMutants === 0 ? 100 : Math.floor((changeNoticed * 1000) / changeMutants) / 10;
  const passed = scriptPassed && changeScore >= TARGET;
  const lines = [`${passed ? "PASS" : "FAIL"} ${score} % (${noticed} of ${mutants} changes noticed) ${file}`];
  if (changeMutants > 0) lines.push(`  Your changed lines: ${changeScore} % (${changeNoticed} of ${changeMutants})`);
  for (const survivor of harmless) lines.push(`  ${describe(file, survivor)}  harmless: ${findHarmless(entry, survivor)}`);
  if (excused && score < TARGET) lines.push(`  Below ${TARGET} %, but the baseline has a reason: ${entry.reason}`);
  if (timedOut > 0) lines.push(`  ${timedOut} changes only ran into the time limit, so the real score can be lower`);
  if (!passed) {
    lines.push("  No test notices these changes:");
    // When only the changed lines are too weak, the other survivors are not part of the problem.
    for (const survivor of scriptPassed ? missed : survivors) lines.push(`  ${describe(file, survivor)}`);
  }
  return { passed, lines };
}

// Runs the mutation tests of a Lua script and returns its results, or undefined when the run failed.
function measureLuaScript(file, { root = ROOT, spawn = spawnSync } = {}) {
  const { status } = spawn("bash", ["scripts/test-mutation.sh", file], { cwd: root, stdio: "inherit" });
  if (status !== 0) return undefined;
  const name = file.replace("squirrel_madness/scripts/", "").replace(/\.lua$/, "").replaceAll("/", "-");
  return JSON.parse(fs.readFileSync(path.join(root, "mutation-reports", `${name}.json`), "utf8"));
}

// Returns the exit code.
function check(files, changes, baseline, measure, out) {
  out.log(files.length === 0 ? "Mutation check: no script changed" : `Mutation check of ${files.length} scripts:\n  ${files.join("\n  ")}`);

  const verdicts = files.map((file) => {
    const results = measure(file);
    if (!results) return { passed: false, lines: [`ERROR no result, see the output above: ${file}`] };
    return judge(results, baseline[file], changes[file]);
  });
  // At the end, because the output of the runs is long.
  for (const { lines } of verdicts) out.log(lines.join("\n"));
  const failed = verdicts.filter(({ passed }) => !passed).length;
  if (files.length > 0) out.log(`Mutation check: ${files.length} scripts, ${failed} failed (target: ${TARGET} %)`);
  return failed > 0 ? 1 : 0;
}

const loadBaseline = () => JSON.parse(fs.readFileSync(BASELINE, "utf8"));

// Returns the exit code.
function main(named, { changes = findChanges(), scripts = listScripts(), readBaseline = loadBaseline, measure = measureLuaScript, out = console } = {}) {
  const changed = scriptsToTest(Object.keys(changes), scripts);
  if (named[0] === "--list") {
    out.log(JSON.stringify(changed));
    return 0;
  }
  return check(named.length > 0 ? named : changed, changes, readBaseline(), measure, out);
}

module.exports = { findChanges, judge, main, measureLuaScript, parseChangedLines, scriptsToTest };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
