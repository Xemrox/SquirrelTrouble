// Runs the mutation tests of each script that changed since the branch left main, and fails when the score of the
// whole script, or of only its changed lines, is below the target: `check-mutation.js [option]... [script]...`.
// Changes that are not committed yet count too, and so do changed test files. With files as arguments, it tests only those.
//
//   --since <commit>  Changes after this commit count, also when they are pushed already.
//   --list            Only prints the changed scripts of the mod as JSON, in Lua and TypeScript, for GitHub Actions.
//   --list-node       Only prints all Node scripts as JSON, or none when the change does not need them.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { BASELINE, TARGET, findHarmless, listModScripts } = require("./mutation-baseline.js");
const { listNodeScripts, measureNodeScripts, normalize, runGit } = require("./test-mutation.js");

const ROOT = path.join(__dirname, "..");
// A change to one of these files selects all Node scripts, because the name of a Node test does not always say which scripts it tests.
const NODE_CODE = /^(scripts\/[^/]+\.js$|tools\/tests\/)/;

const TEST = /^(?:squirrel_madness|src)\/tests\/(.*)_test\.(?:lua|ts)$/;

// While the mod is mixed, a script can have its test in the other language.
function scriptsToTest(changed, scripts) {
  const names = changed.flatMap((file) => {
    const test = TEST.exec(file);
    return test ? [`squirrel_madness/scripts/${test[1]}.lua`, `src/scripts/${test[1]}.ts`] : [file];
  });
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

const readFile = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

// Returns the commit after which the changes count. A wrong commit must never look like a branch without changes.
function findBase(since, git) {
  if (since === undefined) return git("merge-base", "HEAD", "origin/main").trim();
  let commit;
  try {
    commit = git("rev-parse", "--quiet", "--verify", `${since}^{commit}`).trim();
  } catch (cause) {
    throw new Error(`--since ${since}: this repository has no such commit`, { cause });
  }
  try {
    git("merge-base", "--is-ancestor", commit, "HEAD");
  } catch (cause) {
    throw new Error(`--since ${since}: HEAD does not contain this commit. After a rebase, look up its new hash with git log`, { cause });
  }
  return commit;
}

// Returns the changed files, each with the numbers of its changed lines.
function findChanges(since, git = runGit, read = readFile) {
  const base = findBase(since, git);
  const changes = {};
  // One diff for each language, because all lines of a module are new after its port, also when it looks like a renamed Lua script.
  for (const files of ["*.ts", ":(exclude)*.ts"]) {
    // With fixed options, because the settings of the user can change the format.
    const diff = git("diff", "--unified=0", "--find-renames", "--no-color", "--no-ext-diff", "--src-prefix=a/", "--dst-prefix=b/", base, "--", files);
    Object.assign(changes, parseChangedLines(diff));
  }
  // The diff has no new lines for a deleted or only renamed file, but the scripts that a deleted test covered can be weaker without it.
  for (const file of git("diff", "--name-only", "--no-renames", base).split("\n").filter(Boolean)) {
    changes[file] ??= [];
  }
  for (const file of git("ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean)) {
    changes[file] = /\.(lua|ts|js)$/.test(file) ? read(file).split("\n").map((_, i) => i + 1) : [];
  }
  return changes;
}

function describe(file, { line, code, original, replacement }) {
  return `${file}:${line}  ${code}  ${JSON.stringify(original)} -> ${replacement === "" ? "removed" : JSON.stringify(replacement)}`;
}

// Scores only the changed lines. Survivors that the baseline calls harmless do not count.
function scoreChange({ survivors, mutantLines }, entry, changedLines) {
  const inChange = survivors.filter(({ line }) => changedLines.includes(line));
  const harmless = inChange.filter((survivor) => findHarmless(entry, survivor));
  const missed = inChange.filter((survivor) => !harmless.includes(survivor));
  const changeMutants = mutantLines.filter((line) => changedLines.includes(line)).length - harmless.length;
  const changeNoticed = changeMutants - missed.length;
  const changeScore = changeMutants === 0 ? 100 : Math.floor((changeNoticed * 1000) / changeMutants) / 10;
  return { harmless, missed, changeMutants, changeNoticed, changeScore };
}

// `entry` is the entry of the script in the baseline.
function judge(result, entry, changedLines = []) {
  const { file, score, mutants, noticed, timedOut, survivors } = result;
  const excused = Boolean(entry?.reason) && score >= entry.score;
  const scriptPassed = score >= TARGET || excused;
  const { harmless, missed, changeMutants, changeNoticed, changeScore } = scoreChange(result, entry, changedLines);
  const passed = scriptPassed && changeScore >= TARGET;
  const lines = [`${passed ? "PASS" : "FAIL"} ${score} % (${noticed} of ${mutants} changes noticed) ${file}`];
  if (changeMutants > 0) lines.push(`  Your changed lines: ${changeScore} % (${changeNoticed} of ${changeMutants})`);
  for (const survivor of harmless) lines.push(`  ${describe(file, survivor)}  harmless: ${findHarmless(entry, survivor)}`);
  if (excused && score < TARGET) lines.push(`  Below ${TARGET} %, but the baseline has a reason: ${entry.reason}`);
  // For a TypeScript module, each of them is a proven endless loop.
  if (timedOut > 0 && !file.endsWith(".ts")) lines.push(`  ${timedOut} changes only ran into the time limit, so the real score can be lower`);
  if (!passed) {
    lines.push("  No test notices these changes:");
    // When only the changed lines are too weak, the other survivors are not part of the problem.
    for (const survivor of scriptPassed ? missed : survivors) lines.push(`  ${describe(file, survivor)}`);
  }
  return { passed, lines };
}

// Runs the mutation tests of a script of the mod and returns its results, or undefined when the run failed.
function measureModScript(file, { root = ROOT, spawn = spawnSync } = {}) {
  const [command, tool] = file.endsWith(".ts") ? [process.execPath, "scripts/test-mutation.js"] : ["bash", "scripts/test-mutation.sh"];
  const name = file.replace(/^(squirrel_madness|src)\/scripts\//, "").replace(/\.lua$/, "").replaceAll("/", "-");
  const report = path.join(root, "mutation-reports", `${name}.json`);
  // So that the results of an older run can never count.
  fs.rmSync(report, { force: true });
  const { status } = spawn(command, [tool, file], { cwd: root, stdio: "inherit" });
  return status === 0 ? JSON.parse(fs.readFileSync(report, "utf8")) : undefined;
}

// Returns the results of each script that has any. One run measures all Node scripts, because this is faster than one run for each.
function measureScripts(files, { nodeScripts, measure, measureNode, out }) {
  const nodeFiles = files.filter((file) => nodeScripts.includes(file));
  const runs = files.filter((file) => !nodeFiles.includes(file)).map((file) => () => [measure(file)]);
  if (nodeFiles.length > 0) runs.push(() => measureNode(nodeFiles));
  const results = runs.flatMap((run) => {
    try {
      return run();
    } catch (error) {
      // The other scripts still get their results.
      out.log(error);
      return [];
    }
  });
  return new Map(results.filter(Boolean).map((result) => [result.file, result]));
}

// Returns the exit code.
function check(files, changes, baseline, options) {
  const { out } = options;
  out.log(files.length === 0 ? "Mutation check: no script changed" : `Mutation check of ${files.length} scripts:\n  ${files.join("\n  ")}`);

  const results = measureScripts(files, options);
  const verdicts = files.map((file) => {
    if (!results.has(file)) return { passed: false, lines: [`ERROR no result, see the output above: ${file}`] };
    return judge(results.get(file), baseline[file], changes[file]);
  });
  // At the end, because the output of the runs is long.
  for (const { lines } of verdicts) out.log(lines.join("\n"));
  const failed = verdicts.filter(({ passed }) => !passed).length;
  if (files.length > 0) out.log(`Mutation check: ${files.length} scripts, ${failed} failed (target: ${TARGET} %)`);
  return failed > 0 ? 1 : 0;
}

const loadBaseline = () => JSON.parse(fs.readFileSync(BASELINE, "utf8"));

const OPTIONS = { since: { type: "string" }, list: { type: "boolean" }, "list-node": { type: "boolean" } };

// Returns the exit code.
function main(args, {
  find = findChanges, modScripts = listModScripts(), nodeScripts = listNodeScripts(), readBaseline = loadBaseline,
  measure = measureModScript, measureNode = measureNodeScripts, out = console,
} = {}) {
  let options, named, changes;
  try {
    ({ values: options, positionals: named } = parseArgs({ args, options: OPTIONS, allowPositionals: true }));
    changes = find(options.since);
  } catch (error) {
    out.error(`Error: ${error.message}`);
    return 1;
  }
  const changedMod = scriptsToTest(Object.keys(changes), modScripts);
  const changedNode = Object.keys(changes).some((file) => NODE_CODE.test(file)) ? nodeScripts : [];
  if (options.list || options["list-node"]) {
    out.log(JSON.stringify(options.list ? changedMod : changedNode));
    return 0;
  }
  if (options.since !== undefined) out.log(`Changes after the commit ${options.since} count`);
  return check(named.length > 0 ? named.map(normalize) : [...changedMod, ...changedNode], changes, readBaseline(), { nodeScripts, measure, measureNode, out });
}

module.exports = { findChanges, judge, main, measureModScript, parseChangedLines, scriptsToTest };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
